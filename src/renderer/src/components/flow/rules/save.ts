// Every change of a board's rules goes through here. The core refuses one made on rules that changed meanwhile, so two
// quick changes of the same person are sent one after the other, each on the version the one before it left.
import type { FlowDone, FlowBoardView } from '../../../../../shared/flow/view'
import { act, flowView, type Act } from '../../../store/flow'

export type Seen = FlowBoardView['board']
export interface On { boardId: string; version: number }
export type Send = (on: On) => Promise<FlowDone>
export type SaveOptions = Omit<Act<FlowDone>, 'board' | 'patch'> & { view?: (v: FlowBoardView) => FlowBoardView } // view: what else changes besides the rules
export type Done = Promise<FlowDone | undefined>

interface Line { last: Promise<unknown>; waiting: number; version: number }
const lines = new Map<string, Line>()
const LATE_MS = 30_000 // no answer by then: act() has told the person, and the next change can't wait for ever

export function saveRule(v: FlowBoardView, send: Send, to: (b: Seen) => Seen, { view, ...o }: SaveOptions = {}): Done {
  const boardId = v.board.id
  const line = lines.get(boardId) ?? lines.set(boardId, { last: Promise.resolve(), waiting: 0, version: 0 }).get(boardId)!
  // The board as it is on screen now: what the person made the change over.
  if (!line.waiting) line.version = (flowView(boardId) ?? v).board.version
  line.waiting++
  let left: number | undefined
  const job = async (): Promise<FlowDone> => {
    const before = line.last
    let free = (): void => {}
    line.last = new Promise<void>((ok) => (free = ok))
    await before
    let over = false
    const leave = (): void => {
      if (over) return
      over = true
      line.waiting--
      free()
    }
    // An answer that never comes would hold the line for good. Whether that change went in is not known: who is next
    // goes on the board as it was read last, and an answer that still comes says nothing about the version any more.
    const late = setTimeout(() => {
      line.version = Math.max(line.version, flowView(boardId)?.board.version ?? 0)
      leave()
    }, LATE_MS)
    try {
      const out = await send({ boardId, version: line.version })
      if (!over) left = line.version = out.version ?? line.version
      return out
    } finally {
      clearTimeout(late)
      leave()
    }
  }
  return act(job, {
    ...o,
    board: boardId,
    // The version only once the core said it: a guess would have the next change refused when this one is.
    patch: (b) => {
      const next = view ? view(b) : b
      const board = to(next.board)
      return { ...next, board: left === undefined ? board : { ...board, version: Math.max(board.version, left) } }
    }
  })
}

export const patchStage = (id: string, patch: Partial<Seen['stages'][number]>) => (b: Seen): Seen => ({ ...b, stages: b.stages.map((s) => (s.id === id ? { ...s, ...patch } : s)) })
export const same = (b: Seen): Seen => b
// "Nova etapa", "Nova etapa 2": the core takes no two of the same name. Cut to what it keeps.
export const MAX_NAME = 60
export function freeName(name: string, all: { name: string }[]): string {
  const taken = new Set(all.map((x) => x.name.toLocaleLowerCase()))
  let out = name.slice(0, MAX_NAME)
  for (let i = 2; taken.has(out.toLocaleLowerCase()); i++) out = `${name.slice(0, MAX_NAME - 3)} ${i}`
  return out
}
