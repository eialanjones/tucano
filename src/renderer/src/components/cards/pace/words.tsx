// The words and signs of the board's pace.
import type { ReactNode } from 'react'
import { DAY, type Doing, type Speed } from '../../../../../shared/board-hours'
import { L, locale } from '../../../../../shared/lang'
import type { PaceNow } from './usePace'

export type Sign = Doing | 'stop' | 'paused'
const NAMES: Record<Sign, () => string> = {
  fast: () => L('ui.cards.pace.fast'),
  normal: () => L('ui.cards.pace.normal'),
  off: () => L('ui.cards.pace.off'),
  stop: () => L('ui.cards.pace.stop'),
  paused: () => L('ui.cards.pace.paused')
}
export const nameOf = (of: Sign): string => NAMES[of]()

const BARS = <path d="M9 7v10M15 7v10" />
const SIGNS: Record<Sign, ReactNode> = {
  fast: <path d="m5 6.5 5.5 5.5L5 17.5M13 6.5l5.5 5.5-5.5 5.5" />,
  normal: <path d="m9 6.5 5.5 5.5L9 17.5" />,
  off: <path d="M19 14.2A7.5 7.5 0 0 1 9.8 5 7.5 7.5 0 1 0 19 14.2z" />,
  stop: BARS,
  paused: BARS
}
export const PaceSign = ({ of }: { of: Sign }): ReactNode => (
  <span className={`cq-ps is-${of}`} aria-hidden="true"><svg className="cq-i" viewBox="0 0 24 24">{SIGNS[of]}</svg></span>
)

// For <input type="time"> only; text on screen uses timeWords.
export const clock = (m: number): string => `${String(Math.floor((m % DAY) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const timeWords = (m: number): string => new Date(Date.UTC(2024, 0, 1, 0, m)).toLocaleTimeString(locale(), { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
// Monday is 0. Without Portuguese's "-feira", which doesn't fit the week's rows.
export const dayName = (d: number): string => new Date(Date.UTC(2024, 0, 1 + d)).toLocaleDateString(locale(), { timeZone: 'UTC', weekday: 'long' }).split('-')[0]!
export const dayTitle = (d: number): string => dayName(d).replace(/^./, (c) => c.toLocaleUpperCase(locale()))
export const span = (m: number): string =>
  m < 60 ? L('ui.cards.pace.minutes', { m }) : m % 60 ? L('ui.cards.pace.hoursMinutes', { h: Math.floor(m / 60), m: m % 60 }) : L('ui.cards.pace.hours', { h: m / 60 })
export const nextWords = (s: Speed): string => (s.next === 0 ? L('ui.cards.pace.nextAtOnce') : L('ui.cards.pace.nextAfter', { time: span(s.next) }))

// "19:00", "tomorrow, 08:00", "monday, 08:00": in the hours' time zone when there are hours, else this computer's.
export function whenWords(p: PaceNow, at: number): string {
  const timeZone = p.plan.mode === 'week' ? p.plan.tz : undefined
  const date = (t: number): number => Date.parse(new Date(t).toLocaleDateString('en-CA', { ...(timeZone ? { timeZone } : {}) }))
  const zone = timeZone ? { timeZone } : {}
  const time = new Date(at).toLocaleTimeString(locale(), { ...zone, hour: '2-digit', minute: '2-digit' })
  const days = Math.round((date(at) - date(p.at)) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return L('ui.cards.pace.tomorrowAt', { time })
  const day = new Date(at).toLocaleDateString(locale(), days < 7 ? { ...zone, weekday: 'long' } : { ...zone, day: 'numeric', month: 'short' })
  return L('ui.cards.pace.dayAt', { day, time })
}

const running = (p: PaceNow): boolean => p.doing === 'normal' || p.doing === 'fast'

// The short line beside the pace, on the button.
export function shortLine(p: PaceNow): string {
  if (p.doing === 'paused') return ''
  if (running(p) && p.quiet) return L('ui.cards.pace.quietShort')
  if (p.braked) return L('ui.cards.pace.brakeShort')
  if (p.hold) return p.hold.until === null ? L('ui.cards.pace.untilIChange') : L('ui.cards.pace.until', { when: whenWords(p, p.hold.until) })
  if (p.doing === 'stop') return ''
  if (p.plan.mode === 'always') return L('ui.cards.pace.allDay')
  if (!p.nextAt) return ''
  const when = whenWords(p, p.nextAt)
  return p.doing === 'off' ? L('ui.cards.pace.backShort', { when }) : L('ui.cards.pace.until', { when })
}

export function longLine(p: PaceNow): string {
  if (p.doing === 'paused') return L('ui.cards.pace.pausedLine')
  if (p.hold?.until) return L('ui.cards.pace.holdLine', { when: whenWords(p, p.hold.until) })
  if (p.doing === 'stop') return L('ui.cards.pace.stopLine')
  if (p.hold) return p.plan.mode === 'week' ? L('ui.cards.pace.holdOpenHours') : L('ui.cards.pace.holdOpen')
  if (p.plan.mode === 'always') return L('ui.cards.pace.anyTimeLine')
  if (p.doing === 'off') return p.nextAt ? L('ui.cards.pace.offLine', { when: whenWords(p, p.nextAt) }) : L('ui.cards.pace.offNote')
  if (!p.next || !p.nextAt) return L('ui.cards.pace.allWeekLine')
  const when = whenWords(p, p.nextAt)
  return p.next.pace === 'off' ? L('ui.cards.pace.closesLine', { when }) : L('ui.cards.pace.changesLine', { when, pace: nameOf(p.next.pace) })
}

// What holds the board back besides the pace itself.
export function brakes(p: PaceNow): string[] {
  return [
    ...(running(p) && p.quiet ? [L('ui.cards.pace.quietNote')] : []),
    ...(p.braked && p.plan.brake !== null ? [L('ui.cards.pace.brakeNote', { n: p.plan.brake })] : [])
  ]
}
