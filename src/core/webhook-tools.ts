// `request_webhook`: an agent asks to be woken by an outside service. It always asks, and only an admin says yes.
// Approved, the app makes a NEW webhook routine for that same agent, turns its outside address on, makes the bearer
// password and saves both as team keys given to the agent. Neither one is ever put on the card, its args, a step, a
// message, a log or an error: the agent only learns the two key names.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { keyNameError, REQUEST_WEBHOOK, ROTINA_WEBHOOK, COFRE_CHAVE } from '../shared/vault'
import { routineCap, type Agent, type Approval, type Conversation, type Person } from '../shared/types'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import type { OutsideHooks } from './hooks-outside'
import { drawerAsker, MAX_PENDING_SAVES } from './login-tools'
import { dmOwner, routineDetail } from './people'
import { approvalHash } from './policy'
import type { Routines } from './routines'
import type { Vault } from './vault'

const MAX_NAME = 80
const MAX_REQUEST = 4000
const MAX_CALLER = 200
const MAX_WHY = 300

export function requestWebhookTool(): ToolDef {
  return {
    name: REQUEST_WEBHOOK,
    get description() {
      return L('core.webhookTools.asksToBeWokenByAnOutsideService')
    },
    get inputSchema() {
      return {
        type: 'object' as const,
        properties: {
          name: { type: 'string', description: L('core.webhookTools.shortNameOfTheAlert') },
          request: { type: 'string', description: L('core.webhookTools.whatYouDoEachTime') },
          caller: { type: 'string', description: L('core.webhookTools.whoWillCall') },
          key_prefix: { type: 'string', description: L('core.webhookTools.prefixOfTheTwoKeys') },
          reason: { type: 'string', description: L('core.webhookTools.whyInOneSentence') }
        },
        required: ['name', 'request', 'caller', 'key_prefix', 'reason']
      }
    }
  }
}

const alive = (a: Agent | undefined): a is Agent => !!a && !a.archived && !a.deleted && a.kind !== 'tuca'

// Where Routines.save lets this agent's routine post: its DM, or a channel it is in.
const takes = (c: Conversation | undefined, agentId: string): boolean => !!c && (c.kind === 'dm' ? c.name === agentId : c.members.includes(agentId))

type Reader = { db: Pick<Db, 'vaultKeys' | 'routines'>; vault: Pick<Vault, 'usable'> }

// Why this routine and these two keys can't be made now, or undefined. Checked before the card and again on the yes.
// On the yes (onSettle) the admin reads it on the card, so it is said about the agent, in the third person.
function taken(d: Reader, agent: Agent, personId: string, name: string, keys: readonly string[], onSettle = false): string | undefined {
  const team = d.db.vaultKeys().filter((k) => !k.owner)
  const mine = d.vault.usable(agent.id, personId)
  const used = keys.find((k) => team.some((x) => x.name === k) || mine.some((x) => x.name === k))
  if (used) return onSettle ? L('core.webhookTools.keyAlreadyInVault', { name: used }) : L('core.webhookTools.thereIsAlreadyAKeyCalled', { name: used })
  const own = d.db.routines().filter((r) => r.agentId === agent.id)
  if (own.some((r) => r.name.trim().toLowerCase() === name.toLowerCase())) return onSettle ? L('core.webhookTools.agentAlreadyHasRoutineCalled', { agent: agent.name, name }) : L('core.webhookTools.youAlreadyHaveARoutineCalled', { name })
  // Counted as Routines.schedule does.
  const max = routineCap(agent.maxRoutines)
  if (own.filter((r) => r.enabled && !r.taskId).length >= max) return onSettle ? L('core.webhookTools.agentAtRoutineLimit', { agent: agent.name, max }) : L('core.routines.youAlreadyHaveMaxRoutines', { max })
  return undefined
}

type Preparer = { db: Pick<Db, 'vaultKeys' | 'routines' | 'approvals' | 'createApproval' | 'conversations' | 'person' | 'ownerId'>; vault: Pick<Vault, 'usable'> }
type Asking = {
  agent: Agent
  requester: Pick<Person, 'id' | 'name'>
  conversation: Conversation
  messageId: string
  behalf?: string
  ttlMs: number
  args: Record<string, unknown>
}

