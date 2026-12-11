// An agent calls a person. Everything that must be true before a call goes out is checked here, and each thing
// missing is a sentence that says what to do (the agent reads it and tells the person who asked).
import { randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import { errorFor, UserError } from '../../shared/errors'
import { ASKS_FIRST, CALL_LIMITS, openNow, type CallSettings } from '../../shared/calls'
import { dayStart } from '../../shared/whatsapp'
import * as cloud from '../whatsapp/cloud'
import type { CallRow } from '../whatsapp/store'
import type { CallsDeps, NumberView } from './index'
import { digits, MAX_LIVE, STATE_KEY, text } from './common'
import { buildPrompt, braceSafe, defaultGreeting } from './prompt'
import { FIRST_VAR, PROMPT_VAR, type ProviderState, type VoiceProvider } from './provider'

const ASK_AGAIN_MS = 24 * 3_600_000
// After someone declines calls, the agent doesn't ask again for a week: asking again at once is nagging.
const DECLINED_MS = 7 * 24 * 3_600_000
const PERMISSION_DEFAULT_MS = 72 * 3_600_000 // how long Meta's temporary permission lasts when it says nothing

// What the service class lends: it owns the timers, the card and the sealed state.
export interface OutboundCtx {
  deps: CallsDeps
  service: VoiceProvider
  asked: Map<string, number> // when a person was last asked for permission, so the request isn't repeated
  rejected: Map<string, number> // when a person last declined calls, per number and chat
  settingsOf(n: NumberView): CallSettings
  providerState(numberId: string): Promise<ProviderState | undefined>
  recent(numberId: string, agentId: string, chat: string): { fromMe: boolean; text: string }[]
  open(row: CallRow): void // keeps the call, posts its card and follows it when it is on
  log(e: unknown): void
}

// The agent's `dial` tool: the answer is a sentence either way, so the agent can tell the person what happened.
// With `dry`, nothing goes out: it only says whether the call could be placed now, so an approval is never asked for a
// call that would be refused anyway. Its text is then ASKS_FIRST when the person still has to allow calls.
export async function dialAgent(c: OutboundCtx, agentId: string, args: Record<string, unknown>, dry = false): Promise<{ ok: boolean; text: string }> {
  try {
    return { ok: true, text: await place(c, agentId, args, dry) }
  } catch (e) {
    if (!(e instanceof UserError)) c.log(e)
    return { ok: false, text: errorFor(e, true) }
  }
}

// The person's answer to "may we call you" (it comes by Meta's webhook): kept as the number's permission, and the request is forgotten.
export function answerPermission(c: OutboundCtx, numberId: string, chat: string, reply: { accepted: boolean; until?: number }): void {
  try {
    const key = `${numberId}:${chat}`
    c.deps.store.setCallPermission(numberId, chat, reply.accepted ? (reply.until ?? Date.now() + PERMISSION_DEFAULT_MS) : null)
    c.asked.delete(key) // a refusal lets the next request go out at once, but place waits DECLINED_MS after it
    if (reply.accepted) c.rejected.delete(key)
    else c.rejected.set(key, Date.now())
    c.deps.changed()
  } catch (e) {
    c.log(e)
  }
}

export async function place(c: OutboundCtx, agentId: string, args: Record<string, unknown>, dry = false): Promise<string> {
  const { deps } = c
  const agent = deps.agent(agentId)
  if (!agent || agent.archived) throw new UserError(L('core.calls.outbound.thatAgentNoLongerExists'))
  const ref = text(args['numero'])
  const n = deps.numbers().find((x) => x.kind === 'cloud' && (x.id === ref || x.name.toLowerCase() === ref.toLowerCase() || (digits(ref) !== '' && digits(x.phone) === digits(ref))))
  if (!n) throw new UserError(L('core.calls.outbound.iCantFindThatWhatsappNumber'))
  const settings = c.settingsOf(n)
  const store = deps.store
  if (!settings.enabled || !store.hasAuth(n.id, STATE_KEY)) throw new UserError(L('core.calls.outbound.callsAreNotTurnedOnForThis'))
  if (!settings.outbound) throw new UserError(L('core.calls.outbound.thisNumberDoesntLetAgents'))
  const asked = text(args['conversa'])
  const chat = store.chats(n.id).find((x) => x.kind === 'contact' && (x.id === asked || x.name.toLowerCase() === asked.toLowerCase() || (digits(asked) !== '' && (digits(x.phone) === digits(asked) || digits(x.id) === digits(asked)))))
  if (!chat) throw new UserError(L('core.calls.outbound.iCantFindThatConversation'))
  if (deps.access(n.id, agentId, chat.id) !== 'reply') throw new UserError(L('core.calls.outbound.youCantReplyInThatConversation'))
  const phone = digits(chat.phone ?? chat.id.split('@')[0])
  if (!phone) throw new UserError(L('core.calls.outbound.iDontKnowThatPersonsPhone'))
  const now = Date.now()
  if (!openNow(settings.hours, now)) throw new UserError(L('core.calls.outbound.itsOutsideThisNumbersCall'))
  if (store.minutesToday(n.id, dayStart(now)) >= settings.minutesPerDay) throw new UserError(L('core.calls.outbound.todaysCallMinutesForThis'))
  if (store.outboundToday(n.id, dayStart(now)) >= CALL_LIMITS.outboundPerDay) throw new UserError(L('core.calls.outbound.outboundperdayCallsWereAlready', { outboundPerDay: CALL_LIMITS.outboundPerDay }))
  if (store.liveCalls(n.id, now - (settings.minutesPerCall + 5) * 60_000).length >= MAX_LIVE) throw new UserError(L('core.calls.outbound.thereAreTooManyCallsGoing'))
  const reason = text(args['motivo']).slice(0, 300)
  const keys = deps.cloud(n.id)
  if (!keys) throw new UserError(L('core.calls.outbound.iCantFindThisNumbersOfficial'))
  // Without the person's permission Meta refuses the call: the request goes by message, and the answer comes back by webhook.
  if (!store.callPermission(n.id, chat.id, now)) {
    const key = `${n.id}:${chat.id}`
    const declined = c.rejected.get(key)
    if (declined !== undefined && now - declined < DECLINED_MS) throw new UserError(L('core.calls.outbound.thisPersonDeclinedCallsDont'))
    if (now - (c.asked.get(key) ?? 0) < ASK_AGAIN_MS) throw new UserError(L('core.calls.outbound.iAlreadyAskedThisPersonTo'))
    // The request is a message like any other, so it counts against the number's daily message limit.
    if (store.sentToday(n.id, dayStart(now)) >= n.settings.dailyLimit) throw new UserError(L('core.calls.outbound.thisNumbersMessagesForToday'))
    if (dry) return ASKS_FIRST
    const ask = L('core.calls.outbound.nameWorkspaceWouldLikeTo', { name: agent.name, workspace: deps.workspace(), hasReason: !!reason, reason })
    const id = await cloud.askCallPermission(keys, phone, ask)
    c.asked.set(key, now)
    store.addMessage(n.id, { id, chat: chat.id, fromMe: true, text: ask, at: now, agentId }) // counted like any message the agent sends
    deps.changed()
    throw new UserError(L('core.calls.outbound.thisPersonHasntAllowedCalls'))
  }
  const made = await c.providerState(n.id)
  if (!made) throw new UserError(L('core.calls.outbound.thisNumbersCallsNeedToBe'))
  if (dry) return ''
  const lang = deps.language() === 'pt' ? 'pt' : 'en'
  const prompt = buildPrompt({ agent, team: deps.workspace(), person: { name: chat.name, phone }, numberName: n.name, recent: c.recent(n.id, agentId, chat.id), language: lang, minutesPerCall: settings.minutesPerCall, direction: 'out', reason })
  const first = braceSafe(defaultGreeting({ name: agent.name, language: lang, direction: 'out', person: chat.name }))
  const voiceId = store.voice(agentId)?.voiceId // the caller's own voice, as on the calls it answers
  const { conversationId } = await c.service.dial(made, { to: `+${phone}`, variables: { [PROMPT_VAR]: prompt, [FIRST_VAR]: first }, ...(voiceId ? { voiceId } : {}) })
  c.open({
    id: randomUUID(),
    numberId: n.id,
    chat: chat.id,
    agentId,
    ...(conversationId ? { conversationId } : {}),
    direction: 'out',
    state: conversationId ? 'live' : 'done',
    startedAt: now,
    seconds: 0,
    agreed: [],
    turns: [],
    ...(conversationId ? {} : { note: L('core.calls.outbound.callWasRequestedButICouldnt') })
  })
  return L('core.calls.outbound.imCallingNameWhenItEndsThe', { name: chat.name })
}
