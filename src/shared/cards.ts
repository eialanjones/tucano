// The board's cards. A card is one subject; the work is in its tasks (Task.cardId), each still its own task: agent,
// thread, delivery and review. A card's column is never stored: it comes from its tasks (cardColumn). One order for
// everyone (byRank): the screen shows it and the agents take work in it. A task with no card reads as a card of one.
import type { Epic } from './goals'
import { gaveUp, onClock, onHold, onTrain, returnedWork, startsLater, stuckWait } from './board-work'
import type { Task } from './types'

// 0 urgent, 1 high, 2 normal, 3 low.
export type Priority = 0 | 1 | 2 | 3
export const NORMAL: Priority = 2
export const isPriority = (v: unknown): v is Priority => v === 0 || v === 1 || v === 2 || v === 3

export interface Card {
  id: string
  owner: string
  epicId?: string // the project it belongs to; its tasks' own epicId is left as it is
  title: string
  description?: string
  draft?: true // the description was written by the app or an agent and no person has edited it yet
  priority?: Priority // what a person chose; unset: its most important open task
  position: number // smaller first, on the scale of createdAt (ms), so cards and loose tasks sort together
  createdAt: number
  createdBy?: string // the agent that made it; unset: its owner
  archivedAt?: number
}
export interface CardNote {
  id: string
  cardId: string
  at: number
  by: string // the person's or the agent's id
  text: string
}
// Where a document hangs: a card, one of its tasks, or a project.
export type DocPlace = { cardId: string } | { taskId: string } | { epicId: string }
// A document or a link as the reader may see it. `restricted`: it is there, but this reader may not see it: no name, no id.
export type CardDoc = DocPlace & { id: string; at: number; by: string } & (
    | { kind: 'doc'; docId: string; name: string; summary?: string; size: number; updatedAt: number; version: number; folder: string; trashed?: true }
    | { kind: 'link'; url: string; name: string }
    | { kind: 'restricted' }
  )
export interface CardsState {
  cards: Card[] // archived ones left out
  docs: CardDoc[]
  notes: CardNote[]
  targets: BoardTarget[]
}

export const METRICS = ['out', 'time', 'first', 'open', 'rep'] as const
export type Metric = (typeof METRICS)[number]
export interface BoardTarget {
  metric: Metric
  agentId?: string // unset: the whole team
  value: number
}
// One task as the indicators count it: no title, no text.
export interface StatRow {
  agentId?: string
  made: number
  done?: number
  reviewed?: true // it went through a review
  back: number // times it was sent back
  repeated?: true // closed because it repeated another
}

export interface CardInput {
  id?: string
  title?: string // required for a new one
  description?: string
  epicId?: string | null
}

export const MAX_CARD_TITLE = 200
export const MAX_CARD_TEXT = 8_000
export const MAX_CARD_NOTE = 2_000
export const MAX_CARD_TASKS = 20 // open tasks an agent may put on one card
export const MAX_BATCH = 5 // tasks of one card an agent holds at once

// ---------- priority ----------

// "P0" … "P3" as a word in the title is how the team marked it before there was a field.
export function markedPriority(title: string): Priority | undefined {
  const m = /\bP([0-3])\b/.exec(title)
  return m ? (Number(m[1]) as Priority) : undefined
}
export const taskPriority = (t: Pick<Task, 'priority' | 'title'>): Priority => t.priority ?? markedPriority(t.title) ?? NORMAL
const open = (t: Task): boolean => t.state !== 'done'
export const cardPriority = (c: Pick<Card, 'priority'> | undefined, tasks: Task[]): Priority => {
  if (c?.priority !== undefined) return c.priority
  const mine = tasks.filter(open).map(taskPriority)
  return mine.length ? (Math.min(...mine) as Priority) : NORMAL
}
export const epicPriority = (e: Pick<Epic, 'priority'> | undefined): Priority => e?.priority ?? NORMAL

// ---------- one order ----------

export interface Rank {
  priority: Priority
  position: number
}
export const byRank = (a: Rank, b: Rank): number => a.priority - b.priority || a.position - b.position

