// What the "Quanto falta" card says and draws: the sentence, the honest note under it, and the points of the
// chart. Two readings of the same drawing: the work left to accept going down to zero, and a number climbing
// (or falling) to its target. It never promises more than the points allow: too few points, no pace, a pace
// that goes the wrong way and a date too far to mean anything each have their own words.
import { L } from '../../../../shared/lang'
import { burnSeries, forecast, progressOf, type Epic, type Goal, type Reading } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import { dayLabel, fmt, withUnit } from './epics'

export interface ChartPoint {
  at: number
  value: number
  what: string // the hover's line
  more?: string
}
export interface ChartModel {
  kind: 'left' | 'climb'
  name: string
  points: ChartPoint[]
  target?: number // the goal line (a number goal)
  projection?: { at: number; what: string; more: string; far?: boolean } // where this pace lands (value: the target, or 0); far: past the chart's span, drawn to its edge
  marks: { n: number; at: number; title: string }[] // the day each epic was done
  nowLabel: string
  summary: string // for a screen reader
}
export interface Outlook {
  headline: string
  sub: string
  chart: ChartModel | null
}

const DAY = 86_400_000
const FAR = 365 * DAY // past this, a date means nothing
const SPAN = 120 * DAY // the chart shows at most this far past today; a later arrival is drawn at its edge
// A far arrival is said in the sub-line; the chart keeps its edge and its date only in words.
const farWords = (): string => L('ui.epics.outlook.stillFarMoreThan4MonthsAt')
const dayOf = (at: number): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
const none = (sub: string): Outlook => ({ headline: L('ui.epics.outlook.itsTooEarlyToTell'), sub, chart: null })

// What is left to accept in a group of tasks, day by day, and the day this pace reaches zero.
export function burnOutlook(tasks: Task[], now: number, who: string): Outlook {
  const series = burnSeries(tasks, now)
  if (!series.length) return none(L('ui.epics.outlook.onceThereAreTasksTheChart'))
  if (series.length < 2) return none(L('ui.epics.outlook.withTwoDaysOfWorkThePace'))
  const p = progressOf(tasks)
  const last = series[series.length - 1]!
  const days = series.length
  const points: ChartPoint[] = series.map((s) => ({ at: s.at, value: s.left, what: L('ui.epics.outlook.leftTasksLeft', { left: s.left }), more: dayLabel(s.at) }))
  const base: Omit<ChartModel, 'projection' | 'summary'> = { kind: 'left', name: L('ui.epics.outlook.tasksLeft'), points, marks: [], nowLabel: L('ui.epics.outlook.leftLeft', { left: last.left }) }
  const summaryBase = L('ui.epics.outlook.tasksLeftByDayFromLeftOn', { left: series[0]!.left, dayLabel: dayLabel(series[0]!.at), left2: last.left })
  if (last.left === 0) return { headline: L('ui.epics.outlook.allAcceptedTheWorkIsDone'), sub: L('ui.epics.outlook.acceptedTasksAcceptedInDays', { accepted: p.accepted, days }), chart: { ...base, summary: summaryBase } }
  // The pace is what gets accepted per day, not the first day against today: an epic is rarely written in one
  // day, and the tasks added on the way would hide a pace that is there.
  const elapsed = last.at - series[0]!.at
  const at = p.accepted > 0 && elapsed > 0 ? last.at + (last.left * elapsed) / p.accepted : undefined
  const weak = days < 4 || p.accepted < 3
  const pace = weak ? L('ui.epics.outlook.weakEstimateForNowAccepted', { accepted: p.accepted, days }) : L('ui.epics.outlook.acceptedAcceptedInDaysDays', { accepted: p.accepted, days })
  if (at === undefined)
    return {
      headline: L('ui.epics.outlook.itsTooEarlyToSayWhenItEnds'),
      sub: L('ui.epics.outlook.noTaskHasBeenAcceptedYet'),
      chart: { ...base, summary: summaryBase }
    }
  if (at - last.at > FAR) return { headline: L('ui.epics.outlook.atThisPaceItTakesOverAYear'), sub: pace, chart: { ...base, summary: summaryBase } }
  const end = Math.max(last.at, dayOf(Math.ceil(at)))
  const far = end - last.at > SPAN
  return {
    headline: weak ? L('ui.epics.outlook.ifThisPaceHoldsWhoGetsThere', { who, dayLabel: dayLabel(end) }) : L('ui.epics.outlook.atThisPaceWhoArrivesAround', { who, dayLabel: dayLabel(end) }),
    sub: far ? `${farWords()}. ${pace}` : pace,
    chart: { ...base, projection: { at: far ? last.at + SPAN : end, far, what: L('ui.epics.outlook.arrivalAtThisPace'), more: L('ui.epics.outlook.changesWithEveryAccepted') }, summary: L('ui.epics.outlook.summarybaseAtThisPaceItReaches', { summaryBase, dayLabel: dayLabel(end) }) }
  }
}

