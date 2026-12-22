// What the board's goals and epics screens read off the store: which goal is in focus, an epic's tasks,
// who is blocked, where a task stands among the agents' cards. Renderer-only; the arithmetic is in
// shared/goals.ts. Nothing here draws.
import { L, locale } from '../../../../shared/lang'
import { progressOf, type Epic, type Goal, type GoalFeedState, type GoalsState, type Reading } from '../../../../shared/goals'
import { askPending, onHold, onTrain, returnedWork } from '../../../../shared/board-work'
import type { Task } from '../../../../shared/types'
import type { BoardCard } from '../../board'
import { loadGoals, loadTasks, toast } from '../../store'
import { releaseHolds } from '../boardHold'

// "3 mar", "12 nov": the day, short, in the language of the app.
export const dayLabel = (at: number): string => new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }).replace(/\./g, '')

export const fmt = (n: number): string => n.toLocaleString(locale(), { maximumFractionDigits: 1 })
export const withUnit = (n: number, unit?: string): string => (unit ? `${fmt(n)} ${unit}` : fmt(n))

const byOrder = <T extends { position: number; createdAt: number }>(a: T, b: T): number => a.position - b.position || a.createdAt - b.createdAt

// The goals on screen, the one in focus first (archived ones are out of the way).
export const goalsShown = (s: GoalsState): Goal[] => s.goals.filter((g) => g.state !== 'archived').sort(byOrder)
export const epicsOf = (s: GoalsState, goalId: string): Epic[] => s.epics.filter((e) => e.goalId === goalId).sort(byOrder)
export const readingsOf = (s: GoalsState, goalId: string): Reading[] => s.readings.filter((r) => r.goalId === goalId).sort((a, b) => a.at - b.at)
export const notesOf = (s: GoalsState, epicId: string): GoalsState['notes'] => s.notes.filter((n) => n.epicId === epicId).sort((a, b) => b.at - a.at)

// The task that has to be accepted before this one can start, when it still isn't.
export function blockerOf(t: Task, tasks: Task[]): Task | undefined {
  if (!t.blockedBy) return undefined
  const b = tasks.find((x) => x.id === t.blockedBy)
  return b && b.state !== 'done' ? b : undefined
}

// A delivery waits for the person's ok.
export const waitsForMe = (t: Task): boolean => t.state === 'review' && t.reviewStage === 'person'
export const waitingTasks = (tasks: Task[]): Task[] => tasks.filter(waitsForMe).sort((a, b) => (a.delivery?.at ?? 0) - (b.delivery?.at ?? 0))
export const doneTime = (t: Task): number => t.acceptedAt ?? t.doneAt ?? 0

// Where the tasks of an epic that an agent works on stand among the agents' own cards. While the task is
// being worked on and its card is up (Fazendo, Precisa de você, or stuck), only the card shows, so the work
// isn't drawn twice. Any other time the task stands for it (in review, accepted, or the card came to rest
// without a delivery) and the card is left out; a card that waits on the person is never hidden.
export interface EpicBoard {
  live: Set<string> // tasks whose agent card is on the board (one task per card, card not hidden)
  hidden: Set<string> // agent cards the task stands for
  cardOf: Map<string, string> // task id → the card that holds its work message (live or not)
}
// The card that holds a work message. A task the agent started by itself points at the agent's own reply, and
// that reply can sit on a card keyed by the message it answers (a routine's ask, a person's question), not by
// itself: so look in the cards' replies first and fall back to the message's own key.
export function workCardId(workMessageId: string, cards: ReadonlyMap<string, BoardCard>, byReply: ReadonlyMap<string, string>): string | undefined {
  const own = `m:${workMessageId}`
  return cards.has(own) ? own : byReply.get(workMessageId)
}
// Also by the message a reply answers: work that hangs on the person's ask (src/core/delivery.ts) finds the card
// its answer went to, even when that answer joined an older card.
export function repliesIndex(cards: Iterable<BoardCard>): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of cards) for (const r of c.replies) out.set(r.id, c.id)
  for (const c of cards) for (const r of c.replies) if (r.run?.replyTo && !out.has(r.run.replyTo)) out.set(r.run.replyTo, c.id)
  return out
}

