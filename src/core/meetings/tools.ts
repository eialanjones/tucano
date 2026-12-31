// What the voice can do in a meeting, with the access of the ROOM, looked at again at each call and after each wait:
// someone who came in takes it away. Only what a person of the team asked for changes anything (work.ts).
import { L } from '../../shared/lang'
import { MEET_HELP_TOOL } from '../../shared/meet-bridge'
import { lookupsFor, runLookup, type LookupDeps } from '../calls/lookups'
import { searchForCall, SEARCHES_PER_CALL } from '../calls/web'
import type { ToolAnswer } from './work'

export const MEET_CONFIRM_TOOL = 'confirmar'

const TEXT_MAX = 500
const ANSWER_MAX = 6_000
const NOTES_MAX = 20
const CHATS_PER_MEETING = 20

export interface ToolUse {
  searches: number
  chats: number
}

export const newToolUse = (): ToolUse => ({ searches: 0, chats: 0 })

export interface ToolRoom {
  agentId: string
  askedBy: string
  access(): 'team' | 'guests'
  use: ToolUse
  notes: string[]
  noted(): void
  chat(text: string): Promise<void>
  help(request: string, answer: boolean): Promise<ToolAnswer>
  confirm(): Promise<ToolAnswer>
  web(): boolean
  wiki(query: string): string
  lookups: LookupDeps
}

export async function meetTool(room: ToolRoom, name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const arg = (k: string): string => {
    const v = args?.[k]
    return typeof v === 'string' ? v.trim() : v && typeof v === 'object' ? JSON.stringify(v) : ''
  }
  const team = (): boolean => room.access() === 'team'
  // What came back while the room changed is not said.
  const stillTeam = <T extends { text: string; isError?: boolean }>(r: T): { text: string; isError?: boolean } => (team() ? r : { text: L('core.meetings.tool.notHere') })
  switch (name) {
    case 'consultar_wiki': {
      const q = arg('pergunta').slice(0, 300)
      if (!team()) return { text: L('core.meetings.tool.notHere') }
      if (!q) return { text: L('core.calls.tool.sayWhat') }
      return { text: room.wiki(q).trim().slice(0, ANSWER_MAX) || L('core.calls.tool.nothingFound') }
    }
    case 'consultar_dados':
      if (!team()) return { text: L('core.meetings.tool.notHere') }
      return stillTeam(await runLookup(room.lookups, lookupsFor(room.lookups, room.agentId, room.askedBy), arg('consulta'), arg('dados')))
    case 'pesquisar_internet': {
      const q = arg('pergunta')
      if (!room.web()) return { text: L('core.calls.tool.cant'), isError: true }
      if (!q) return { text: L('core.calls.tool.sayWhat') }
      if (room.use.searches >= SEARCHES_PER_CALL) return { text: L('core.meetings.tool.enough') }
      room.use.searches++
      return searchForCall(q)
    }
    case MEET_HELP_TOOL:
      return room.help(arg('pedido').slice(0, 1_000), args?.['resposta'] === true || args?.['resposta'] === 'true')
    case MEET_CONFIRM_TOOL:
      return room.confirm()
    case 'anotar': {
      const note = arg('texto').slice(0, TEXT_MAX)
      if (!note) return { text: L('core.calls.tool.sayWhat') }
      if (room.notes.length >= NOTES_MAX) return { text: L('core.meetings.tool.enough') }
      room.notes.push(note)
      room.noted()
      return { text: L('core.calls.tool.noted') }
    }
    case 'enviar_no_chat': {
      const message = arg('texto').slice(0, TEXT_MAX)
      if (!message) return { text: L('core.calls.tool.sayWhat') }
      if (room.use.chats >= CHATS_PER_MEETING) return { text: L('core.meetings.tool.enough') }
      room.use.chats++
      try {
        await room.chat(message)
      } catch {
        return { text: L('core.calls.tool.cant'), isError: true }
      }
      return { text: L('core.meetings.tool.sent') }
    }
    default:
      return { text: L('core.calls.tool.cant'), isError: true }
  }
}
