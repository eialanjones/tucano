// What the voice can do in a meeting, with the access of the ROOM, looked at again at each call and after each wait:
// someone who came in takes it away. Nothing here changes anything.
import { L } from '../../shared/lang'
import { MEET_HELP_TOOL } from '../../shared/meet-bridge'
import { lookupsFor, runLookup, type LookupDeps } from '../calls/lookups'
import { searchForCall, SEARCHES_PER_CALL } from '../calls/web'

const TEXT_MAX = 500
const ANSWER_MAX = 6_000
const HELP_MAX = 1_500
const HELP_WAIT = 110_000 // under the voice's own wait
const NOTES_MAX = 20
const HELPS_PER_MEETING = 6
const CHATS_PER_MEETING = 20

export interface ToolUse {
  searches: number
  helps: number
  chats: number
  helping: boolean
}

export const newToolUse = (): ToolUse => ({ searches: 0, helps: 0, chats: 0, helping: false })

export interface ToolRoom {
  agentId: string
  askedBy: string
  access(): 'team' | 'guests'
  use: ToolUse
  notes: string[]
  noted(): void
  chat(text: string): Promise<void>
  help(request: string): Promise<string | undefined>
  web(): boolean
  wiki(query: string): string
  lookups: LookupDeps
}

export async function meetTool(room: ToolRoom, name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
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
    case MEET_HELP_TOOL: {
      const request = arg('pedido').slice(0, 1_000)
      if (!team()) return { text: L('core.meetings.tool.notHere') }
      if (!request) return { text: L('core.calls.tool.sayWhat') }
      if (room.use.helping) return { text: L('core.calls.tool.helpBusy') }
      if (room.use.helps >= HELPS_PER_MEETING) return { text: L('core.meetings.tool.enough') }
      room.use.helps++
      room.use.helping = true
      let timer: NodeJS.Timeout | undefined
      const asked = room.help(request).finally(() => (room.use.helping = false))
      const said = await Promise.race([
        asked.catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), HELP_WAIT)
          timer.unref()
        })
      ])
      clearTimeout(timer)
      return stillTeam({ text: said?.trim() ? `${L('core.calls.tool.helpSaid')}\n${said.trim().slice(0, HELP_MAX)}` : L('core.meetings.tool.helpLater') })
    }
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
