// The week where there is no room to paint it: one day at a time, its hours written.
import { useState, type ReactNode } from 'react'
import { DAY, type Pace, type Week } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import { FlIcon } from '../symbols'
import { Btn, Seg } from '../ui'
import { copyDay, dayBands, setDay, tooMany } from './cells'
import { dayIn, dayName, dayWords, paceName, weekWords } from './words'
import { Mini } from './PaceWeek'

const DAYS = [0, 1, 2, 3, 4, 5, 6]
// For <input type="time"> only: it has no 24:00, midnight at the end of the day is 00:00.
const clock = (m: number): string => `${String(Math.floor((m % DAY) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const minutes = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))

export function PaceDay({ week, start, onChange }: { week: Week; start: number; onChange: (w: Week) => void }): ReactNode {
  const [day, setOn] = useState(start)
  const [bad, setBad] = useState<string>()
  const bands = dayBands(week, day)
  const put = (all: typeof bands): void => {
    const sorted = [...all].sort((a, b) => a.from - b.from)
    if (sorted.some((b) => b.to <= b.from)) return setBad(L('ui.flow.pace.endsBefore'))
    if (sorted.some((b, i) => i > 0 && b.from < sorted[i - 1]!.to)) return setBad(L('ui.flow.pace.overlaps'))
    const next = setDay(week, day, sorted)
    if (tooMany(next)) return setBad(L('ui.flow.pace.tooManyParts'))
    setBad(undefined)
    onChange(next)
  }
  const change = (i: number, c: Partial<(typeof bands)[number]>): void => put(bands.map((b, k) => (k === i ? { ...b, ...c } : b)))
  // The first free stretch after the last one, else before the first.
  const room = ((): { from: number; to: number } | undefined => {
    const end = bands.at(-1)?.to ?? 480
    if (!bands.length) return { from: 480, to: 1140 }
    if (end < DAY) return { from: end, to: Math.min(DAY, end + 180) }
    return bands[0]!.from > 0 ? { from: Math.max(0, bands[0]!.from - 180), to: bands[0]!.from } : undefined
  })()
  const others = day < 5 ? [0, 1, 2, 3, 4] : [5, 6]
  return (
    <div className="fl-pd">
      <Mini week={week} />
      <div className="fl-pd-d" role="group" aria-label={L('ui.flow.pace.whichDay')}>
        {DAYS.map((d) => <button key={d} type="button" aria-pressed={d === day} aria-label={`${dayName(d)}: ${dayWords(week, d)}`} onClick={() => (setOn(d), setBad(undefined))}>{dayName(d, 'short')}<i className={dayBands(week, d).length ? 'is-on' : undefined} /></button>)}
      </div>
      <h4>{dayName(day)}</h4>
      {!bands.length && <p className="fl-hint">{L('ui.flow.pace.dayOff')}</p>}
      {bands.map((b, i) => (
        <div key={`${day}-${i}`} className="fl-pd-b">
          <div className="fl-pd-h">
            <input key={`f${b.from}`} type="time" className="fl-text" defaultValue={clock(b.from)} aria-label={L('ui.flow.pace.starts')} onBlur={(e) => e.target.value && minutes(e.target.value) !== b.from && change(i, { from: minutes(e.target.value) })} />
            <span>{L('ui.flow.pace.to')}</span>
            <input key={`t${b.to}`} type="time" className="fl-text" defaultValue={clock(b.to)} aria-label={L('ui.flow.pace.ends')} onBlur={(e) => {
              const to = minutes(e.target.value) || DAY
              if (e.target.value && to !== b.to) change(i, { to })
            }} />
            <Btn kind="quiet" small icon={<FlIcon name="x" size={15} />} label={L('ui.flow.pace.removeHours')} run={() => put(bands.filter((_, k) => k !== i))} />
          </div>
          <Seg<Pace> label={L('ui.flow.pace.rhythm')} value={b.pace} options={[['normal', paceName('normal')], ['fast', paceName('fast')]]} onChange={(pace) => change(i, { pace })} />
        </div>
      ))}
      {bad && <p className="fl-err" role="alert">{bad}</p>}
      <div className="fl-row">
        {room && <Btn small icon={<FlIcon name="plus" size={16} />} run={() => put([...bands, { ...room, pace: bands.at(-1)?.pace === 'fast' ? 'normal' : 'fast' }])}>{L('ui.flow.pace.addHours')}</Btn>}
        <button type="button" className="fl-link" onClick={() => onChange(copyDay(week, day, others))}>{day < 5 ? L('ui.flow.pace.repeatWorkdays', { day: dayIn(day) }) : L('ui.flow.pace.repeatWeekend', { day: dayIn(day) })}</button>
      </div>
      <p className="fl-hint">{weekWords(week)}</p>
    </div>
  )
}
