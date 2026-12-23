// "Indicadores": five numbers from the board's real history, each with its chart by day and the goal the person wants.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import type { StatRow } from '../../../../shared/cards'
import { onClock } from '../../../../shared/board-work'
import { call } from '../../rpc'
import { loadCards, useStore } from '../../store'
import { run } from './actions'
import { blockerIn, free, holderOf, standing, type Board } from './model'
import { byAgent, dayDate, dayNumber, firstDay, KPIS, span, toRows, type Kpi, type Span, type Row } from './stats'
import { StatsChart } from './StatsChart'
import { CqIcon, Face } from './ui'
import type { ViewProps } from './viewProps'

interface Words {
  name: string
  about: string
  unit: string
}
const words = (): Record<Kpi['id'], Words> => ({
  out: { name: L('ui.cards.kpiOut'), about: L('ui.cards.kpiOutAbout'), unit: L('ui.cards.unitPerDay') },
  time: { name: L('ui.cards.kpiTime'), about: L('ui.cards.kpiTimeAbout'), unit: L('ui.cards.unitHours') },
  first: { name: L('ui.cards.kpiFirst'), about: L('ui.cards.kpiFirstAbout'), unit: '%' },
  open: { name: L('ui.cards.kpiOpen'), about: L('ui.cards.kpiOpenAbout'), unit: L('ui.cards.unitTasks') },
  rep: { name: L('ui.cards.kpiRepeated'), about: L('ui.cards.kpiRepeatedAbout'), unit: '%' }
})

const dec = (v: number): string => v.toLocaleString(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 })
const duration = (h: number): string => (h < 1 ? L('ui.cards.nMinutes', { n: Math.round(h * 60) }) : h < 48 ? L('ui.cards.nHours', { n: dec(h) }) : L('ui.cards.nDays', { n: dec(h / 24) }))
const format = (k: Kpi) => (v: number): string => (k.id === 'time' ? duration(v) : k.id === 'first' || k.id === 'rep' ? `${dec(v)}%` : dec(v))
const dayText = (n: number): string => dayDate(n).toLocaleDateString(locale(), { day: 'numeric', month: 'numeric' })

function Tile({ k, w, rows, sc, goal, on, onPick }: { k: Kpi; w: Words; rows: Row[]; sc: Span; goal: number | undefined; on: boolean; onPick: () => void }): ReactNode {
  const fmt = format(k)
  const v = k.calc(rows, sc.from, sc.to)
  const was = sc.before ? k.calc(rows, ...sc.before) : null
  let note = L('ui.cards.noFullPreviousPeriod')
  let tone = ''
  if (was !== null && v !== null) {
    const same = fmt(v) === fmt(was)
    tone = same ? '' : v > was === k.up ? 'is-good' : 'is-bad'
    note = same ? L('ui.cards.sameAsPrevious') : `${v > was ? '↑' : '↓'} ${tone === 'is-good' ? L('ui.cards.betterWas', { value: fmt(was) }) : L('ui.cards.worseWas', { value: fmt(was) })}`
  }
  const met = goal !== undefined && v !== null ? (k.up ? v >= goal : v <= goal) : undefined
  return (
    <button className="cq-st-kpi" aria-pressed={on} onClick={onPick}>
      <span>{w.name}</span>
      <strong>{v === null ? L('ui.cards.noData') : fmt(v)}</strong>
      <small className={tone}>{note}</small>
      {met !== undefined && <em className={met ? 'is-good' : 'is-bad'}><CqIcon name={met ? 'check' : 'x'} size={14} />{met ? L('ui.cards.onGoal') : L('ui.cards.offGoal')}</em>}
    </button>
  )
}

function GoalBox({ k, unit, who, goal }: { k: Kpi; unit: string; who: string; goal: number | undefined }): ReactNode {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const fmt = format(k)
  const said = goal === undefined ? L('ui.cards.setGoal') : k.up ? L('ui.cards.goalAtLeast', { value: fmt(goal) }) : L('ui.cards.goalAtMost', { value: fmt(goal) })
  const save = (next: number | null): void => {
    const set = (v: number | null): Promise<unknown> => call('setBoardTarget', { metric: k.id, ...(who ? { agentId: who } : {}), value: v }).then(() => loadCards())
    setEditing(false)
    void run(() => set(next), { say: next === null ? L('ui.cards.goalRemoved') : L('ui.cards.goalSaved'), undo: () => set(goal ?? null) })
  }
  if (!editing)
    return <button className="cq-btn is-sm" onClick={() => (setValue(goal === undefined ? '' : String(goal)), setEditing(true))}>{said}</button>
  return (
    <form className="cq-st-goalf" onSubmit={(e) => {
      e.preventDefault()
      const n = Number(value.replace(',', '.'))
      if (value.trim() && Number.isFinite(n) && n >= 0 && (k.max === undefined || n <= k.max)) save(n)
    }} onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}>
      <label htmlFor="cq-goal">{k.up ? L('ui.cards.atLeast') : L('ui.cards.atMost')}</label>
      <input id="cq-goal" autoFocus required type="number" min={0} max={k.max} step="any" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
      <span>{unit}</span>
      <button className="cq-btn is-ink is-sm">{L('ui.cards.save')}</button>
      {goal !== undefined ? <button type="button" className="cq-btn is-ghost is-sm" onClick={() => save(null)}>{L('ui.cards.removeGoal')}</button> : <button type="button" className="cq-btn is-ghost is-sm" onClick={() => setEditing(false)}>{L('ui.cards.cancel')}</button>}
    </form>
  )
}

