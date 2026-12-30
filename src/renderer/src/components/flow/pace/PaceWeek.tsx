// The week, painted: seven lines of a day each. The pointer draws a stretch, over several days if it goes down, and the
// keyboard does the same from a cell to another.
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { DAY, strip, weekMinute, type Pace, type Week } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import { useNow } from '../../../store/flow'
import { announce } from '../ui'
import { CELLS, copyDay, HALF, paint, tooMany } from './cells'
import { brushName, dayIn, dayName, dayWords, rangeWords, timeWords, weekWords } from './words'

const DAYS = [0, 1, 2, 3, 4, 5, 6]
const HOURS = [0, 6, 12, 18, 24]
const pct = (m: number): string => `${(m / DAY) * 100}%`
type Spot = [day: number, cell: number]
interface Box { from: number; to: number; first: number; last: number } // minutes; days
const boxOf = (a: Spot, b: Spot): Box => ({ from: Math.min(a[1], b[1]) * HALF, to: (Math.max(a[1], b[1]) + 1) * HALF, first: Math.min(a[0], b[0]), last: Math.max(a[0], b[0]) })

export const Mini = ({ week }: { week: Week }): ReactNode => (
  <span className="fl-mini" aria-hidden="true">{DAYS.map((d) => <i key={d}>{strip(week, d).map((s, i) => <b key={i} className={`is-${s.pace}`} style={{ left: pct(s.from), width: pct(s.to - s.from) }} />)}</i>)}</span>
)
export function Brushes({ value, onPick }: { value: Pace | null; onPick: (p: Pace | null) => void }): ReactNode {
  return (
    <div className="fl-seg fl-brush" role="group" aria-label={L('ui.flow.pace.paintWith')}>
      {(['fast', 'normal', null] as const).map((p) => <button key={p ?? 'off'} type="button" aria-pressed={p === value} onClick={() => onPick(p)}><i className={`is-${p ?? 'off'}`} />{brushName(p)}</button>)}
    </div>
  )
}

