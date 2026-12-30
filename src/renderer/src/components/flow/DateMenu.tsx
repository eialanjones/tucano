// Picking a day: the few that are picked most, then a month. A day is yyyy-mm-dd here, never a moment.
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { Icon } from '../ui'
import { Pop } from './Pop'
import { Btn } from './ui'
import { dateWords, dayOf, plusDays, startOf } from './when'

const monthOf = (day: string): string => day.slice(0, 7)
const shiftMonth = (month: string, n: number): string => {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return monthOf(dayOf(new Date(y, m - 1 + n, 1).getTime()))
}
const weekday = (day: string): number => new Date(startOf(day)).getDay()

export function DateMenu({ from, title, value, min, clear, onPick, onClose }: { from: Element; title: string; value?: string; min?: string; clear?: string; onPick: (day: string | null) => void; onClose: () => void }): ReactNode {
  const now = Date.now()
  const today = dayOf(now)
  const [at, setAt] = useState(value ?? (min && min > today ? min : today)) // the day the keys are on
  const [moved, setMoved] = useState(false)
  const month = monthOf(at)
  const first = `${month}-01`
  const start = plusDays(first, -weekday(first)) // weeks begin on Sunday, as calendars here do
  const days = Array.from({ length: 42 }, (_, i) => plusDays(start, i)).filter((d, i) => i < 35 || monthOf(plusDays(start, 35)) === month || monthOf(d) === month)
  const pick = (day: string | null): void => (onClose(), onPick(day))
  const monday = plusDays(today, ((8 - weekday(today)) % 7) || 7)
  const quick = ([[L('ui.flow.when.today'), today], [L('ui.flow.when.tomorrow'), plusDays(today, 1)], [L('ui.flow.when.nextMonday'), monday], [L('ui.flow.when.inAWeek'), plusDays(today, 7)]] as const).filter(([, d], i, all) => (!min || d >= min) && all.findIndex((x) => x[1] === d) === i)
  const name = (day: string): string => new Date(startOf(day)).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const keys = (e: KeyboardEvent): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]
    const to = step ? plusDays(at, step) : e.key === 'PageUp' || e.key === 'PageDown' ? `${shiftMonth(month, e.key === 'PageUp' ? -1 : 1)}-01` : undefined
    if (!to) return
    e.preventDefault()
    setMoved(true)
    setAt(to)
  }
  return (
    <Pop from={from} label={title} onClose={onClose}>
      <div className="fl-date">
        <p className="fl-menu-h">{title}</p>
        <div className="fl-date-q">
          {quick.map(([label, day]) => <button key={label} type="button" aria-pressed={day === value} onClick={() => pick(day)}><b>{label}</b><small>{dateWords(startOf(day), now)}</small></button>)}
        </div>
        <header>
          <Btn kind="quiet" icon={<Icon name="chevronBack" />} label={L('ui.flow.when.monthBefore')} run={() => setAt(`${shiftMonth(month, -1)}-01`)} />
          <b aria-live="polite">{new Date(startOf(first)).toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}</b>
          <Btn kind="quiet" icon={<Icon name="chevron" />} label={L('ui.flow.when.monthAfter')} run={() => setAt(`${shiftMonth(month, 1)}-01`)} />
        </header>
        <div className="fl-date-g" role="group" aria-label={title} onKeyDown={keys}>
          {days.slice(0, 7).map((d) => <span key={d} aria-hidden="true">{new Date(startOf(d)).toLocaleDateString(locale(), { weekday: 'narrow' })}</span>)}
          {days.map((d) => (
            <button key={d} type="button" ref={(el) => void (d === at && moved && el?.focus())} data-first={d === at || undefined} tabIndex={d === at ? 0 : -1} disabled={!!min && d < min} aria-label={name(d)} aria-pressed={d === value} aria-current={d === today ? 'date' : undefined} className={monthOf(d) === month ? undefined : 'is-other'} onClick={() => pick(d)}>
              {Number(d.slice(8))}
            </button>
          ))}
        </div>
        {clear && value && <Btn kind="quiet" run={() => pick(null)}>{clear}</Btn>}
      </div>
    </Pop>
  )
}
