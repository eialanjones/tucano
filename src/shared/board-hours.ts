// The board's hours: at what times the app hands out tasks, and at what pace. Only sums over a plan: no clock, no
// storage. Times are minutes since midnight in the plan's own time zone (the server runs in UTC, people don't).
export type Pace = 'normal' | 'fast'
export interface Band {
  from: number
  to: number // `from` or before it: it ends on the next day
  pace: Pace
}
export type Week = Band[][] // Monday first
export interface Speed {
  next: number // minutes between finishing and getting the next task
  nudge: number // minutes with no movement before the app asks about held work
  max: number // agents working at once; 0: all
}
export interface BoardPlan {
  mode: 'always' | 'week'
  week: Week
  tz: string
  urgent: boolean // an urgent task goes out even outside the hours
  review: boolean // deliveries are still checked outside the hours
  speeds: Record<Pace, Speed>
  brake: number | null // % of the 5-hour quota that brings Fast down to Normal
  own: Record<string, Pace> // agents that don't follow the board's pace
  head: boolean // the head of the team may change the pace
}
export type Doing = Pace | 'off'

export const DAY = 1440
const WEEK = 7 * DAY
export const SPEEDS: Record<Pace, Speed> = { normal: { next: 20, nudge: 10, max: 0 }, fast: { next: 0, nudge: 2, max: 0 } }

const WORKDAYS = [0, 1, 2, 3, 4]
const week = (of: (day: number) => Band[]): Week => Array.from({ length: 7 }, (_, d) => of(d))
export const PRESETS: Record<'office' | 'nights', Week> = {
  office: week((d) => (WORKDAYS.includes(d) ? [{ from: 480, to: 1140, pace: 'fast' }] : [])),
  nights: week((d) => (WORKDAYS.includes(d) ? [{ from: 0, to: 480, pace: 'normal' }, { from: 480, to: 1140, pace: 'fast' }, { from: 1140, to: 0, pace: 'normal' }] : [{ from: 0, to: 0, pace: 'normal' }]))
}
export const sameWeek = (a: Week, b: Week): boolean => JSON.stringify(a) === JSON.stringify(b)

export const length = (b: Band): number => (b.to > b.from ? b.to - b.from : b.to + DAY - b.from)
interface Span {
  day: number
  from: number // minutes since Monday 00:00
  to: number
  pace: Pace
}
const spans = (w: Week): Span[] => w.flatMap((bands, day) => bands.map((b) => ({ day, from: day * DAY + b.from, to: day * DAY + b.from + length(b), pace: b.pace }))).sort((a, b) => a.from - b.from)

// The days with a band that runs into another one.
export function clashes(w: Week): Set<number> {
  const out = new Set<number>()
  const all = spans(w)
  all.forEach((a, i) => {
    const b = all[(i + 1) % all.length]!
    if (all.length > 1 && a.to > (i + 1 === all.length ? b.from + WEEK : b.from)) (out.add(a.day), out.add(b.day))
  })
  return out
}

// What a day's strip shows, with what comes over from the day before.
export function strip(w: Week, day: number): { from: number; to: number; pace: Pace }[] {
  const start = day * DAY
  return spans(w)
    .flatMap((s) => [s, { ...s, from: s.from - WEEK, to: s.to - WEEK }])
    .filter((s) => s.to > start && s.from < start + DAY)
    .map((s) => ({ from: Math.max(0, s.from - start), to: Math.min(DAY, s.to - start), pace: s.pace }))
}

export const weekMinutes = (w: Week, pace?: Pace): number => w.flat().filter((b) => !pace || b.pace === pace).reduce((n, b) => n + length(b), 0)

// Minutes since Monday 00:00 in the time zone.
export function weekMinute(at: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]))
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p['weekday']!) * DAY + Number(p['hour']) * 60 + Number(p['minute'])
}

const paceAt = (all: Span[], m: number): Doing => all.find((s) => (m >= s.from && m < s.to) || (m + WEEK >= s.from && m + WEEK < s.to))?.pace ?? 'off'

export interface Change {
  pace: Doing
  inMin: number
  day: number
  minute: number
  days: number // 0: today, 1: tomorrow
}
// What the hours say now, and when that changes (none: never).
export function scheduled(w: Week, at: number, tz: string): { now: Doing; next?: Change } {
  const all = spans(w)
  const m = weekMinute(at, tz)
  const now = paceAt(all, m)
  const edges = [...new Set(all.flatMap((s) => [s.from % WEEK, s.to % WEEK]))].map((e) => (e - m + WEEK) % WEEK || WEEK).sort((a, b) => a - b)
  for (const inMin of edges) {
    const t = (m + inMin) % WEEK
    const pace = paceAt(all, t)
    if (pace !== now) return { now, next: { pace, inMin, day: Math.floor(t / DAY), minute: t % DAY, days: Math.floor((m + inMin) / DAY) - Math.floor(m / DAY) } }
  }
  return { now }
}
