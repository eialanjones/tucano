// Dates and times as the board says them. A due date is a day: it is kept as the last minute of that day where the
// person is (dueOf), and read back as that day in the same place, so no server's own zone ever counts.
import { L, locale } from '../../../../shared/lang'

const DAY = 86_400_000
const formats = new Map<string, Intl.DateTimeFormat>()
const format = (at: number, o: Intl.DateTimeFormatOptions): string => {
  const key = locale() + JSON.stringify(o)
  const f = formats.get(key) ?? formats.set(key, new Intl.DateTimeFormat(locale(), o)).get(key)!
  return f.format(at)
}
// "23 dez", not "23 de dez.": it goes in small places.
const short = (s: string): string => s.replace(/ de /g, ' ').replace(/\./g, '')

// ---------- a day, yyyy-mm-dd ----------

export function dayOf(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const parts = (day: string): [number, number, number] => {
  const [y, m, d] = day.split('-').map(Number)
  return [y ?? 1970, (m ?? 1) - 1, d ?? 1]
}
export const startOf = (day: string): number => new Date(...parts(day)).getTime()
export const dueOf = (day: string): number => new Date(...parts(day), 23, 59).getTime()
export function plusDays(day: string, n: number): string {
  const [y, m, d] = parts(day)
  return dayOf(new Date(y, m, d + n).getTime())
}
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// ---------- in words ----------

// Whole days on the calendar from now: 0 today, 1 tomorrow, -1 yesterday.
export const inDays = (at: number, now: number): number => Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY)
export const isLate = (due: number | undefined, now: number): boolean => due !== undefined && due < now

// "23 dez", with the year when it is far enough for it to be in doubt.
export const dateWords = (at: number, now: number): string =>
  short(format(at, { day: 'numeric', month: 'short', ...(Math.abs(at - now) < 200 * DAY || new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) }))
// "hoje", "amanhã", "ontem", else the date.
export function dayWords(at: number, now: number): string {
  const n = inDays(at, now)
  return n === 0 ? L('ui.flow.when.today') : n === 1 ? L('ui.flow.when.tomorrow') : n === -1 ? L('ui.flow.when.yesterday') : dateWords(at, now)
}
// A due date as the card's front says it: late, in days; else the day.
export function dueWords(due: number, now: number): string {
  if (!isLate(due, now)) return dayWords(due, now)
  const n = -inDays(due, now)
  return n < 1 ? L('ui.flow.when.wasToday') : L('ui.flow.when.late', { n })
}

const hour = (at: number): string => format(at, { hour: 'numeric', minute: '2-digit' })
// "14:30", "amanhã, 9:00", "23 dez, 9:00".
export const clockWords = (at: number, now: number): string => (inDays(at, now) === 0 ? hour(at) : `${dayWords(at, now)}, ${hour(at)}`)
// The same inside a sentence: "às 14:30", "amanhã às 9:00".
export function atWords(at: number, now: number): string {
  const time = hour(at)
  return inDays(at, now) === 0 ? L('ui.flow.when.at', { time }) : L('ui.flow.when.dayAt', { day: dayWords(at, now), time })
}
// How long, roughly: "5 min", "2 h", "3 dias". Under a minute: "menos de 1 min".
export function longWords(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return L('ui.flow.when.lessThanMin')
  if (min < 60) return L('ui.flow.when.min', { n: min })
  const h = Math.floor(min / 60)
  return h < 24 ? L('ui.flow.when.hours', { n: h }) : L('ui.flow.when.days', { n: Math.floor(h / 24) })
}
// "há 5 min", "há 3 dias"; older than a week, the date.
export function agoWords(at: number, now: number): string {
  const ms = Math.max(0, now - at)
  if (ms < 60_000) return L('ui.flow.when.now')
  return ms < 7 * DAY ? L('ui.flow.when.ago', { time: longWords(ms) }) : dateWords(at, now)
}
