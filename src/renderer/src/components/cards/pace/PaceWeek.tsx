// When the team takes tasks: a ready-made choice, and the week under it, one strip a day.
import { useState, type ReactNode } from 'react'
import { DAY, PRESETS, sameWeek, strip, weekMinute, type Band, type BoardPlan, type Pace } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import { CqIcon } from '../ui'
import { Check, PaceSwitch, Pick } from './fields'
import { clock, dayName, dayTitle, nameOf, timeWords } from './words'

const WEEK = [0, 1, 2, 3, 4, 5, 6]
const zones = (tz: string): [string, string][] => {
  const known: [string, string][] = [['America/Sao_Paulo', L('ui.cards.pace.zoneSaoPaulo')], ['America/Manaus', L('ui.cards.pace.zoneManaus')], ['Europe/Lisbon', L('ui.cards.pace.zoneLisbon')], ['America/New_York', L('ui.cards.pace.zoneNewYork')]]
  return known.some(([z]) => z === tz) ? known : [...known, [tz, tz.replace(/_/g, ' ')]]
}
const minutes = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))
const bandWords = (b: Band): string => (b.from === b.to ? L('ui.cards.pace.allDay') : L('ui.cards.pace.fromTo', { from: timeWords(b.from), to: timeWords(b.to) }))
const dayWords = (bands: Band[]): string => (!bands.length ? L('ui.cards.pace.dayOff') : bands.length === 1 ? bandWords(bands[0]!) : L('ui.cards.pace.periods', { n: bands.length }))

function DayEditor({ day, bands, wrong, onChange, onCopy }: { day: number; bands: Band[]; wrong: boolean; onChange: (b: Band[]) => void; onCopy: (to: number[]) => void }): ReactNode {
  const put = (i: number, patch: Partial<Band>): void => onChange(bands.map((b, x) => (x === i ? { ...b, ...patch } : b)))
  const add = (): void => {
    const last = bands.at(-1)
    const from = last ? (last.to > last.from ? last.to : 0) : 480
    onChange([...bands, { from, to: last ? Math.min(from + 180, DAY) % DAY : 1140, pace: last?.pace === 'fast' ? 'normal' : 'fast' }])
  }
  return (
    <div className="cq-wk-e">
      {bands.map((b, i) => (
        <div key={i} className="cq-wk-p">
          <input type="time" required aria-label={L('ui.cards.pace.starts')} value={clock(b.from)} onChange={(e) => e.target.value && put(i, { from: minutes(e.target.value) })} />
          <span>{L('ui.cards.pace.to')}</span>
          <input type="time" required aria-label={L('ui.cards.pace.ends')} value={clock(b.to)} onChange={(e) => e.target.value && put(i, { to: minutes(e.target.value) })} />
          {b.to < b.from && b.to > 0 && <small>{L('ui.cards.pace.nextDay')}</small>}
          <span className="cq-gap" />
          <PaceSwitch value={b.pace} onPick={(pace) => put(i, { pace })} />
          <button type="button" className="cq-icon" aria-label={L('ui.cards.pace.removePeriod')} onClick={() => onChange(bands.filter((_, x) => x !== i))}><CqIcon name="x" size={14} /></button>
        </div>
      ))}
      {wrong && <p className="cq-err" role="alert">{L('ui.cards.pace.periodOverlaps')}</p>}
      <div className="cq-wk-a">
        <button type="button" className="cq-btn is-sm" onClick={add}><CqIcon name="plus" size={14} />{bands.length ? L('ui.cards.pace.anotherPeriod') : L('ui.cards.pace.addHours')}</button>
        <span className="cq-gap" />
        <button type="button" className="cq-link" onClick={() => onCopy(day < 5 ? [0, 1, 2, 3, 4] : [5, 6])}>{day < 5 ? L('ui.cards.pace.repeatWeekdays') : L('ui.cards.pace.repeatWeekend')}</button>
      </div>
    </div>
  )
}

const Mini = ({ week, of }: { week: Band[][]; of: number[] }): ReactNode => (
  <span className="cq-mini" aria-hidden="true">
    {of.map((d) => <i key={d}>{strip(week, d).map((s, i) => <b key={i} className={`is-${s.pace}`} style={{ left: `${(s.from / DAY) * 100}%`, width: `${((s.to - s.from) / DAY) * 100}%` }} />)}</i>)}
  </span>
)

