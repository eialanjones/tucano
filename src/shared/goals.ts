import type { Priority } from './cards'
import type { Schedule, Task } from './types'

// The board's goals (Quadro): what a person wants to reach, the epics that lead there, and how we know.
// Pure types and arithmetic only: the core and the screen both read progress the same way.

// How we know a goal was reached. 'work': the board counts accepted tasks. 'number': readings of a
// number toward a target. 'check': an agent checks a condition and records 1 (holds) or 0, with proof.
export type MeasureHow = 'work' | 'number' | 'check'
export interface Measure {
  how: MeasureHow
  label?: string // the number or condition, in the person's words
  unit?: string
  start?: number
  target?: number
  agentId?: string // who takes the readings
  routineId?: string // the routine that takes them
  schedule?: Schedule // when it takes them
  source?: 'feed' // a 'number' goal whose readings come from a source that sends them (GoalFeed), not from a person or an agent
}

// ---------- a goal fed by a source ----------

// A system that knows the facts (an error tracker, a store, a CRM) sends the goal's number by itself, computed the
// same way every time, with what the screen needs to explain it: a value per day, what was left out and why, the
// things behind the number (items) and whether each part of the source is still reporting (signals). The core keeps
// the latest feed (src/core/goal-feed.ts) and writes one reading per finished day from `days`.
export interface FeedMark {
  kind: 'release' | 'peak'
  label: string
}
export interface FeedDay {
  d: string // the day, YYYY-MM-DD, in the source's own time zone
  value: number
  events?: number // how many things happened behind the value (a value of 3 people can be 40 events)
  noise?: number // how many were left out of the count
  marks?: FeedMark[]
}
// Where one thing behind the number stands. 'new': first seen in the last two days. 'returned': back after a quiet
// stretch. 'active': still happening. 'observing': quiet for a couple of days. 'proven': quiet long enough to call it gone.
export type FeedItemState = 'returned' | 'new' | 'active' | 'observing' | 'proven'
export interface FeedItem {
  ref: string // stable across feeds: the same thing keeps its ref
  group?: string // which part of the source it belongs to (an app, a store)
  title: string
  state: FeedItemState
  value7: number // what it added to the number over the last 7 days
  valueToday?: number
  events7?: number
  first: string // ISO moments
  last: string
  since: string // the start of its latest burst: a new `since` on a 'new' or 'returned' item is a new occurrence
  release?: string
}
export type FeedSignalState = 'ok' | 'quiet' | 'silent' | 'never'
export interface FeedSignal {
  name: string
  state: FeedSignalState // 'silent': it used to report and stopped; 'quiet': little to report; 'never': nothing ever came
  last?: string // ISO
  usual?: number // how much it usually reports per day
}
export interface GoalFeed {
  v: 1
  at: string // ISO: when the source computed it
  unit?: string
  say?: { one: string; many: string } // the words after the number: "pessoa viu erro" / "pessoas viram erro"
  value: number // the last finished day's value
  day: string // that day
  today?: { value: number; events?: number } // the day in progress
  days: FeedDay[] // oldest first, the day in progress last
  noise?: { label: string; events: number }[] // what was left out over the last 7 days, largest first
  items?: FeedItem[]
  signals?: FeedSignal[]
  link?: string // where to look at the source itself
}
export interface GoalFeedState {
  feed: GoalFeed
  receivedAt: number
  tasks: Record<string, string> // item ref -> the board task the app opened for its latest occurrence
}
export const FEED_STALE_MS = 45 * 60_000 // a feed older than this is said to be late on the screen
// "Without letting this get worse": `below` must stay under `limit`, `above` must stay over it.
export interface Guard {
  label: string
  limit: number
  direction: 'below' | 'above'
}
export type GoalState = 'active' | 'reached' | 'archived'
export interface Goal {
  id: string
  owner: string
  title: string
  measure: Measure
  guard?: Guard
  position: number // smallest first: the first one is in focus
  state: GoalState
  createdAt: number
  reachedAt?: number
}
export interface Reading {
  id: string
  goalId: string
  at: number
  value: number
  note?: string // the proof
  by: string // the agent or person that took it
  guardValue?: number
}
export interface Epic {
  id: string
  goalId: string // '': a project with no goal
  owner: string
  title: string
  why?: string
  doneWhen?: string
  outOfScope?: string
  agentId?: string
  bet?: number // how much it bets to move the goal's number
  position: number
  state: 'open' | 'done'
  createdAt: number
  doneAt?: number
  priority?: Priority // what a person chose; unset: normal (src/shared/cards.ts)
}
// An epic's memory: what was learned or decided while working on it.
export interface EpicNote {
  id: string
  epicId: string
  at: number
  text: string
  by: string
  taskId?: string
}
// What an agent handed in for a task.
export interface Delivery {
  text: string
  artifactIds: string[]
  at: number
  requestId?: string // the message that asked the reviewer agent to look at it (src/core/delivery.ts)
  held?: true // in review, not sent to the reviewer yet: it waits for the board's hours (src/core/delivery-route.ts)
  unfinished?: true // not a hand-in: the app sent the work to the reviewer because its agent stopped moving on it
}
export interface GoalsState {
  goals: Goal[]
  epics: Epic[]
  notes: EpicNote[]
  readings: Reading[]
  feeds?: Record<string, GoalFeedState> // by goal id, for goals fed by a source
}
export interface GoalInput {
  id?: string
  title: string
  measure: Measure
  guard?: Guard | null
  state?: GoalState
}
export interface EpicInput {
  id?: string
  goalId?: string // left out keeps it; '' is a project with no goal
  title: string
  why?: string
  doneWhen?: string
  outOfScope?: string
  agentId?: string | null
  bet?: number | null
  state?: 'open' | 'done'
  position?: number
  priority?: Priority | null
}

