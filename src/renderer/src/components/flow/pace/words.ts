// The board's hours and pace in words, and how a change of them is kept.
import { DAY, scheduled, strip, weekMinutes, type BoardPlan, type Doing, type Pace, type Week } from '../../../../../shared/board-hours'
import { boardNow, type BoardHold } from '../../../../../shared/board-now'
import { L, locale } from '../../../../../shared/lang'
import type { FlowBoardView, FlowDone } from '../../../../../shared/flow/view'
import type { Rhythm } from '../../../../../shared/types'
import { call } from '../../../rpc'
import { flowNow } from '../../../store/flow'
import { saveRule, type SaveOptions } from '../rules/save'
import { clockWords } from '../when'

export type Sign = Doing | 'stop' | 'paused'
export const paceName = (s: Sign): string => ({ fast: L('ui.flow.pace.fast'), normal: L('ui.flow.pace.normal'), off: L('ui.flow.pace.off'), stop: L('ui.flow.pace.stop'), paused: L('ui.flow.pace.paused') })[s]

// Beside the pace, on the button: "até 19:00". Nothing when nothing changes by itself.
export function untilWords(v: FlowBoardView, now: number): string {
  const { doing, hold, nextAt } = v.now
  if (doing === 'paused') return ''
  if (hold) return hold.until === null ? '' : L('ui.flow.pace.until', { when: clockWords(hold.until, now) })
  if (doing === 'stop' || !nextAt) return ''
  return doing === 'off' ? L('ui.flow.pace.back', { when: clockWords(nextAt, now) }) : L('ui.flow.pace.until', { when: clockWords(nextAt, now) })
}
// The same in a sentence, for who opens it.
export function nowWords(v: FlowBoardView, now: number): string {
  const { doing, hold, nextAt, braked } = v.now
  if (doing === 'paused') return L('ui.flow.pace.sayPaused')
  if (v.quiet && doing !== 'stop' && doing !== 'off') return L('ui.flow.board.quietHours')
  if (doing === 'stop') return hold?.until ? L('ui.flow.pace.sayStopUntil', { when: clockWords(hold.until, now) }) : L('ui.flow.pace.sayStop')
  if (hold) return hold.until ? L('ui.flow.pace.sayHold', { when: clockWords(hold.until, now) }) : L('ui.flow.pace.sayHoldOpen')
  if (braked) return L('ui.flow.pace.sayBraked', { n: v.board.pace.plan.brake ?? 80 })
  if (doing === 'off') return nextAt ? L('ui.flow.pace.sayOff', { when: clockWords(nextAt, now) }) : L('ui.flow.pace.sayOffOnly')
  if (v.board.pace.plan.mode === 'always') return L('ui.flow.pace.sayAlways')
  return nextAt ? L('ui.flow.pace.sayUntil', { when: clockWords(nextAt, now) }) : L('ui.flow.pace.sayAllWeek')
}

// ---------- the week ----------