export function PaceWeek({ plan, base, stopped, wrong, at, change, setBase }: { plan: BoardPlan; base: Pace; stopped: boolean; wrong: Set<number>; at: number; change: (p: Partial<BoardPlan>) => void; setBase: (p: Pace) => void }): ReactNode {
  const [open, setOpen] = useState<number | null>(null)
  const [own, setOwn] = useState(false) // "do meu jeito" picked, even while the week still equals a ready-made one
  const kind = plan.mode === 'always' ? 'always' : own ? 'own' : sameWeek(plan.week, PRESETS.office) ? 'office' : sameWeek(plan.week, PRESETS.nights) ? 'nights' : 'own'
  const all: Band[][] = WEEK.map(() => [{ from: 0, to: 0, pace: base }])
  const today = weekMinute(at, plan.tz)
  const setDay = (day: number, bands: Band[]): void => (setOwn(true), change({ mode: 'week', week: plan.week.map((b, d) => (d === day ? bands : b)) }))
  const choices: [string, string, string, Band[][], () => void][] = [
    ['always', L('ui.cards.pace.presetAlways'), L('ui.cards.pace.presetAlwaysNote'), all, () => (setOwn(false), change({ mode: 'always' }))],
    ['office', L('ui.cards.pace.presetOffice'), L('ui.cards.pace.presetOfficeNote'), PRESETS.office, () => (setOwn(false), change({ mode: 'week', week: PRESETS.office }))],
    ['nights', L('ui.cards.pace.presetNights'), L('ui.cards.pace.presetNightsNote'), PRESETS.nights, () => (setOwn(false), change({ mode: 'week', week: PRESETS.nights }))],
    ['own', L('ui.cards.pace.presetOwn'), L('ui.cards.pace.presetOwnNote'), plan.week, () => (setOwn(true), change({ mode: 'week' }), setOpen(open ?? 0))]
  ]
  return (
    <>
      <h3>{L('ui.cards.pace.whenTasks')}</h3>
      <div className="cq-pre" role="radiogroup" aria-label={L('ui.cards.pace.whenTasks')}>
        {choices.map(([id, name, note, week, run]) => (
          <button key={id} type="button" role="radio" aria-checked={kind === id} className="cq-pre-c" onClick={run}>
            <Mini week={week} of={WEEK} />
            <b>{name}</b>
            <small>{note}</small>
          </button>
        ))}
      </div>
      {plan.mode === 'always' ? (
        <div className="cq-row">
          <div><b>{L('ui.cards.pace.whichPace')}</b><small>{stopped ? L('ui.cards.pace.stoppedPickOutside') : L('ui.cards.pace.changeAnytime')}</small></div>
          {!stopped && <PaceSwitch value={base} onPick={setBase} />}
        </div>
      ) : (
        <>
          <div className="cq-wk">
            <div className="cq-wk-x" aria-hidden="true"><i /><span>{[0, 6, 12, 18, 24].map((h) => <em key={h} style={{ left: `${(h / 24) * 100}%` }}>{L('ui.cards.pace.hourMark', { h })}</em>)}</span></div>
            {WEEK.map((d) => {
              const isToday = Math.floor(today / DAY) === d
              return (
                <section key={d} className={`cq-wk-d ${wrong.has(d) ? 'is-wrong' : ''} ${isToday ? 'is-today' : ''}`}>
                  <button type="button" aria-expanded={open === d} onClick={() => setOpen(open === d ? null : d)}>
                    <b title={dayName(d)}>{dayTitle(d)}</b>
                    <span className="cq-wk-s">
                      {strip(plan.week, d).map((s, i) => <i key={i} className={`is-${s.pace}`} style={{ left: `${(s.from / DAY) * 100}%`, width: `${((s.to - s.from) / DAY) * 100}%` }} />)}
                      {isToday && <u style={{ left: `${((today % DAY) / DAY) * 100}%` }} title={L('ui.cards.pace.now')} />}
                    </span>
                    <small>{dayWords(plan.week[d]!)}</small>
                    <CqIcon name="chev" size={14} />
                  </button>
                  {open === d && <DayEditor day={d} bands={plan.week[d]!} wrong={wrong.has(d)} onChange={(b) => setDay(d, b)} onCopy={(to) => (setOwn(true), change({ week: plan.week.map((b, x) => (to.includes(x) ? plan.week[d]!.map((y) => ({ ...y })) : b)) }))} />}
                </section>
              )
            })}
            <div className="cq-wk-l"><span><i className="is-fast" />{nameOf('fast')}</span><span><i className="is-normal" />{nameOf('normal')}</span><span><i />{L('ui.cards.pace.stopNote')}</span><span className="cq-gap" /><Pick label={L('ui.cards.pace.timeZone')} value={plan.tz} options={zones(plan.tz)} onPick={(tz) => change({ tz })} /></div>
          </div>
          <h3>{L('ui.cards.pace.off')}</h3>
          <p className="cq-hint">{L('ui.cards.pace.offHint')}</p>
          <div className="cq-rows">
            <Check on={plan.urgent} label={L('ui.cards.pace.urgent')} note={L('ui.cards.pace.urgentNote')} onPick={(urgent) => change({ urgent })} />
            <Check on={plan.review} label={L('ui.cards.pace.keepChecking')} note={L('ui.cards.pace.keepCheckingNote')} onPick={(review) => change({ review })} />
          </div>
        </>
      )}
    </>
  )
}