export const MAX_GOAL_TITLE = 200
export const MAX_EPIC_TITLE = 200
export const MAX_EPIC_TEXT = 2_000 // why, doneWhen, outOfScope
export const MAX_EPIC_NOTE = 600
export const MAX_BRIEF_NOTES = 8 // how many of an epic's latest notes go in an agent's briefing
export const MAX_REVIEW_ROUNDS = 2 // refusals by the agent reviewer before it goes up (to the area's head, or with none the person)

// ---------- progress ----------

// A suggestion isn't on the list until its owner accepts it, so it counts for nothing.
const counted = (tasks: Task[]): Task[] => tasks.filter((t) => !t.suggestedBy)

export const tasksOfEpic = (tasks: Task[], epicId: string): Task[] => tasks.filter((t) => t.epicId === epicId)
export const tasksOfGoal = (tasks: Task[], epics: Epic[], goalId: string): Task[] => {
  const ids = new Set(epics.filter((e) => e.goalId === goalId).map((e) => e.id))
  return tasks.filter((t) => t.epicId !== undefined && ids.has(t.epicId))
}

export interface Progress {
  accepted: number
  waiting: number // waiting for the person's ok
  doing: number
  todo: number
  total: number
}
export function progressOf(tasks: Task[]): Progress {
  const p: Progress = { accepted: 0, waiting: 0, doing: 0, todo: 0, total: 0 }
  for (const t of counted(tasks)) {
    p.total++
    if (t.state === 'done') p.accepted++
    else if (t.state === 'review' && t.reviewStage === 'person') p.waiting++
    else if (t.state === 'doing' || t.state === 'review') p.doing++
    else p.todo++
  }
  return p
}

const endOfDay = (t: number): number => {
  const d = new Date(t)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1
}