// Tasks in the order they are to be done: their card's rank first, then their own place inside it. `all` is the whole
// board, since a card's rank comes from all its tasks.
export function inOrder(tasks: Task[], all: Task[], cards: Card[]): Task[] {
  const card = new Map(cards.map((c) => [c.id, c]))
  const groups = new Map<string, Task[]>()
  for (const t of all) if (t.cardId) (groups.get(t.cardId) ?? groups.set(t.cardId, []).get(t.cardId)!).push(t)
  const ranks = new Map<string, Rank>()
  const rankOf = (t: Task): Rank => {
    const c = t.cardId ? card.get(t.cardId) : undefined
    if (!c) return { priority: taskPriority(t), position: t.createdAt }
    const known = ranks.get(c.id)
    if (known) return known
    const r = { priority: cardPriority(c, groups.get(c.id) ?? []), position: c.position }
    ranks.set(c.id, r)
    return r
  }
  return [...tasks].sort((a, b) => byRank(rankOf(a), rankOf(b)) || (a.cardId ?? '').localeCompare(b.cardId ?? '') || inCard(a, b))
}
// Inside a card: what matters most, then the order the person gave, then the oldest.
export const inCard = (a: Task, b: Task): number => taskPriority(a) - taskPriority(b) || a.position - b.position || a.createdAt - b.createdAt

// Dropped between two neighbours: it takes a place between them and, only if it must, their priority.
export function dropBetween(was: Priority, above: Rank | undefined, below: Rank | undefined): Rank {
  const priority = Math.max(above?.priority ?? 0, Math.min(below?.priority ?? 3, was)) as Priority
  const lo = above && above.priority === priority ? above.position : undefined
  const hi = below && below.priority === priority ? below.position : undefined
  const position = lo !== undefined && hi !== undefined ? (lo + hi) / 2 : lo !== undefined ? lo + 60_000 : hi !== undefined ? hi - 60_000 : Date.now()
  return { priority, position }
}

// ---------- the column ----------

// Where one task stands, for the person whose board it is.
// 'check': an agent is reviewing it. 'later': not started, and its time or the task before it hasn't come.
export type Standing = 'you' | 'todo' | 'later' | 'doing' | 'check' | 'wait' | 'done'
// `asked`: its agent left the person a question or an approval on it (the caller knows, from the inbox).
export function standingOf(t: Task, all: Task[], now: number, asked = false): Standing {
  if (t.state === 'done') return 'done'
  if (asked || t.suggestedBy || stuckWait(t) || gaveUp(t) || (t.personId && t.personId === t.owner) || (t.state === 'review' && t.reviewStage !== 'agent')) return 'you'
  if (t.state === 'review') return 'check'
  if (onTrain(t) || onHold(t, now)) return 'wait'
  if (t.state === 'doing' || t.routineId) return 'doing'
  return startsLater(t, all, now) ? 'later' : 'todo'
}
// Whether someone could take it now.
export const isFree = (t: Task, all: Task[], now: number): boolean =>
  !t.state && !t.suggestedBy && !t.personId && !t.routineId && !onClock(t, now) && !returnedWork(t) && !(t.blockedBy && all.some((x) => x.id === t.blockedBy && open(x)))

export type CardColumn = 'you' | 'todo' | 'doing' | 'wait' | 'done'
export function cardColumn(tasks: Task[], all: Task[], now: number, asked: (t: Task) => boolean = () => false): CardColumn {
  if (!tasks.length) return 'todo'
  const at = tasks.map((t) => standingOf(t, all, now, asked(t)))
  if (at.every((s) => s === 'done')) return 'done'
  if (at.includes('you')) return 'you'
  if (at.includes('doing') || at.includes('check')) return 'doing'
  return at.includes('wait') || !at.includes('todo') ? 'wait' : 'todo'
}

// ---------- the same subject ----------

const words = (s: string): Set<string> =>
  new Set(
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3)
  )
// The open card whose title says about the same, for a new task to go in instead of opening another.
export function similarCard(title: string, cards: Card[]): Card | undefined {
  const mine = words(title)
  if (mine.size < 2) return undefined
  let best: { card: Card; score: number } | undefined
  for (const card of cards) {
    const theirs = words(card.title)
    const shared = [...mine].filter((w) => theirs.has(w)).length
    const score = shared / Math.min(mine.size, theirs.size || 1)
    if (shared >= 2 && score >= 0.6 && (!best || score > best.score)) best = { card, score }
  }
  return best?.card
}