export function PaceWeek({ week, tz, onChange }: { week: Week; tz: string; onChange: (w: Week) => void }): ReactNode {
  const now = useNow()
  const [brush, setBrush] = useState<Pace | null>('fast')
  const [sel, setSel] = useState<{ a: Spot; b: Spot } | null>(null)
  const [at, setAt] = useState<Spot>([0, 16])
  const [keys, setKeys] = useState(false)
  const [last, setLast] = useState<{ box: Box; was: Week } | null>(null) // what was just painted: to repeat or undo
  const [full, setFull] = useState(false)
  const grid = useRef<HTMLDivElement>(null)
  const held = useRef<number | null>(null)
  const minute = weekMinute(now, tz)
  const today = Math.floor(minute / DAY)
  const box = sel && boxOf(sel.a, sel.b)
  const daysWords = (b: Box): string => (b.first === b.last ? dayName(b.first) : L('ui.flow.pace.days', { from: dayName(b.first), to: dayIn(b.last) }))
  const said = (b: Box): string => `${daysWords(b)}, ${rangeWords(b.from, b.to)}`

  const put = (b: Box): void => {
    let next = week
    for (let d = b.first; d <= b.last; d++) next = paint(next, d, b.from, b.to, brush)
    setSel(null)
    if (tooMany(next)) return setFull(true)
    setFull(false)
    setLast({ box: b, was: week })
    onChange(next)
    announce(`${said(b)}: ${brushName(brush)}`)
  }
  const spot = (e: PointerEvent): Spot => {
    const rows = [...grid.current!.querySelectorAll('[data-day]')].map((r) => r.getBoundingClientRect())
    const d = rows.findIndex((r) => e.clientY < r.bottom + 3)
    const r = rows[0]!
    return [d < 0 ? 6 : d, Math.max(0, Math.min(CELLS - 1, Math.floor(((e.clientX - r.left) / r.width) * CELLS)))]
  }
  const down = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button || !(e.target as Element).closest('[data-day]')) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.focus({ preventScroll: true })
    held.current = e.pointerId
    const s = spot(e)
    setKeys(false)
    setAt(s)
    setSel({ a: s, b: s })
  }
  const press = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key]
    if (by) {
      e.preventDefault()
      setKeys(true)
      const to: Spot = [Math.max(0, Math.min(6, at[0] + by[0]!)), Math.max(0, Math.min(CELLS - 1, at[1] + by[1]!))]
      const next = e.shiftKey ? { a: sel?.a ?? at, b: to } : null
      setSel(next)
      setAt(to)
      announce(next ? said(boxOf(next.a, next.b)) : `${dayName(to[0])}, ${timeWords(to[1] * HALF)}`)
    } else if (e.key === ' ' || e.key === 'Enter') (e.preventDefault(), put(box ?? boxOf(at, at)))
    else if (e.key === 'Escape' && sel) (e.preventDefault(), e.stopPropagation(), setSel(null))
  }
  // One day just painted may be meant for others too: the working days, or all of them.
  const one = last && last.box.first === last.box.last ? last.box.first : undefined
  const repeat = (to: number[]): void => (onChange(copyDay(week, one!, to)), setLast({ box: { ...last!.box, first: to[0]!, last: to.at(-1)! }, was: week }))
  return (
    <div className="fl-wk">
      <div className="fl-wk-t"><Brushes value={brush} onPick={setBrush} /><p className="fl-hint">{L('ui.flow.pace.dragToPaint')}</p></div>
      <div className="fl-wk-g" ref={grid} role="application" tabIndex={0} aria-label={L('ui.flow.pace.weekKeys')} data-own-esc={sel ? '' : undefined} onPointerDown={down} onPointerMove={(e) => held.current === e.pointerId && setSel((s) => s && { ...s, b: spot(e) })} onPointerUp={() => held.current !== null && ((held.current = null), box && put(box))} onPointerCancel={() => ((held.current = null), setSel(null))} onKeyDown={press} onFocus={(e) => setKeys(e.currentTarget.matches(':focus-visible'))} onBlur={() => (setKeys(false), held.current === null && setSel(null))}>
        <div className="fl-wk-x" aria-hidden="true">{HOURS.map((h) => <span key={h} style={{ left: pct(h * 60) }}>{h}h</span>)}</div>
        {DAYS.map((d) => (
          <div key={d} className={`fl-wk-d ${d === today ? 'is-today' : ''}`}>
            <span aria-hidden="true">{dayName(d, 'short')}</span>
            <div data-day={d}>
              <span className="sr-only">{`${dayName(d)}: ${dayWords(week, d)}`}</span>
              {strip(week, d).map((s, i) => <b key={i} className={`is-${s.pace}`} style={{ left: pct(s.from), width: pct(s.to - s.from) }} />)}
              {[6, 12, 18].map((h) => <u key={h} style={{ left: pct(h * 60) }} />)}
              {box && d >= box.first && d <= box.last && <em className={`is-${brush ?? 'off'}`} style={{ left: pct(box.from), width: pct(box.to - box.from) }} />}
              {keys && at[0] === d && <em className="is-at" style={{ left: pct(at[1] * HALF), width: pct(HALF) }} />}
              {d === today && <s style={{ left: pct(minute % DAY) }} />}
            </div>
          </div>
        ))}
      </div>
      <p className="fl-wk-say" aria-live="off">
        {box ? <b>{`${said(box)}: ${brushName(brush)}`}</b> : full ? <span className="fl-err">{L('ui.flow.pace.tooManyParts')}</span> : <span>{weekWords(week)}</span>}
        {last && !box && (
          <span className="fl-wk-a">
            {one !== undefined && <button type="button" className="fl-link" onClick={() => repeat(one < 5 ? [0, 1, 2, 3, 4] : [5, 6])}>{one < 5 ? L('ui.flow.pace.repeatWorkdays', { day: dayIn(one) }) : L('ui.flow.pace.repeatWeekend', { day: dayIn(one) })}</button>}
            <button type="button" className="fl-link" onClick={() => (onChange(last.was), setLast(null))}>{L('ui.flow.common.undo')}</button>
          </span>
        )}
      </p>
    </div>
  )
}