// The person's ask for the delivery, seen on the task's card: still waiting, or what the agent answered without
// handing it in (its first line).
const firstWords = (text: string): string => text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean) ?? ''
export function askState(t: Task, card: BoardCard | undefined, now: number): { asking: boolean; answer?: string } {
  if (t.askedAt === undefined || t.state !== 'doing') return { asking: false }
  const done = [...(card?.replies ?? [])].reverse().find((r) => r.at > t.askedAt! && r.author.kind === 'agent' && r.author.id === t.agentId && r.run?.status !== 'working' && r.text.trim())
  return { asking: askPending(t, now, done?.at), ...(done ? { answer: firstWords(done.text) } : {}) }
}
export function epicBoard(tasks: Task[], cards: ReadonlyMap<string, BoardCard>, now: number): EpicBoard {
  const live = new Set<string>()
  const hidden = new Set<string>()
  const cardOf = new Map<string, string>()
  const claims = new Map<string, number>() // card id → how many tasks point at it
  const byReply = repliesIndex(cards.values())
  const found: { t: Task; id: string; card: BoardCard }[] = []
  for (const t of tasks) {
    if (!t.workMessageId) continue
    const id = workCardId(t.workMessageId, cards, byReply)
    const card = id ? cards.get(id) : undefined
    if (!id || !card) continue
    cardOf.set(t.id, id)
    claims.set(id, (claims.get(id) ?? 0) + 1)
    found.push({ t, id, card })
  }
  // A task still being worked on (in Fazendo, card not done) never hides its card.
  const working = (t: Task, card: BoardCard): boolean => t.state === 'doing' && card.column !== 'done'
  // A task that waits, or came back to "A fazer", stands in its own column instead of its card (which is always in
  // "Fazendo"): unless its agent is replying on it right now, or something under the card asks the person.
  const moved = (t: Task): boolean => onHold(t, now) || onTrain(t) || returnedWork(t)
  const running = (t: Task, card: BoardCard): boolean => card.column === 'doing' && card.state === 'working' && card.agentId === t.agentId
  const asks = (card: BoardCard | undefined, seen = new Set<string>()): boolean => {
    if (!card || seen.has(card.id)) return false
    seen.add(card.id)
    return card.column === 'you' || card.parts.some((p) => asks(cards.get(p), seen))
  }
  for (const { t, id, card } of found) {
    if (working(t, card) && !(moved(t) && !running(t, card))) continue
    if (moved(t) && asks(card)) continue
    // Once the task is in review or accepted, its agent's card is only a duplicate, unless that card asks the
    // person for an approval or a question: then it stays, so nothing waiting on them is hidden.
    const settled = t.state === 'review' || t.state === 'done'
    const waitsOnMe = card.column === 'you' && (card.state === 'approval' || card.state === 'question')
    if (card.column !== 'you' || (settled && !waitsOnMe)) hidden.add(id)
  }
  // The card stands for the task only when no other task shares it and nothing hides it; otherwise the task
  // keeps its own card in Fazendo, so no task vanishes behind another one's card.
  for (const { t, id, card } of found) {
    if (working(t, card) && claims.get(id) === 1 && !hidden.has(id)) live.add(t.id)
  }
  return { live, hidden, cardOf }
}

// The work was handed to the agent a moment ago and its card isn't there yet, or its message isn't in this
// window yet (then a missing card says nothing about the task, so it waits longer before saying "unfinished").
// One that came back to "A fazer" and was taken up again counts from then.
export const justStarted = (t: Task, now: number, loaded: boolean): boolean => t.startedAt !== undefined && now - Math.max(t.startedAt, t.progress?.back !== undefined ? t.progress.at : 0) < (loaded ? 120_000 : 600_000)

// How far a goal is, for the chip and the ring: a fraction and a few words.
export function standing(goal: Goal, tasks: Task[], readings: Reading[], feed?: GoalFeedState): { fraction: number; words: string } {
  if (goal.measure.how === 'work') {
    const p = progressOf(tasks)
    return { fraction: p.total ? p.accepted / p.total : 0, words: p.total ? L('ui.epics.epics.acceptedOfTotal', { accepted: p.accepted, total: p.total }) : L('ui.epics.epics.noTasks') }
  }
  const last = readings.at(-1)
  if (goal.measure.how === 'check') {
    const holds = last?.value === 1
    return { fraction: holds ? 1 : 0, words: !last ? L('ui.epics.epics.notChecked') : holds ? L('ui.epics.epics.holds') : L('ui.epics.epics.notYet') }
  }
  const { target, start } = goal.measure
  // Fed by a source: the chip says how many today, not "167 of 0".
  if (goal.measure.source === 'feed' && feed) {
    const today = feed.feed.today?.value ?? feed.feed.value
    const from = start ?? readings[0]?.value ?? today
    const fraction = target === undefined || target === from ? 0 : Math.max(0, Math.min(1, (today - from) / (target - from)))
    return { fraction, words: L('ui.epics.epics.fmtToday', { fmt: fmt(today) }) }
  }
  if (!last || target === undefined) return { fraction: 0, words: L('ui.epics.epics.noReading') }
  const from = start ?? readings[0]!.value
  const fraction = target === from ? 1 : Math.max(0, Math.min(1, (last.value - from) / (target - from)))
  return { fraction, words: L('ui.epics.epics.fmtOfFmt2', { fmt: fmt(last.value), fmt2: fmt(target) }) }
}

// A call that changes goals or deliveries: says why in plain words when it fails, and reads everything again when it works.
export async function act<T>(job: () => Promise<T>, failed: string): Promise<{ value: T } | undefined> {
  releaseHolds() // the person's own action: the board shows its result at once
  try {
    const value = await job()
    void loadGoals()
    void loadTasks()
    return { value }
  } catch (e) {
    // Same rule as the board's calls: the message reaches the person, without the IPC wrapper around it.
    toast(e instanceof Error && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : failed)
    return undefined
  }
}