// What is left to accept at the end of each local day, from the first task's day to today.
export function burnSeries(tasks: Task[], now: number): { at: number; left: number }[] {
  const list = counted(tasks)
  if (!list.length) return []
  const first = Math.min(...list.map((t) => t.createdAt))
  const out: { at: number; left: number }[] = []
  const d = new Date(first)
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const last = endOfDay(now)
  while (day.getTime() <= last) {
    const end = endOfDay(day.getTime())
    let left = 0
    for (const t of list) {
      if (t.createdAt > end) continue
      const accepted = t.acceptedAt ?? t.doneAt
      if (t.state === 'done' && accepted !== undefined && accepted <= end) continue
      left++
    }
    out.push({ at: day.getTime(), left })
    day.setDate(day.getDate() + 1)
  }
  return out
}

// When the straight pace from the first point to the last reaches `target`.
export function forecast(points: { at: number; value: number }[], target: number): number | undefined {
  if (points.length < 2) return undefined
  const sorted = [...points].sort((a, b) => a.at - b.at)
  const first = sorted[0]!
  const last = sorted[sorted.length - 1]!
  const elapsed = last.at - first.at
  if (elapsed <= 0) return undefined
  const pace = (last.value - first.value) / elapsed
  const remaining = target - last.value
  if (remaining === 0) return last.at
  if (pace === 0) return undefined
  // Past the target already, and the target lies ahead in the direction the series moves: reached at its last point.
  // The other way round the series is moving away from the target, so there is no date.
  if (pace * remaining < 0) return (target - first.value) * pace > 0 ? last.at : undefined
  return last.at + remaining / pace
}

const sortedReadings = (readings: Reading[]): Reading[] => [...readings].sort((a, b) => a.at - b.at)

// How much the number moved from when the epic ended to the next reading. Never says why.
export function movedAfter(epic: Epic, readings: Reading[]): number | undefined {
  if (epic.state !== 'done' || epic.doneAt === undefined) return undefined
  const list = sortedReadings(readings.filter((r) => r.goalId === epic.goalId))
  const before = [...list].reverse().find((r) => r.at <= epic.doneAt!)
  const after = list.find((r) => r.at > epic.doneAt!)
  return before && after ? after.value - before.value : undefined
}

// ---------- reached? ----------

const guardBroken = (goal: Goal, list: Reading[]): boolean => {
  const g = goal.guard
  if (!g) return false
  const latest = [...list].reverse().find((r) => r.guardValue !== undefined)
  if (!latest) return false
  return g.direction === 'below' ? latest.guardValue! > g.limit : latest.guardValue! < g.limit
}

// The number or condition alone, without looking at the guard.
const measureReached = (goal: Goal, list: Reading[]): boolean => {
  const latest = list[list.length - 1]
  if (!latest) return false
  if (goal.measure.how === 'check') return latest.value === 1
  const target = goal.measure.target
  if (target === undefined) return false
  const from = goal.measure.start ?? list[0]!.value
  return target >= from ? latest.value >= target : latest.value <= target
}

const workReached = (tasks: Task[]): boolean => {
  const p = progressOf(tasks)
  return p.total > 0 && p.accepted === p.total
}

export function targetReached(goal: Goal, readings: Reading[], tasks: Task[]): boolean {
  const list = sortedReadings(readings.filter((r) => r.goalId === goal.id))
  if (guardBroken(goal, list)) return false
  return goal.measure.how === 'work' ? workReached(tasks) : measureReached(goal, list)
}

export type GoalAlert = 'work-ending' | 'reached-early' | 'guard-worse'

// `tasks`: the goal's own (tasksOfGoal).
export function goalAlerts(goal: Goal, epics: Epic[], tasks: Task[], readings: Reading[]): GoalAlert[] {
  void epics
  const list = sortedReadings(readings.filter((r) => r.goalId === goal.id))
  const alerts: GoalAlert[] = []
  if (guardBroken(goal, list)) alerts.push('guard-worse')
  if (goal.measure.how === 'work') return alerts
  const p = progressOf(tasks)
  const reached = measureReached(goal, list)
  if (reached && p.total > 0 && p.accepted < p.total) alerts.push('reached-early')
  if (!reached && p.total > 0 && p.todo === 0) alerts.push('work-ending')
  return alerts
}