// Checks the request and creates the card; nothing else is made until the yes. Text that is too long is refused rather
// than cut: the person approves exactly what will run.
export function prepareWebhook(d: Preparer, a: Asking): { error: string } | { approval: Approval; name: string; why: string } {
  const text = (k: string): string => (typeof a.args[k] === 'string' ? (a.args[k] as string).trim() : '')
  const name = text('name').replace(/\s+/g, ' ')
  const request = text('request')
  const caller = text('caller').replace(/\s+/g, ' ')
  const prefix = text('key_prefix')
  const why = text('reason')
  if (!name || !request || !caller || !prefix || !why) return { error: L('core.webhookTools.fillEveryField') }
  const long = ([['name', name, MAX_NAME], ['request', request, MAX_REQUEST], ['caller', caller, MAX_CALLER], ['reason', why, MAX_WHY]] as const).find(([, v, max]) => v.length > max)
  if (long) return { error: L('core.webhookTools.fieldIsTooLong', { field: long[0], max: long[2] }) }
  const keys = [`${prefix}_URL`, `${prefix}_SECRET`] as const
  const bad = keyNameError(keys[0]) ?? keyNameError(keys[1])
  if (bad) return { error: bad }
  // A reply for several people names no one (sharedPerson): then it is the Tucano owner's.
  const ownerId = d.db.ownerId()
  const personId = a.requester.id || ownerId
  const refused = taken(d, a.agent, personId, name, keys)
  if (refused) return { error: refused }
  const pending = d.db.approvals().filter((x) => x.state === 'pending' && (x.connectorId === ROTINA_WEBHOOK || x.connectorId === COFRE_CHAVE))
  const wanted = pending.flatMap((x) => (x.connectorId === COFRE_CHAVE ? [x.args['nome']] : [x.args['chave_endereco'], x.args['chave_senha']]))
  if (keys.some((k) => wanted.includes(k))) return { error: L('core.webhookTools.thereIsAlreadyARequestForThoseKeys') }
  const mine = pending.filter((x) => x.connectorId === ROTINA_WEBHOOK && x.agentId === a.agent.id)
  if (mine.some((x) => String(x.args['nome']).toLowerCase() === name.toLowerCase())) return { error: L('core.webhookTools.thereIsAlreadyARequestForThatAlert') }
  if (mine.length >= MAX_PENDING_SAVES) return { error: L('core.webhookTools.youAlreadyHaveTooManyRequests') }
  // It answers here when the routine may post here; else in the agent's DM with who asked, made on the yes if there is none.
  const target = takes(a.conversation, a.agent.id) ? a.conversation : d.db.conversations().find((c) => c.kind === 'dm' && c.name === a.agent.id && dmOwner(c, ownerId) === personId)
  const person = target?.kind === 'dm' ? (d.db.person(dmOwner(target, ownerId) ?? ownerId)?.name ?? a.requester.name) : a.requester.name
  const where = target && target.kind !== 'dm' ? `#${target.name}` : L('core.webhookTools.conversationOfPersonWithAgent', { person, agent: a.agent.name })
  const what = { nome: name, pedido: request, quem_vai_chamar: caller, chave_endereco: keys[0], chave_senha: keys[1], onde: where, ...(target ? { conversa: target.id } : {}) }
  const approval: Approval = {
    id: randomUUID(),
    hash: approvalHash(ROTINA_WEBHOOK, REQUEST_WEBHOOK, what),
    agentId: a.agent.id,
    conversationId: a.conversation.id,
    messageId: a.messageId,
    connectorId: ROTINA_WEBHOOK,
    connectorName: L('core.webhookTools.automaticAlert'),
    tool: REQUEST_WEBHOOK,
    args: what,
    why,
    highRisk: false,
    state: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + a.ttlMs,
    requestedBy: personId,
    ...(a.behalf ? { behalf: a.behalf } : {})
  }
  d.db.createApproval(approval)
  return { approval, name, why }
}