// A number goal: where the number has been, where it has to get, and when this pace gets there.
export function climbOutlook(goal: Goal, epics: Epic[], readings: Reading[]): Outlook {
  const target = goal.measure.target
  const name = goal.measure.label || L('ui.epics.outlook.number')
  if (target === undefined) return none(L('ui.epics.outlook.setTheTargetToShowTheWay'))
  if (readings.length < 2) return none(readings.length ? L('ui.epics.outlook.oneMoreReadingShowsThePace') : L('ui.epics.outlook.withTwoReadingsOfTheNumber'))
  const unit = goal.measure.unit
  const last = readings[readings.length - 1]!
  const first = readings[0]!
  const points: ChartPoint[] = readings.map((r) => ({ at: r.at, value: r.value, what: `${name}: ${withUnit(r.value, unit)}`, more: dayLabel(r.at) }))
  const marks = epics
    .map((e, i) => ({ e, n: i + 1 }))
    .filter(({ e }) => e.state === 'done' && e.doneAt !== undefined)
    .map(({ e, n }) => ({ n, at: e.doneAt!, title: e.title }))
  const from = goal.measure.start ?? first.value
  const reached = target >= from ? last.value >= target : last.value <= target
  const base: Omit<ChartModel, 'projection' | 'summary'> = { kind: 'climb', name, points, target, marks, nowLabel: L('ui.epics.outlook.fmtToday', { fmt: fmt(last.value) }) }
  const summaryBase = L('ui.epics.outlook.nameFromFmtOnDaylabelToFmt2', { name, fmt: fmt(first.value), dayLabel: dayLabel(first.at), fmt2: fmt(last.value), fmt3: fmt(target) })
  const weak = readings.length < 4 ? L('ui.epics.outlook.weakEstimateForNowOnlyReadingscount', { readingsCount: readings.length }) : undefined
  const note = weak ?? (marks.length ? L('ui.epics.outlook.numbersMarkTheDayEachEpic') : L('ui.epics.outlook.eachPointIsAReading'))
  if (reached) return { headline: L('ui.epics.outlook.nameReachedWithunit', { name, withUnit: withUnit(target, unit) }), sub: note, chart: { ...base, summary: summaryBase } }
  const at = forecast(points.map((x) => ({ at: x.at, value: x.value })), target)
  if (at === undefined) {
    const still = last.value === first.value
    return {
      headline: still ? L('ui.epics.outlook.nameIsStandingStill', { name }) : L('ui.epics.outlook.nameIsMovingAwayFromTheTarget', { name }),
      sub: L('ui.epics.outlook.atThisPaceTheTargetIsntReached'),
      chart: { ...base, summary: summaryBase }
    }
  }
  if (at - last.at > FAR) return { headline: L('ui.epics.outlook.atThisPaceTheTargetIsStill'), sub: note, chart: { ...base, summary: summaryBase } }
  const end = Math.max(last.at, dayOf(Math.ceil(at)))
  const far = end - last.at > SPAN
  const soft = readings.length < 4 // a few readings: the arrival is a guess, and the words say so
  return {
    headline: soft ? L('ui.epics.outlook.ifThisPaceHoldsNameGetsTo', { name, withUnit: withUnit(target, unit), dayLabel: dayLabel(end) }) : L('ui.epics.outlook.atThisPaceNameGetsToWithunit', { name, withUnit: withUnit(target, unit), dayLabel: dayLabel(end) }),
    sub: far ? `${farWords()}. ${note}` : note,
    chart: { ...base, projection: { at: far ? last.at + SPAN : end, far, what: L('ui.epics.outlook.arrivalAtThisPace'), more: L('ui.epics.outlook.changesWithEveryReading') }, summary: L('ui.epics.outlook.summarybaseAtThisPaceItArrives', { summaryBase, dayLabel: dayLabel(end) }) }
  }
}
