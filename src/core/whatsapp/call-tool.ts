// whatsapp_call: the agent rings someone who has written to the number, and talks to them by voice. It finds the
// conversation as whatsapp_send does; whether it may ring, and the call itself, are src/core/calls (place.ts). It
// never asks a person first; an agent that may not send messages may not call either.
import { L } from '../../shared/lang'
import { UserError } from '../../shared/errors'
import { isGroupChat, type WhatsAppChat } from '../../shared/whatsapp'
import type { ToolDef } from '../gateway'
import type { Host, Scope, ToolCtx, ToolOutcome } from './agent'
import type { NumberRow, WhatsAppStore } from './store'
import { chatKey, neverSends, pick, str } from './tools'

export const CALL_TOOL = 'whatsapp_call'

// The tool, for an agent that may ring someone on one of the numbers; none otherwise. It goes by what is kept
// (the switches and the rules), never by what comes and goes (the connection, the hours, a pause): a list of
// tools that changes ends the agent's kept session.
export function callTools(store: () => WhatsAppStore, agentId: string): ToolDef[] {
  try {
    const s = store()
    const may = s.numbers().some((n) => n.kind === 'qr' && n.settings.calls?.enabled && n.settings.calls.outgoing && s.access(n.id).some((a) => a.agentId === agentId && a.level === 'reply' && !isGroupChat(a.chat)))
    return may ? [callToolDef()] : []
  } catch {
    return []
  }
}

function callToolDef(): ToolDef {
  return {
    name: CALL_TOOL,
    get description() {
      return L('core.whatsapp.call.description')
    },
    get inputSchema() {
      return {
        type: 'object' as const,
        properties: {
          number: { type: 'string', description: L('core.whatsapp.tools.nameOrIdOfTheNumberSeeWhatsapp') },
          chat: { type: 'string', description: L('core.whatsapp.tools.nameOrIdOfTheConversation') },
          reason: { type: 'string', description: L('core.whatsapp.call.reason') }
        },
        required: ['number', 'chat', 'reason']
      }
    }
  }
}

interface Finds {
  pickNumber(agentId: string, query: string): NumberRow
  usable(n: NumberRow, agentId: string): WhatsAppChat[]
}

export class CallTool {
  constructor(
    private h: Host,
    private s: Finds
  ) {}

  async call(agentId: string, a: Record<string, unknown>, label: string, ctx: ToolCtx | undefined, scope: Scope): Promise<ToolOutcome> {
    const n = this.s.pickNumber(agentId, str(a['number']))
    const q = str(a['chat'])
    if (!q) throw new UserError(L('core.whatsapp.call.sayWho'))
    const reason = str(a['reason'])
    if (!reason) throw new UserError(L('core.whatsapp.call.sayWhy'))
    const chat = pick(this.s.usable(n, agentId), q, 'chat', true)
    scope.chat = chatKey(n.id, chat.id)
    const step = { label, detail: `${n.name} · ${chat.name}` }
    if (ctx?.hold?.(n.id, chat.id) === 'off') return { text: neverSends(), isError: true, step }
    if (ctx?.only !== undefined && ctx.only !== chatKey(n.id, chat.id)) return { text: L('core.whatsapp.call.onlyThere'), isError: true, step }
    const r = (await this.h.place?.({ agentId, numberId: n.id, chat: chat.id, reason, ...(ctx?.askedAt ? { askedAt: ctx.askedAt } : {}) })) ?? { refused: L('core.calls.place.off') }
    if ('refused' in r) return { text: r.refused, isError: true, step }
    switch (r.outcome) {
      case 'answered':
        return { text: L('core.whatsapp.call.answered'), step }
      case 'unanswered':
        return { text: L('core.whatsapp.call.unanswered'), step }
      case 'cancelled':
        return { text: L('core.whatsapp.call.cancelled'), step }
      case 'dropped': // its card and what follows come with the call's own end
        return { text: L('core.whatsapp.call.dropped'), step }
      case 'theyCalled': // not a failure: the person's own call is the one to take now
        return { text: L('core.whatsapp.call.theyCalled'), step }
      case 'busy':
        return { text: L('core.calls.place.busy'), isError: true, step }
      default:
        return { text: L('core.whatsapp.call.failed'), isError: true, step }
    }
  }
}
