// What an agent can do about messages that keep arriving and are not for it: whatsapp_ignore makes a rule (this
// conversation, or every one when a person asked for that), whatsapp_ignored lists what the rules caught. The
// rule itself, its checks and its storage are in ignore.ts and ignore-store.ts; here is only the agent's side:
// reading its arguments, what it may do, and the sentences it gets back.
import { L } from '../../shared/lang'
import { UserError } from '../../shared/errors'
import { ALL_CHATS, accessFor, type WhatsAppChat } from '../../shared/whatsapp'
import type { WhatsAppIgnoreRule } from '../../shared/whatsapp-ignore'
import type { ToolDef } from '../gateway'
import type { Host, Hold, Scope, ToolOutcome } from './agent'
import type { Ignores } from './ignore'
import type { NumberRow } from './store'
import { shortId } from './store'
import { authorOf, chatKey, neverSends, pick, snippet, stamp, str } from './tools'

const LISTED = 50
const HOURS_DEFAULT = 24
const HOURS_MAX = 24 * 30 // the ignored mark is kept for 30 days

const numberProp = (): { type: string; description: string } => ({ type: 'string', description: L('core.whatsapp.tools.nameOrIdOfTheNumberSeeWhatsapp') })
const chatProp = (): { type: string; description: string } => ({ type: 'string', description: L('core.whatsapp.tools.nameOrIdOfTheConversation') })

export function ignoreToolDefs(): ToolDef[] {
  return [
    {
      name: 'whatsapp_ignore',
      get description() {
        return L('core.whatsapp.ignore.toolIgnore')
      },
      get inputSchema() {
        return {
          type: 'object' as const,
          properties: {
            number: numberProp(),
            chat: chatProp(),
            text: { type: 'string', description: L('core.whatsapp.ignore.propText') },
            mode: { type: 'string', enum: ['has', 'is'], description: L('core.whatsapp.ignore.propMode') },
            every_chat: { type: 'boolean', description: L('core.whatsapp.ignore.propEveryChat') }
          },
          required: ['number', 'text']
        }
      }
    },
    {
      name: 'whatsapp_ignored',
      get description() {
        return L('core.whatsapp.ignore.toolIgnored')
      },
      get inputSchema() {
        return {
          type: 'object' as const,
          properties: { number: numberProp(), chat: chatProp(), since_hours: { type: 'number', description: L('core.whatsapp.ignore.propSinceHours', { hours: HOURS_DEFAULT }) } },
          required: ['number']
        }
      }
    }
  ]
}

// What the agent tools share (see agent.ts): picking a number and the conversations an agent may use there.
export interface IgnoreShared {
  pickNumber(agentId: string, query: string): NumberRow
  usable(n: NumberRow, agentId: string): WhatsAppChat[]
}

export class IgnoreTools {
  constructor(
    private h: Host,
    private s: IgnoreShared,
    private ignores: Ignores
  ) {}

  ignore(agent: { id: string; name: string }, a: Record<string, unknown>, label: string, scope: Scope, hold?: (numberId: string, chatId: string) => Hold): ToolOutcome {
    const n = this.s.pickNumber(agent.id, str(a['number']))
    const access = this.h.store().access(n.id)
    let chat: string
    let chatName: string
    if (a['every_chat'] === true) {
      // Every conversation of the number is a person's call: only an agent that answers all of them may, and only when asked.
      if (!access.some((x) => x.agentId === agent.id && x.chat === ALL_CHATS && x.level === 'reply')) throw new UserError(L('core.whatsapp.ignore.everyChatNotYours'))
      chat = ALL_CHATS
      chatName = L('core.whatsapp.ignore.everyChat')
    } else {
      const q = str(a['chat'])
      if (!q) throw new UserError(L('core.whatsapp.ignore.sayWhichConversation'))
      const c = pick(this.s.usable(n, agent.id), q, 'chat')
      scope.chat = chatKey(n.id, c.id)
      if (accessFor(access, agent.id, c.id)?.level !== 'reply') throw new UserError(L('core.whatsapp.ignore.onlyWhereYouAnswer', { chat: c.name }))
      chat = c.id
      chatName = c.name
    }
    // A rule changes what wakes the agents, so it is held like a reaction or a fix: not while a person must decide, or when it is off.
    const held = hold?.(n.id, chat) ?? 'auto'
    if (held !== 'auto') return { text: held === 'off' ? neverSends() : L('core.whatsapp.ignore.heldWaitsForPerson'), isError: true, step: { label, detail: `${n.name} · ${chatName}` } }
    const { rule } = this.ignores.add(n.id, { chat, text: str(a['text']), mode: str(a['mode']) === 'is' ? 'is' : 'has', by: { kind: 'agent', id: agent.id } })
    this.tell(agent.id, n.id, chatName, rule)
    return { text: L('core.whatsapp.ignore.done', { text: rule.text, chat: chatName, exact: rule.mode === 'is' }), step: { label, detail: `${n.name} · ${chatName}` } }
  }

  // The line the person reads in the agent's conversation, with the way to take the rule back. Never throws: the rule is made.
  private tell(agentId: string, numberId: string, chatName: string, rule: WhatsAppIgnoreRule): void {
    try {
      this.h.ruled(agentId, numberId, chatName, rule)
    } catch (e) {
      this.h.fail(e)
    }
  }

  ignored(agentId: string, a: Record<string, unknown>, label: string, scope: Scope): ToolOutcome {
    const n = this.s.pickNumber(agentId, str(a['number']))
    const q = str(a['chat'])
    const mine = this.s.usable(n, agentId)
    const picked = q ? pick(mine, q, 'chat') : undefined
    if (picked) scope.chat = chatKey(n.id, picked.id)
    const chats = picked ? [picked] : mine
    const asked = Number(a['since_hours'])
    const hours = Number.isFinite(asked) && asked > 0 ? Math.min(HOURS_MAX, asked) : HOURS_DEFAULT
    const rows = this.h.store().ignores.ignored(n.id, { chats: chats.map((c) => c.id), since: Date.now() - hours * 3_600_000, limit: LISTED })
    const seen = [...new Set(rows.map((r) => chatKey(n.id, r.chat)))]
    const step = { label, detail: `${n.name}${picked ? ` · ${picked.name}` : ''}` }
    if (!rows.length) return { text: L('core.whatsapp.ignore.noneIgnored', { hours: Math.round(hours) }), step }
    const lines = rows.map((r) => {
      const who = authorOf({ id: r.id, chat: r.chat, fromMe: false, text: r.text, at: r.at, ...(r.senderName ? { senderName: r.senderName } : {}) }, r.chatName)
      const rule = r.ruleText ? ` — ${L('core.whatsapp.ignore.byRule', { text: snippet(r.ruleText, 60) })}` : ''
      return `[${stamp(r.at)}] (#${shortId(r.id)}) ${r.chatName}${who ? ` · ${who}` : ''}: ${snippet(r.text, 160)}${rule}`
    })
    return { text: `${L('core.whatsapp.ignore.listedIgnored', { count: rows.length, hours: Math.round(hours) })}\n${lines.join('\n')}`, outside: true, seen, step }
  }
}