function Bars({ rows, total }: { rows: { key: string; text: string; n: number; icon?: ReactNode }[]; total: number }): ReactNode {
  const max = Math.max(...rows.map((r) => r.n), 1)
  if (!rows.length) return <p className="cq-empty">{L('ui.cards.nothingYet')}</p>
  return (
    <ul className="cq-st-hb">
      {rows.map((r) => (
        <li key={r.key} title={L('ui.cards.nOfTotal', { n: r.n, total })}>
          <span className="cq-st-hbn">{r.icon}<span>{r.text}</span></span>
          <span className="cq-st-hbb" aria-hidden="true"><i style={{ width: `${(r.n / max) * 100}%` }} /></span>
          <b>{r.n}</b>
        </li>
      ))}
    </ul>
  )
}

// Where the open work of the board is right now.
function nowRows(b: Board, who: string): { key: string; text: string; n: number }[] {
  // Suggestions an agent left are not work yet: they are left out, as the board's numbers do (statRows).
  const open = b.views.filter((v) => !v.foreign).flatMap((v) => v.tasks).filter((t) => t.state !== 'done' && !t.suggestedBy && (!who || holderOf(b, t) === who))
  const by = new Map<string, number>()
  for (const t of open) {
    const s = standing(b, t)
    const text =
      s === 'you' ? L('ui.cards.needsYouNow')
      : s === 'doing' ? L('ui.cards.beingDone')
      : s === 'check' ? L('ui.cards.waitingReview')
      : blockerIn(b, t) ? L('ui.cards.waitingAnother')
      : onClock(t, b.now) ? L('ui.cards.comesBackOnTime')
      : free(b, t) ? L('ui.cards.freeToPick')
      : L('ui.cards.otherWaits')
    by.set(text, (by.get(text) ?? 0) + 1)
  }
  return [...by].sort((x, y) => y[1] - x[1]).map(([text, n]) => ({ key: text, text, n }))
}

