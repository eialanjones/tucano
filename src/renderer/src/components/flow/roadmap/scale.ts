// The ruler of the timeline: whole days on one side, pixels on the other. A day is yyyy-mm-dd and is counted in UTC, as
// progress.ts does, so no clock change makes one longer.
import { locale } from '../../../../../shared/lang'
import { addDays, dayMs, daysTo } from '../../../../../shared/flow/progress'

export type Zoom = 'days' | 'weeks' | 'months' | 'year'
export const ZOOM: Record<Zoom, number> = { days: 36, weeks: 15, months: 5.2, year: 2.3 } // the width of a day
const [LEAST, MOST] = [1.2, 60]
export const clampPx = (px: number): number => Math.max(LEAST, Math.min(MOST, px))
export const nearest = (px: number): Zoom => (Object.keys(ZOOM) as Zoom[]).reduce((a, b) => (Math.abs(Math.log(ZOOM[b] / px)) < Math.abs(Math.log(ZOOM[a] / px)) ? b : a))

export const dayNo = (day: string): number => Math.round(dayMs(day) / 86_400_000)
export const dayAt = (no: number): string => addDays('1970-01-01', Math.floor(no))
export const lengthOf = (s: { start: string; end: string }): number => daysTo(s.start, s.end) + 1

// Everything that has dates, with some air around it.
export function fitTo(days: (string | undefined)[], today: string, room: number): { px: number; left: number } {
  const all = [today, ...days.filter((d): d is string => !!d)].map(dayNo)
  const [a, b] = [Math.min(...all) - 2, Math.max(...all) + 2]
  const px = Math.max(LEAST, Math.min(40, room / Math.max(18, b - a)))
  return { px, left: a }
}

export interface Band { at: number; len: number; text: string; off?: boolean; now?: boolean } // at: the day it starts on, counted as dayNo
const formats = new Map<string, Intl.DateTimeFormat>()
function format(no: number, o: Intl.DateTimeFormatOptions): string {
  const key = locale() + JSON.stringify(o)
  const f = formats.get(key) ?? formats.set(key, new Intl.DateTimeFormat(locale(), { ...o, timeZone: 'UTC' })).get(key)!
  const s = f.format(no * 86_400_000).replace(/ de /g, ' ').replace(/\./g, '')
  return s.charAt(0).toUpperCase() + s.slice(1)
}
export const weekday = (no: number): number => (((no + 4) % 7) + 7) % 7 // 0 is Sunday
const monthStart = (no: number, plus = 0): number => {
  const d = new Date(no * 86_400_000)
  return Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + plus, 1) / 86_400_000)
}

// The two lines on top, between two days: months over days or weeks; from afar, years over months.
export function bands(a: number, b: number, px: number, today: number): { big: Band[]; small: Band[] } {
  const months: Band[] = []
  for (let m = monthStart(a); m < b; m = monthStart(m, 1)) months.push({ at: m, len: monthStart(m, 1) - m, text: '', now: today >= m && today < monthStart(m, 1) })
  if (px < 6.5) {
    const years: Band[] = []
    for (const m of months) {
      const text = String(new Date(m.at * 86_400_000).getUTCFullYear())
      const last = years.at(-1)
      if (last?.text === text) last.len += m.len
      else years.push({ at: m.at, len: m.len, text })
    }
    return { big: years, small: months.map((m) => ({ ...m, text: format(m.at, { month: px * 30 < 40 ? 'narrow' : 'short' }) })) }
  }
  const small: Band[] = []
  if (px >= 21) for (let d = a; d < b; d++) small.push({ at: d, len: 1, text: format(d, { day: 'numeric' }), off: weekday(d) % 6 === 0, now: d === today })
  // By weeks: the Monday each one starts on.
  else for (let d = a - ((weekday(a) + 6) % 7); d < b; d += 7) small.push({ at: d, len: 7, text: format(d, { day: 'numeric' }), now: today >= d && today < d + 7 })
  return { big: months.map((m) => ({ ...m, text: format(m.at, { month: 'long', year: 'numeric' }) })), small }
}

// From where one ends to where the next begins. `gap`: half a row, to go round when the next one begins too early.
export function linkPath(x1: number, y1: number, x2: number, y2: number, gap: number): string {
  const down = y2 > y1 ? 1 : -1
  const r = 7
  const turn = (dx: number, dy: number, first: 'h' | 'v'): string => (first === 'h' ? `q${dx * r} 0 ${dx * r} ${dy * r}` : `q0 ${dy * r} ${dx * r} ${dy * r}`)
  const mid = Math.max(x1 + 12, Math.min(x1 + 18, x2 - 12))
  if (x2 - 14 >= mid) return `M${x1} ${y1}H${mid - r}${turn(1, down, 'h')}V${y2 - r * down}${turn(1, down, 'v')}H${x2 - 3}`
  return `M${x1} ${y1}h${12 - r}${turn(1, down, 'h')}V${y2 - (gap + 2 + r) * down}${turn(-1, down, 'v')}H${x2 - 16 + r}${turn(-1, down, 'h')}V${y2 - r * down}${turn(1, down, 'v')}H${x2 - 3}`
}
