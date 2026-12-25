// When the team takes tasks: a ready-made choice, and the week under it, one strip a day.
import { useState, type ReactNode } from 'react'
import { DAY, PRESETS, sameWeek, strip, weekMinute, type Band, type BoardPlan, type Pace } from '../../../../../shared/board-hours'
import { CqIcon } from '../ui'
import { Check, PaceSwitch, Pick } from './fields'
import { clock, DAYS } from './words'

const ZONES: [string, string][] = [['America/Sao_Paulo', 'Horário de São Paulo'], ['America/Manaus', 'Horário de Manaus'], ['Europe/Lisbon', 'Horário de Lisboa'], ['America/New_York', 'Horário de Nova York']]
const minutes = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))
const bandWords = (b: Band): string => (b.from === b.to ? 'o dia todo' : `${clock(b.from)} às ${clock(b.to)}`)
const dayWords = (bands: Band[]): string => (!bands.length ? 'Folga' : bands.length === 1 ? bandWords(bands[0]!) : `${bands.length} períodos`)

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
          <input type="time" required aria-label="Começa" value={clock(b.from)} onChange={(e) => e.target.value && put(i, { from: minutes(e.target.value) })} />
          <span>às</span>
          <input type="time" required aria-label="Termina" value={clock(b.to)} onChange={(e) => e.target.value && put(i, { to: minutes(e.target.value) })} />
          {b.to < b.from && b.to > 0 && <small>do dia seguinte</small>}
          <span className="cq-gap" />
          <PaceSwitch value={b.pace} onPick={(pace) => put(i, { pace })} />
          <button type="button" className="cq-icon" aria-label="Tirar este período" onClick={() => onChange(bands.filter((_, x) => x !== i))}><CqIcon name="x" size={14} /></button>
        </div>
      ))}
      {wrong && <p className="cq-err" role="alert">Um período começa antes de o outro terminar.</p>}
      <div className="cq-wk-a">
        <button type="button" className="cq-btn is-sm" onClick={add}><CqIcon name="plus" size={14} />{bands.length ? 'Outro período' : 'Marcar horário'}</button>
        <span className="cq-gap" />
        <button type="button" className="cq-link" onClick={() => onCopy(day < 5 ? [0, 1, 2, 3, 4] : [5, 6])}>{day < 5 ? 'Repetir de segunda a sexta' : 'Repetir no fim de semana'}</button>
      </div>
    </div>
  )
}

const Mini = ({ week, of }: { week: Band[][]; of: number[] }): ReactNode => (
  <span className="cq-mini" aria-hidden="true">
    {of.map((d) => <i key={d}>{strip(week, d).map((s, i) => <b key={i} className={`is-${s.pace}`} style={{ left: `${(s.from / DAY) * 100}%`, width: `${((s.to - s.from) / DAY) * 100}%` }} />)}</i>)}
  </span>
)