export function StatsView({ b, data }: ViewProps): ReactNode {
  const targets = useStore((s) => s.cards?.targets)
  const tasks = useStore((s) => s.tasks)
  const [stats, setStats] = useState<{ rows: StatRow[]; at: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [turn, setTurn] = useState(0)
  const [days, setDays] = useState(7)
  const [who, setWho] = useState('')
  const [picked, setPicked] = useState<Kpi['id']>('out')
  const [table, setTable] = useState(false)
  useEffect(() => {
    let alive = true
    call('boardStats').then(
      (rows) => alive && (setStats({ rows, at: Date.now() }), setFailed(false)),
      () => alive && setFailed(true)
    )
    return () => {
      alive = false
    }
  }, [tasks, turn])
  const all = useMemo(() => toRows(stats?.rows ?? []), [stats])

  if (!stats)
    return failed ? (
      <div className="cq-none-found" role="alert">
        <h2>{L('ui.cards.couldntLoadNumbers')}</h2>
        <button className="cq-btn is-ink" onClick={() => (setFailed(false), setTurn(turn + 1))}>{L('ui.cards.tryAgain')}</button>
      </div>
    ) : (
      <div className="cq-st" aria-busy="true" aria-label={L('ui.cards.loading')}><div className="cq-st-kpis">{KPIS.map((k) => <i key={k.id} className="cq-st-skel" />)}</div><i className="cq-st-skel is-big" /></div>
    )
  const first = firstDay(all)
  if (first === undefined)
    return (
      <div className="cq-none-found">
        <h2>{L('ui.cards.noNumbersYet')}</h2>
        <p className="cq-hint">{L('ui.cards.numbersHint')}</p>
      </div>
    )

  const today = dayNumber(stats.at)
  const sc = span(first, today, days)
  const rows = who ? all.filter((r) => r.agentId === who) : all
  const k = KPIS.find((x) => x.id === picked)!
  const W = words()
  const goalOf = (id: Kpi['id']): number | undefined => targets?.find((t) => t.metric === id && (t.agentId ?? '') === who)?.value
  const agents = [...new Set(all.flatMap((r) => (r.done !== undefined && r.agentId && data.agents.has(r.agentId) ? [r.agentId] : [])))].sort((a, z) => data.name(a).localeCompare(data.name(z), locale()))
  const time = new Date(stats.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  const list = Array.from({ length: sc.n }, (_, i) => sc.from + i)
  const label = (d: number): string => (d === today ? L('ui.cards.todayWord') : dayText(d))
  const tickOf = (v: number): string => (k.id === 'first' || k.id === 'rep' ? `${dec(v)}%` : k.id === 'time' ? L('ui.cards.nHours', { n: dec(v) }) : dec(v))
  const delivered = byAgent(all, sc.from, sc.to, (id) => data.agents.has(id)).map(([id, n]) => ({ key: id || 'others', text: id ? data.name(id) : L('ui.cards.others'), n, icon: id ? <Face id={id} data={data} /> : <span className="cq-st-hbo" /> }))
  const now = nowRows(b, who)
  return (
    <div className="cq-st">
      <div className="cq-st-f">
        <div className="cq-seg" role="group" aria-label={L('ui.cards.period')}>
          {([[7, L('ui.cards.days7')], [14, L('ui.cards.days14')], [0, L('ui.cards.allTime')]] as const).map(([n, t]) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{t}</button>)}
        </div>
        <select value={who} aria-label={L('ui.cards.whoDoesIt')} onChange={(e) => setWho(e.target.value)}>
          <option value="">{L('ui.cards.wholeTeam')}</option>
          {agents.map((id) => <option key={id} value={id}>{data.name(id)}</option>)}
        </select>
        <span>
          {L('ui.cards.periodSpan', { from: dayText(sc.from), to: dayText(sc.to), time })}
          {days > sc.n || days === 0 ? ` · ${L('ui.cards.dataSince', { day: dayText(first) })}` : ''}
        </span>
      </div>
      <div className="cq-st-kpis">{KPIS.map((x) => <Tile key={x.id} k={x} w={W[x.id]} rows={rows} sc={sc} goal={goalOf(x.id)} on={x.id === picked} onPick={() => (setPicked(x.id), setTable(false))} />)}</div>
      <section className="cq-st-c">
        <header>
          <div>
            <h2>{table ? L('ui.cards.dayByDay') : W[k.id].name}</h2>
            <p>{table ? L('ui.cards.dayByDayAbout') : W[k.id].about}</p>
          </div>
          {!table && <GoalBox key={`${k.id}|${who}`} k={k} unit={W[k.id].unit} who={who} goal={goalOf(k.id)} />}
          <button className="cq-btn is-ghost is-sm" onClick={() => setTable(!table)}>{table ? L('ui.cards.seeChart') : L('ui.cards.seeTable')}</button>
        </header>
        {table ? (
          <div className="cq-st-t" tabIndex={0} role="region" aria-label={L('ui.cards.dayByDay')}>
            <table>
              <thead><tr><th scope="col">{L('ui.cards.day')}</th>{KPIS.map((x) => <th key={x.id} scope="col">{W[x.id].name}</th>)}</tr></thead>
              <tbody>
                {[...list].reverse().map((d) => (
                  <tr key={d}>
                    <th scope="row">{label(d)}</th>
                    {KPIS.map((x) => {
                      const v = x.calc(rows, d, d)
                      return <td key={x.id}>{v === null ? '—' : format(x)(v)}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <StatsChart k={k} name={W[k.id].name} points={list.map((d) => ({ label: label(d), value: k.calc(rows, d, d) }))} goal={goalOf(k.id)} fmt={format(k)} tick={tickOf} tipDay={(i) => (list[i] === today ? L('ui.cards.todayUntil', { time }) : dayText(list[i]!))} />
        )}
      </section>
      <div className="cq-st-g">
        <section className="cq-st-p">
          <h3>{L('ui.cards.whoDelivered')}</h3>
          <p>{L('ui.cards.whoDeliveredAbout')}</p>
          <Bars rows={delivered} total={delivered.reduce((n, r) => n + r.n, 0)} />
        </section>
        <section className="cq-st-p">
          <h3>{L('ui.cards.whereWorkIs')}</h3>
          <p>{L('ui.cards.openOnBoard', { n: now.reduce((n, r) => n + r.n, 0) })}</p>
          <Bars rows={now} total={now.reduce((n, r) => n + r.n, 0)} />
        </section>
      </div>
    </div>
  )
}
