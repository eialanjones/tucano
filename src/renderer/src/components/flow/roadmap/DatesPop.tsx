// The two dates of a project, picked together: when it begins and how long it takes. The end follows the length until
// someone picks it.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { addDays } from '../../../../../shared/flow/progress'
import { flowNow } from '../../../store/flow'
import { Icon } from '../../ui'
import { DateMenu } from '../DateMenu'
import { Btn, Pop } from '../ui'
import { dayOf } from '../when'
import type { Span } from './projectActions'
import { lengthOf } from './scale'
import { dayText } from './state'

// The day before the same day some months later: from 30 Dec, one month ends on 29 Jan.
const months = (start: string, n: number): string => {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number]
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate()
  return addDays(new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10), -1)
}
export const LENGTHS: [key: string, end: (start: string) => string][] = [
  ['ui.flow.project.week1', (s) => addDays(s, 6)],
  ['ui.flow.project.week2', (s) => addDays(s, 13)],
  ['ui.flow.project.month1', (s) => months(s, 1)],
  ['ui.flow.project.month3', (s) => months(s, 3)]
]
export function Lengths({ start, end, onPick }: { start: string; end: string | undefined; onPick: (end: string) => void }): ReactNode {
  return (
    <div className="fl-pj-lengths" role="group" aria-label={L('ui.flow.project.length')}>
      {LENGTHS.map(([key, to]) => <button key={key} type="button" aria-pressed={to(start) === end} onClick={() => onPick(to(start))}>{L(key)}</button>)}
    </div>
  )
}

export function DatesPop({ from, title, start, end, onPick, onClose }: { from: Element; title: string; start?: string; end?: string; onPick: (s: Span) => void; onClose: () => void }): ReactNode {
  const now = flowNow()
  const [s, setS] = useState<Span>(() => {
    const a = start ?? (end && end < dayOf(now) ? end : dayOf(now))
    return { start: a, end: end && end >= a ? end : LENGTHS[1]![1](a) }
  })
  const [menu, setMenu] = useState<{ what: 'start' | 'end'; from: Element } | null>(null)
  // Another beginning keeps the length.
  const begin = (day: string): void => setS({ start: day, end: LENGTHS.find(([, to]) => to(s.start) === s.end)?.[1](day) ?? addDays(day, lengthOf(s) - 1) })
  const one = (what: 'start' | 'end', label: string): ReactNode => (
    <button type="button" className="fl-pj-date" aria-haspopup="dialog" onClick={(e) => setMenu({ what, from: e.currentTarget })}><small>{label}</small><span><Icon name="calendar" size={14} />{dayText(s[what], now)}</span></button>
  )
  return (
    <Pop from={from} label={title} onClose={onClose}>
      <div className="fl-pj-dates">
        <p className="fl-menu-h">{title}</p>
        <div className="fl-pj-two">{one('start', L('ui.flow.project.start'))}{one('end', L('ui.flow.project.end'))}</div>
        <Lengths start={s.start} end={s.end} onPick={(x) => setS({ ...s, end: x })} />
        <Btn kind="main" first run={() => (onClose(), onPick(s))}>{L('ui.flow.project.useDates', { n: lengthOf(s) })}</Btn>
      </div>
      {menu && <DateMenu from={menu.from} title={menu.what === 'start' ? L('ui.flow.project.start') : L('ui.flow.project.end')} value={s[menu.what]} {...(menu.what === 'end' ? { min: s.start } : {})} onPick={(d) => d && (menu.what === 'start' ? begin(d) : setS({ ...s, end: d }))} onClose={() => setMenu(null)} />}
    </Pop>
  )
}