// Inside a sentence each language writes the day its way ("sexta", "Friday"); alone, it starts with a capital.
export const dayIn = (d: number, style: 'long' | 'short' = 'long'): string => new Date(Date.UTC(2024, 0, 1 + d)).toLocaleDateString(locale(), { timeZone: 'UTC', weekday: style }).split('-')[0]!.replace('.', '')
export const dayName = (d: number, style?: 'long' | 'short'): string => dayIn(d, style).replace(/^./, (c) => c.toLocaleUpperCase(locale()))
export const timeWords = (m: number): string => new Date(Date.UTC(2024, 0, 1, 0, m)).toLocaleTimeString(locale(), { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
export const rangeWords = (from: number, to: number): string => (from === 0 && to === DAY ? L('ui.flow.pace.wholeDay') : to === DAY ? L('ui.flow.pace.toMidnight', { from: timeWords(from) }) : L('ui.flow.pace.fromTo', { from: timeWords(from), to: timeWords(to) }))
// Where the hours are from, in words ("Horário de Brasília"), and what time it is there.
export const zoneName = (tz: string): string => new Intl.DateTimeFormat(locale(), { timeZone: tz, timeZoneName: 'longGeneric' }).formatToParts(0).find((p) => p.type === 'timeZoneName')!.value
export const timeThere = (tz: string, now: number): string => new Date(now).toLocaleTimeString(locale(), { timeZone: tz, hour: 'numeric', minute: '2-digit' })
export const cityName = (tz: string): string => (tz === 'America/Sao_Paulo' ? 'São Paulo' : tz.split('/').at(-1)!.replace(/_/g, ' ')) // the list of zones has no accents
export const brushName = (p: Pace | null): string => (p ? paceName(p) : L('ui.flow.pace.rest'))
export function dayWords(w: Week, day: number): string {
  const all = strip(w, day).sort((a, b) => a.from - b.from)
  return all.length ? all.map((b) => `${paceName(b.pace)} ${rangeWords(b.from, b.to)}`).join(', ') : L('ui.flow.pace.rest')
}
export function weekWords(w: Week): string {
  const [all, fast] = [Math.round(weekMinutes(w) / 60), Math.round(weekMinutes(w, 'fast') / 60)]
  return !all ? L('ui.flow.pace.noHours') : !fast ? L('ui.flow.pace.weekHours', { n: all }) : fast === all ? L('ui.flow.pace.weekAllFast', { n: all }) : L('ui.flow.pace.weekFast', { n: all, fast })
}
export const minutesWords = (n: number): string => (n === 0 ? L('ui.flow.pace.atOnce') : n % 60 ? L('ui.flow.pace.afterMin', { n }) : L('ui.flow.pace.afterHours', { n: n / 60 }))

// ---------- a change ----------

export interface PaceChange { rhythm?: Rhythm; plan?: BoardPlan; hold?: BoardHold | null }
// `base`: the pace the board had before the change being made for a while: what it goes back to.
export function holdFor(v: FlowBoardView, pace: Rhythm, until: number | null, base: Rhythm): PaceChange {
  const { rhythm, plan } = v.board.pace
  const week = plan.mode === 'week'
  if (until === null && !week) return { rhythm: pace, hold: null }
  // A board saved as stopped stays stopped when this ends, hours or not: it has to have something to go back to.
  const back = base === 'stop' && (week || pace === 'stop') ? 'normal' : base
  return { ...(back !== rhythm ? { rhythm: back } : {}), hold: { pace, until } }
}
// What the hours alone would have it do now.
export const planned = (v: FlowBoardView, now: number): Doing | 'stop' => {
  const { rhythm, plan } = v.board.pace
  return plan.mode === 'week' ? scheduled(plan.week, now, plan.tz).now : rhythm
}
export const backToPlan = (v: FlowBoardView): PaceChange => ({ hold: null, ...(v.board.pace.plan.mode === 'week' && v.board.pace.rhythm === 'stop' ? { rhythm: 'normal' as const } : {}) })
export const offPlan = (v: FlowBoardView): boolean => !!v.now.hold || (v.board.pace.plan.mode === 'week' && v.board.pace.rhythm === 'stop')

export function setPace(v: FlowBoardView, c: PaceChange, o?: SaveOptions): Promise<FlowDone | undefined> {
  // A pace alone would end the change for a while in the core: it goes along, as it is.
  const sent = c.rhythm !== undefined && c.hold === undefined ? { ...c, hold: v.now.hold } : c
  return saveRule(v, (on) => call('flowSetPace', { ...on, ...sent }), (b) => ({ ...b, pace: { ...b.pace, ...sent } }), {
    ...o,
    view: (b) => {
      const p = { ...b.board.pace, ...sent }
      const { doing, closed, hold, next, nextAt } = boardNow({ paused: b.now.doing === 'paused', rhythm: p.rhythm, boardPlan: p.plan, boardHold: p.hold } as Parameters<typeof boardNow>[0], flowNow())
      return { ...b, now: { doing, closed, hold, braked: b.now.braked && doing === 'fast', ...(next ? { next, nextAt } : {}) } }
    }
  })
}
