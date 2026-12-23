// What the board's goals and epics screens read off the store: which goal is in focus, an epic's tasks,
// who is blocked, where a task stands among the agents' cards. Renderer-only; the arithmetic is in
// shared/goals.ts. Nothing here draws.
import { L, locale } from '../../../../shared/lang'
import { progressOf, type Epic, type Goal, type GoalFeedState, type GoalsState, type Reading } from '../../../../shared/goals'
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

// A delivery waits for the person's ok.
export const waitsForMe = (t: Task): boolean => t.state === 'review' && t.reviewStage === 'person'
export const waitingTasks = (tasks: Task[]): Task[] => tasks.filter(waitsForMe).sort((a, b) => (a.delivery?.at ?? 0) - (b.delivery?.at ?? 0))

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
