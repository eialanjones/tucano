// What the Quadro's own messages are, in the words people read (Message.board, src/shared/types.ts): the notes the core
// writes on them, how they come back from the database, and the one-time pass that marks the ones sent before notes existed.
// Message.text is untouched: the agent still reads the whole of it.
import type { BoardKind, BoardNote, Message, Task } from '../shared/types'
import type { Db } from './db'

const KINDS: readonly BoardKind[] = ['start', 'again', 'review', 'nudge', 'clock', 'train', 'adjust', 'free', 'passed', 'ask', 'question', 'draft', 'other']
const OUTCOMES = ['passed', 'adjust', 'person', 'head'] as const
const MAX_BODY = 8_000

// What a caller says about a message; the task, its title and who pressed it are filled in by `boardNote`.
export type NoteInput = Pick<BoardNote, 'kind'> & Partial<Pick<BoardNote, 'from' | 'body' | 'by' | 'more'>>

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined)

// The note of a message about `task`.
export function boardNote(task: Pick<Task, 'id' | 'title'>, input: NoteInput): BoardNote {
  const body = text(input.body, MAX_BODY)
  return { kind: input.kind, taskId: task.id, title: task.title, by: input.by ?? 'board', ...(input.from ? { from: input.from } : {}), ...(body ? { body } : {}), ...(input.more?.length ? { more: input.more } : {}) }
}

// A note read back from the database: anything that does not look like one is dropped, never thrown.
export function parseBoardNote(raw: unknown): BoardNote | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    if (!v || typeof v !== 'object' || !KINDS.includes(v['kind'] as BoardKind)) return undefined
    const taskId = text(v['taskId'], 100)
    const cardId = text(v['cardId'], 100)
    const title = text(v['title'], 300)
    const from = text(v['from'], 100)
    const body = text(v['body'], MAX_BODY)
    const outcome = OUTCOMES.find((o) => o === v['outcome'])
    const more = Array.isArray(v['more']) ? v['more'].flatMap((x) => text(x, 300) ?? []).slice(0, 20) : []
    return {
      kind: v['kind'] as BoardKind,
      ...(taskId ? { taskId } : {}),
      ...(cardId ? { cardId } : {}),
      ...(title ? { title } : {}),
      ...(v['by'] === 'board' || v['by'] === 'person' ? { by: v['by'] } : {}),
      ...(from ? { from } : {}),
      ...(outcome ? { outcome } : {}),
      ...(body ? { body } : {}),
      ...(more.length ? { more } : {})
    }
  } catch {
    return undefined
  }
}

// The reviewer's verdict on the request it answered, so the card changes (live: the caller emits the message).
export function noteReviewOutcome(db: Db, requestId: string, outcome: NonNullable<BoardNote['outcome']>): Message | undefined {
  const req = db.message(requestId)
  if (!req?.board || req.board.kind !== 'review' || req.board.outcome === outcome) return undefined
  const saved: Message = { ...req, board: { ...req.board, outcome } }
  db.setBoardNote(saved.id, saved.board!)
  return saved
}

// ---------- the one-time pass over what was sent before notes ----------

// The lead of each message the board sends, in the two languages (see locales: core.dispatch.*, core.delivery.*).
const THREAD_LEADS: [BoardKind, RegExp][] = [
  ['clock', /^(Relógio da tarefa|Clock of the task)\b/],
  ['train', /^(O trem de release|The release train)\b/],
  ['adjust', /^(Revisão automática de|Automatic review of|Ajuste pedido na entrega|Changes requested on the delivery)\b/],
  ['nudge', /^(Continue a tarefa|Go on with the task)\b/]
]
const REVIEW_REF = /(?:Código desta revisão|Code of this review): ([0-9a-f]{8})\b/i
const AGAIN = /^(Continue esta tarefa do Quadro|Go on with this board task)\b/
const START = /^(Faça agora esta tarefa do Quadro|Do this board task now)\b/
const PASSED = /^A tarefa "([^\n]+?)" passou para você|^The task "([^\n]+?)" passed to you/
const FENCE = /<<<TAREFA\n([\s\S]*?)\nTAREFA>>>/
// The title may hold quotes of its own: it ends at the first one the sentence goes on after.
const QUOTED = /["“]([^\n]{1,300}?)["”](?=[.:,]|\s*\(|\s+(?:passou|foi|was|passed|como|as)\b|\s*$)/m
const refOf = (t: Pick<Task, 'id'>): string => t.id.replace(/-/g, '').slice(0, 8).toLowerCase()

// Marks every message the board sent that has no note yet. Safe to repeat: only rows with origin 'board' and no note are
// read, and each leaves the set once marked (a row that matches nothing still gets { kind: 'other' }). Never throws.
export function backfillBoardNotes(db: Db): void {
  try {
    const rows = db.unmarkedBoardMessages()
    if (!rows.length) return
    const tasks = db.people().flatMap((p) => db.tasks(p.id))
    const byRef = new Map(tasks.map((t) => [refOf(t), t]))
    const byWork = new Map(tasks.filter((t) => t.workMessageId).map((t) => [t.workMessageId!, t]))
    const byTitle = new Map(tasks.map((t) => [t.title, t]))
    db.tx(() => {
      for (const m of rows) {
        try {
          db.setBoardNote(m.id, noteFromText(m, byRef, byWork, byTitle))
        } catch (e) {
          console.error('[board-note]', m.id, e)
        }
      }
    })
  } catch (e) {
    console.error('[board-note] backfill', e)
  }
}

function noteFromText(m: Pick<Message, 'id' | 'text' | 'threadId'>,byRef: Map<string, Task>, byWork: Map<string, Task>, byTitle: Map<string, Task>): BoardNote {
  const lead = m.text.replace(/^@\S+\s+/, '').trimStart()
  const quoted = QUOTED.exec(lead)?.[1]
  const withTask = (kind: BoardKind, t: Task | undefined, extra: Partial<BoardNote> = {}): BoardNote => {
    const title = t?.title ?? quoted
    return { kind, by: 'board', ...(t ? { taskId: t.id } : {}), ...(title ? { title } : {}), ...extra }
  }
  if (m.threadId) {
    const kind = THREAD_LEADS.find(([, re]) => re.test(lead))?.[0] ?? 'other'
    const t = byWork.get(m.threadId) ?? (quoted ? byTitle.get(quoted) : undefined)
    return withTask(kind, t, kind === 'adjust' && t?.reviewerAgentId ? { from: t.reviewerAgentId } : {})
  }
  const ref = REVIEW_REF.exec(m.text)?.[1]?.toLowerCase()
  if (ref) {
    const t = byRef.get(ref)
    return withTask('review', t, t?.agentId ? { from: t.agentId } : {})
  }
  const again = AGAIN.test(lead)
  if (again || START.test(lead)) {
    const t = byWork.get(m.id) ?? (quoted ? byTitle.get(quoted) : undefined)
    const fenced = FENCE.exec(m.text)?.[1]
    // The fence holds the title, then the notes.
    const notes = fenced?.slice(fenced.indexOf('\n') + 1).trim()
    return withTask(again ? 'again' : 'start', t, fenced && fenced.includes('\n') && notes ? { body: notes.slice(0, MAX_BODY) } : {})
  }
  const passed = PASSED.exec(lead)
  if (passed) return withTask('passed', byTitle.get(passed[1] ?? passed[2] ?? ''))
  return withTask('other', undefined)
}