export function PaceWeek({ plan, base, wrong, at, change, setBase }: { plan: BoardPlan; base: Pace; wrong: Set<number>; at: number; change: (p: Partial<BoardPlan>) => void; setBase: (p: Pace) => void }): ReactNode {
  const [open, setOpen] = useState<number | null>(null)
  const [own, setOwn] = useState(false) // "do meu jeito" picked, even while the week still equals a ready-made one
  const kind = plan.mode === 'always' ? 'always' : own ? 'own' : sameWeek(plan.week, PRESETS.office) ? 'office' : sameWeek(plan.week, PRESETS.nights) ? 'nights' : 'own'
  const all: Band[][] = DAYS.map(() => [{ from: 0, to: 0, pace: base }])
  const today = weekMinute(at, plan.tz)
  const setDay = (day: number, bands: Band[]): void => (setOwn(true), change({ mode: 'week', week: plan.week.map((b, d) => (d === day ? bands : b)) }))
  const choices: [string, string, string, Band[][], () => void][] = [
    ['always', 'O dia todo', 'Sem hora para parar', all, () => (setOwn(false), change({ mode: 'always' }))],
    ['office', 'Expediente', 'Seg a sex, 8h às 19h', PRESETS.office, () => (setOwn(false), change({ mode: 'week', week: PRESETS.office }))],
    ['nights', 'Noite tranquila', 'Acelera de dia, Normal no resto', PRESETS.nights, () => (setOwn(false), change({ mode: 'week', week: PRESETS.nights }))],
    ['own', 'Do meu jeito', 'Você marca cada dia', plan.week, () => (setOwn(true), change({ mode: 'week' }), setOpen(open ?? 0))]
  ]
  return (
    <>
      <h3>Quando o time pega tarefa</h3>
      <div className="cq-pre" role="radiogroup" aria-label="Quando o time pega tarefa">
        {choices.map(([id, name, note, week, run]) => (
          <button key={id} type="button" role="radio" aria-checked={kind === id} className="cq-pre-c" onClick={run}>
            <Mini week={week} of={[0, 1, 2, 3, 4, 5, 6]} />
            <b>{name}</b>
            <small>{note}</small>
          </button>
        ))}
      </div>
      {plan.mode === 'always' ? (
        <div className="cq-row">
          <div><b>Em qual ritmo?</b><small>Dá para trocar a qualquer momento pelo botão do quadro.</small></div>
          <PaceSwitch value={base} onPick={setBase} />
        </div>
      ) : (
        <>
          <div className="cq-wk">
            <div className="cq-wk-x" aria-hidden="true"><i /><span>{[0, 6, 12, 18, 24].map((h) => <em key={h} style={{ left: `${(h / 24) * 100}%` }}>{h}h</em>)}</span></div>
            {DAYS.map((name, d) => {
              const isToday = Math.floor(today / DAY) === d
              return (
                <section key={name} className={`cq-wk-d ${wrong.has(d) ? 'is-wrong' : ''} ${isToday ? 'is-today' : ''}`}>
                  <button type="button" aria-expanded={open === d} onClick={() => setOpen(open === d ? null : d)}>
                    <b>{name}</b>
                    <span className="cq-wk-s">
                      {strip(plan.week, d).map((s, i) => <i key={i} className={`is-${s.pace}`} style={{ left: `${(s.from / DAY) * 100}%`, width: `${((s.to - s.from) / DAY) * 100}%` }} />)}
                      {isToday && <u style={{ left: `${((today % DAY) / DAY) * 100}%` }} title="Agora" />}
                    </span>
                    <small>{dayWords(plan.week[d]!)}</small>
                    <CqIcon name="chev" size={14} />
                  </button>
                  {open === d && <DayEditor day={d} bands={plan.week[d]!} wrong={wrong.has(d)} onChange={(b) => setDay(d, b)} onCopy={(to) => (setOwn(true), change({ week: plan.week.map((b, x) => (to.includes(x) ? plan.week[d]!.map((y) => ({ ...y })) : b)) }))} />}
                </section>
              )
            })}
            <div className="cq-wk-l"><span><i className="is-fast" />Acelerado</span><span><i className="is-normal" />Normal</span><span><i />Ninguém pega tarefa nova</span><span className="cq-gap" /><Pick label="Fuso" value={plan.tz} options={ZONES} onPick={(tz) => change({ tz })} /></div>
          </div>
          <h3>Fora do horário</h3>
          <p className="cq-hint">Quem já começou termina. Conversas, rotinas e ligações continuam normais.</p>
          <div className="cq-rows">
            <Check on={plan.urgent} label="Tarefa urgente sai mesmo assim" note="Só as marcadas como Urgente." onPick={(urgent) => change({ urgent })} />
            <Check on={plan.review} label="Continuar conferindo entregas" note="O que ficou pronto não espera o dia seguinte." onPick={(review) => change({ review })} />
          </div>
        </>
      )}
    </>
  )
}