type Settler = {
  db: Db
  vault: Pick<Vault, 'usable' | 'save' | 'remove'>
  routines: Pick<Routines, 'save' | 'remove'>
  hooks: Pick<OutsideHooks, 'turn' | 'setSecret'>
  dm: (agentId: string, personId: string) => Conversation // found, or made
}

export type WebhookMade = { ok: true; name: string; urlKey: string; secretKey: string } | { ok: false; reason: string }

// An approved request, checked again now. Whatever fails along the way, what was made so far is undone.
export async function settleWebhook(d: Settler, ap: Pick<Approval, 'agentId' | 'args' | 'why' | 'requestedBy'>, by: string): Promise<WebhookMade> {
  const arg = (k: string): string => (typeof ap.args[k] === 'string' ? (ap.args[k] as string) : '')
  const [name, prompt, urlKey, secretKey] = [arg('nome'), arg('pedido'), arg('chave_endereco'), arg('chave_senha')]
  const no = (reason: string): WebhookMade => ({ ok: false, reason })
  const agent = d.db.agent(ap.agentId)
  if (!alive(agent)) return no(L('core.webhookTools.agentIsNoLongerAvailable'))
  const asker = drawerAsker(d.db, undefined, by)
  if (!asker || !asker.admin) return no(L('core.webhookTools.onlyAnAdminTurnsOnAnAlert'))
  const personId = ap.requestedBy
  if (!personId || !d.db.person(personId)) return no(L('core.webhookTools.whoAskedIsNoLongerHere'))
  if (!name || !prompt || keyNameError(urlKey) || keyNameError(secretKey)) return no(L('core.webhookTools.requestIsIncomplete', { agent: agent.name }))
  const refused = taken(d, agent, personId, name, [urlKey, secretKey], true)
  if (refused) return no(refused)
  const where = arg('conversa')
  if (where && !takes(d.db.conversation(where), agent.id)) return no(L('core.webhookTools.conversationNoLongerTakesIt', { agent: agent.name }))

  let routineId: string
  try {
    routineId = d.routines.save({ name, prompt, agentId: agent.id, conversationId: where || d.dm(agent.id, personId).id, schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' }, trigger: { kind: 'webhook', token: '' }, enabled: true, createdBy: agent.id }, personId).id
  } catch (e) {
    return no(e instanceof Error ? e.message : String(e)) // the form's own words; nothing secret exists yet
  }
  const saved: string[] = []
  const note = L('core.keyTools.createdByAgentWhy', { agent: agent.name, hasWhy: !!ap.why, why: ap.why })
  try {
    await d.hooks.turn(routineId, true)
    const { secret, routine } = await d.hooks.setSecret(routineId, 'bearer')
    const url = routine.trigger?.kind === 'webhook' ? routine.trigger.outside?.url : undefined
    if (!url || !secret) throw new Error('no address or password')
    for (const [key, value] of [[urlKey, url], [secretKey, secret]] as const) saved.push((await d.vault.save(asker, { name: key, value, mine: false, agents: [agent.id], approve: false, note })).id)
  } catch {
    // The error isn't passed on: it could carry the address or the password. Each step of the undo on its own.
    for (const id of saved) await d.vault.remove(asker, id).catch(() => undefined)
    try {
      d.routines.remove(routineId) // its address and password go with it (OutsideHooks.forget)
    } catch {}
    return no(L('core.webhookTools.couldntTurnItOnRightNow', { agent: agent.name }))
  }
  // The team's log, only once everything is made: never the values.
  for (const k of d.db.vaultKeys().filter((x) => !x.owner && saved.includes(x.id))) d.db.addActivity({ personId: by, kind: 'vault_key.created', target: k.id, detail: { name: k.name, agentId: agent.id } })
  const made = d.db.routines().find((r) => r.id === routineId)
  d.db.addActivity({ personId: by, kind: 'routine.created', target: routineId, detail: routineDetail(d.db, made) })
  return { ok: true, name, urlKey, secretKey }
}
