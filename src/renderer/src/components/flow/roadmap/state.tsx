// How a project stands, in words: the one place that says it, for the timeline, the list, what comes next and its page.
// The state is never told by its color alone: each has its mark, and the reason is written.
import type { ReactNode } from 'react'
import { L, locale } from '../../../../../shared/lang'
import { doneShare, projectState, timeShare, type ProjectStateKey } from '../../../../../shared/flow/progress'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { dateWords, dayOf, startOf } from '../when'

export type Tone = 'ok' | 'warn' | 'bad' | 'none'
const TONE: Record<ProjectStateKey, Tone> = { done: 'ok', no_dates: 'none', late: 'bad', attention: 'warn', future: 'none', empty: 'none', on_track: 'ok' }
const LABEL: Record<ProjectStateKey, string> = {
  done: 'ui.flow.board.state.done',
  no_dates: 'ui.flow.board.state.noDates',
  late: 'ui.flow.board.state.late',
  attention: 'ui.flow.board.state.attention',
  future: 'ui.flow.board.state.future',
  empty: 'ui.flow.board.state.empty',
  on_track: 'ui.flow.board.state.onTrack'
}
export const STATES: ProjectStateKey[] = ['late', 'attention', 'on_track', 'empty', 'future', 'no_dates', 'done'] // who needs someone first

export interface Standing {
  key: ProjectStateKey
  tone: Tone
  label: string // "Pede atenção"
  short: string // the first reason, for one line under the name
  story: string[] // every reason, as sentences
  told: boolean // the first of them is what the pill says
  done: number // whole percents
  time: number
  days: number // late: since its end
}

export const colorOf = (v: FlowBoardView, p: Pick<FlowProjectRow, 'categoryId'>): string => v.board.categories.find((c) => c.id === p.categoryId)?.color ?? 'var(--text-3)'
// The year only from half a year away on: "5 jan" said at the end of December leaves no doubt.
export const dayText = (day: string, now: number): string => dateWords(startOf(day), now)
export const monthText = (at: number): string => new Date(at).toLocaleDateString(locale(), { month: 'short' }).replace('.', '')
export function spanText(p: Pick<FlowProjectRow, 'start' | 'end'>, now: number): string {
  const [start, end] = [p.start && dayText(p.start, now), p.end && dayText(p.end, now)]
  return start && end ? L('ui.flow.board.fromTo', { start, end }) : start ? L('ui.flow.road.since', { day: start }) : end ? L('ui.flow.road.until', { day: end }) : L('ui.flow.board.state.noDates')
}

export function standing(p: FlowProjectRow, all: FlowProjectRow[], now: number): Standing {
  const today = dayOf(now)
  const s = projectState(p, p.sum, all, today)
  const { sum } = p
  const done = Math.round(doneShare(sum) * 100)
  const time = Math.round(timeShare(p, today) * 100)
  const before = s.before && all.find((x) => x.id === s.before)?.name
  const label = L(LABEL[s.state], { days: s.days ?? 0 })
  const short: Record<ProjectStateKey, () => string> = {
    late: () => L('ui.flow.road.lateBy', { n: s.days ?? 0 }),
    attention: () => (before ? L('ui.flow.road.beforeEnds', { name: before }) : s.cards ? L('ui.flow.road.lateCards', { n: s.cards }) : L('ui.flow.road.behind', { done, time })),
    done: () => (p.doneAt ? L('ui.flow.road.doneOn', { day: dayText(dayOf(p.doneAt), now) }) : label),
    no_dates: () => (p.start || p.end ? spanText(p, now) : label),
    future: () => label,
    empty: () => label,
    on_track: () => label
  }
  const left = p.end ? Math.max(0, Math.round((startOf(p.end) - startOf(today)) / 86_400_000)) : 0
  const story: (string | false | undefined | 0)[] = [
    s.state === 'done' && `${short.done()}.`,
    s.state === 'done' && sum.open > 0 && L('ui.flow.project.leftOpen', { n: sum.open }),
    s.state === 'no_dates' && L('ui.flow.project.storyNoDates'),
    s.state === 'late' && L('ui.flow.project.storyLate', { n: s.days ?? 0 }),
    before && L('ui.flow.project.storyBefore', { name: before }),
    s.state !== 'done' && sum.late > 0 && L('ui.flow.project.storyCards', { n: sum.late }),
    s.behind && L('ui.flow.project.storyBehind'),
    (s.state === 'future' || s.state === 'on_track') && `${label}.`,
    s.state === 'on_track' && L('ui.flow.project.storyOn', { n: left }),
    s.state !== 'done' && !sum.cards && L('ui.flow.project.storyEmpty'),
    s.state !== 'done' && sum.mine > 0 && L('ui.flow.project.storyMine', { n: sum.mine }),
    s.state !== 'done' && sum.waiting > 0 && L('ui.flow.project.storyWaiting', { n: sum.waiting })
  ]
  return { key: s.state, tone: TONE[s.state], label, short: short[s.state](), story: story.filter((x): x is string => !!x), told: ['done', 'late', 'future', 'on_track'].includes(s.state), done, time, days: s.days ?? 0 }
}
export const needsSomeone = (s: Standing): boolean => s.key === 'late' || s.key === 'attention'
// The one late the longest first, then what ends sooner.
export const byNeed = (a: { p: FlowProjectRow; s: Standing }, b: { p: FlowProjectRow; s: Standing }): number =>
  STATES.indexOf(a.s.key) - STATES.indexOf(b.s.key) || b.s.days - a.s.days || (a.p.end ?? '9').localeCompare(b.p.end ?? '9') || a.p.position - b.p.position

const MARKS: Record<ProjectStateKey, ReactNode> = {
  late: <><circle cx="9" cy="9" r="8" className="is-full" /><path d="M9 4.8v4.8M9 12.9v.1" className="is-cut" /></>,
  attention: <path d="M9 2.4 1.7 15.2h14.6zM9 7.2v3.6M9 13v.1" />,
  on_track: <><circle cx="9" cy="9" r="7" /><path d="m5.9 9.3 2.1 2 4-4.3" /></>,
  future: <><circle cx="9" cy="9" r="7" /><path d="M9 5.4V9l2.4 1.6" /></>,
  empty: <circle cx="9" cy="9" r="7" strokeDasharray="2.4 2.6" />,
  no_dates: <path d="M3 4.5h12v11H3zM3 8h12M6.2 2.6v3M11.8 2.6v3" />,
  done: <><circle cx="9" cy="9" r="8" className="is-full" /><path d="m5.5 9.3 2.5 2.4 4.6-5" className="is-cut" /></>
}
export const StateMark = ({ s, size = 18 }: { s: Pick<Standing, 'key' | 'tone'>; size?: number }): ReactNode => (
  <svg className={`fl-rm-mark is-${s.tone}`} width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">{MARKS[s.key]}</svg>
)
// Late and finished say since when at once; what needs attention has its reason beside it.
export const StatePill = ({ s }: { s: Standing }): ReactNode => <span className={`fl-state fl-rm-pill is-${s.tone}`} key={s.key}><StateMark s={s} size={14} />{s.key === 'late' || s.key === 'done' ? s.short : s.label}</span>
