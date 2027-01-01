// How a project stands: what is done of it, whether it needs attention and why, and what its dates push. Pure, so the
// core, the screen and the tests work it out the same way. Days are yyyy-mm-dd, counted in UTC so no clock change moves them.
import type { FlowMilestone, FlowProject } from './types'
import type { FlowProjectSum } from './view'

const DAY = 86_400_000
export const dayMs = (d: string): number => Date.parse(`${d}T00:00:00Z`)
export const daysTo = (a: string, b: string): number => Math.round((dayMs(b) - dayMs(a)) / DAY)
export const addDays = (d: string, n: number): string => new Date(dayMs(d) + n * DAY).toISOString().slice(0, 10)

// ---------- dates that push dates ----------

export const moveMilestones = (p: Pick<FlowProject, 'milestones'>, by: number): FlowMilestone[] => p.milestones.map((m) => (!m.done && by ? { ...m, date: addDays(m.date, by) } : m))

// Who comes after can't start before the one before ends: each is pushed by what is missing, and so on down the line.
// `all` is changed in place; returns who moved. Finished projects stay where they were.
export function push<P extends Pick<FlowProject, 'id' | 'after' | 'doneAt' | 'start' | 'end' | 'milestones'>>(all: P[], from: string): P[] {
  const moved = new Map<string, P>()
  const queue = [from]
  while (queue.length) {
    const a = all.find((p) => p.id === queue[0])
    queue.shift()
    if (!a?.end) continue
    for (const q of all) {
      if (!q.after.includes(a.id) || q.doneAt || !q.start || !q.end || q.id === from || q.start > a.end) continue
      const by = daysTo(q.start, a.end) + 1
      Object.assign(q, { start: addDays(q.start, by), end: addDays(q.end, by), milestones: moveMilestones(q, by) })
      moved.set(q.id, q)
      queue.push(q.id)
    }
  }
  return [...moved.values()]
}

// What would move if this project had these dates, for the screen to show before saving.
export function pushed<P extends Pick<FlowProject, 'id' | 'after' | 'doneAt' | 'start' | 'end' | 'milestones'>>(all: P[], id: string, dates: { start?: string; end?: string }): { id: string; start?: string; end?: string }[] {
  const copy = all.map((p) => ({ ...p, ...(p.id === id ? { start: dates.start, end: dates.end } : {}) }))
  return push(copy, id).map((p) => ({ id: p.id, start: p.start, end: p.end }))
}

// ---------- what is done ----------

// One card as the sum counts it. The caller says what holds it: that takes the board's rules.
export interface SumCard { done: boolean; archived: boolean; steps: [done: number, total: number]; late?: boolean; waiting?: boolean; mine?: boolean; working?: boolean; tokens?: number; today?: number }

// How much of a card was done from `since` on, in the units the sum counts: one finished then brings what was still open on it.
export function doneSince(since: number, doneAt: number | undefined, total: number, steps: number[]): number {
  if (doneAt === undefined) return steps.filter((at) => at >= since).length
  return doneAt < since ? 0 : Math.max(1, total) - steps.filter((at) => at < since).length
}

// A card counts its subtasks, or one without them. A finished one counts whole, whatever was left open on it; one put
// away unfinished doesn't count.
export function projectSum(cards: SumCard[]): FlowProjectSum {
  const sum: FlowProjectSum = { done: 0, total: 0, cards: 0, open: 0, late: 0, waiting: 0, mine: 0, working: 0 }
  for (const c of cards) {
    if (c.tokens) sum.tokens = (sum.tokens ?? 0) + c.tokens // spent all the same on one put away
    if (c.archived && !c.done) continue
    const total = Math.max(1, c.steps[1])
    sum.cards++
    sum.total += total
    sum.done += c.done ? total : c.steps[1] ? c.steps[0] : 0
    if (c.today) sum.today = (sum.today ?? 0) + c.today
    if (c.done) continue
    sum.open++
    for (const k of ['late', 'waiting', 'mine', 'working'] as const) if (c[k]) sum[k]++
  }
  return sum
}

// Both from 0 to 1. With no cards nothing is done; with no dates no time has gone.
export const doneShare = (s: Pick<FlowProjectSum, 'done' | 'total'>): number => (s.total ? s.done / s.total : 0)
export function timeShare(p: Pick<FlowProject, 'start' | 'end'>, today: string): number {
  if (!p.start || !p.end) return 0
  // The last day counts: at its start that day is still to be worked.
  return Math.min(1, Math.max(0, daysTo(p.start, today) / (daysTo(p.start, p.end) + 1)))
}

// ---------- how it stands ----------

export type ProjectStateKey = 'done' | 'no_dates' | 'late' | 'attention' | 'future' | 'empty' | 'on_track'
export interface ProjectState {
  state: ProjectStateKey
  days?: number // late: since its end; future: until it starts
  before?: string // attention: the project it comes after that ends once this one has begun
  cards?: number // attention: its cards past their date
  behind?: true // attention: much more time gone than work done
}
const LAG = 0.25 // of the time gone, before being behind says anything, and how far behind that is

// The first that applies. Attention says every reason it has.
export function projectState(p: Pick<FlowProject, 'id' | 'after' | 'start' | 'end' | 'doneAt'>, sum: FlowProjectSum, all: Pick<FlowProject, 'id' | 'end' | 'doneAt'>[], today: string): ProjectState {
  if (p.doneAt) return { state: 'done' }
  if (!p.start || !p.end) return { state: 'no_dates' }
  if (p.end < today) return { state: 'late', days: daysTo(p.end, today) }
  const before = all.find((x) => p.after.includes(x.id) && !x.doneAt && !!x.end && x.end >= p.start!)
  const time = timeShare(p, today)
  const behind = sum.cards > 0 && time > LAG && time - doneShare(sum) > LAG
  if (before || sum.late || behind) return { state: 'attention', ...(before ? { before: before.id } : {}), ...(sum.late ? { cards: sum.late } : {}), ...(behind ? { behind: true as const } : {}) }
  if (p.start > today) return { state: 'future', days: daysTo(today, p.start) }
  return { state: sum.cards ? 'on_track' : 'empty' }
}
