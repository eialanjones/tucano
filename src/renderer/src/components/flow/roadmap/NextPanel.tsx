// Where to begin, and what is coming: the projects that need someone, each with its reason, then the dates of the next
// two weeks.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { daysTo } from '../../../../../shared/flow/progress'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { Icon } from '../../ui'
import { Btn } from '../ui'
import { dayOf, dayWords, startOf } from '../when'
import { byNeed, colorOf, monthText, needsSomeone, standing } from './state'

export const SOON = 14
const [FIRST, ROWS] = [3, 5]
interface Coming { key: string; day: string; text: string; p: FlowProjectRow }

function coming(all: FlowProjectRow[], today: string): Coming[] {
  const out: Coming[] = []
  for (const p of all) {
    if (p.doneAt) continue
    const open = p.milestones.filter((m) => !m.done)
    for (const m of open) out.push({ key: m.id, day: m.date, text: m.name, p })
    if (p.end && !open.some((m) => m.date === p.end)) out.push({ key: `${p.id}-end`, day: p.end, text: L('ui.flow.road.ends'), p })
    if (p.start && p.start > today) out.push({ key: `${p.id}-start`, day: p.start, text: L('ui.flow.road.starts'), p })
  }
  // A milestone whose day went by is still to come; a project past its end is already above.
  return out.filter((x) => daysTo(today, x.day) <= SOON && (x.day >= today || !x.key.endsWith('-end'))).sort((a, b) => a.day.localeCompare(b.day))
}

export function NextPanel({ view, now, onOpen, onAll }: { view: FlowBoardView; now: number; onOpen: (id: string) => void; onAll: () => void }): ReactNode {
  const today = dayOf(now)
  const first = view.projects.map((p) => ({ p, s: standing(p, view.projects, now) })).filter((x) => needsSomeone(x.s)).sort(byNeed)
  const next = coming(view.projects, today)
  const name = (p: FlowProjectRow): ReactNode => <span className="fl-rn-n" style={{ ['--c' as string]: colorOf(view, p) }}><i className="fl-dot" /><b>{p.name}</b></span>
  const [top, ...others] = first.slice(0, FIRST)
  return (
    <div className="fl-rn">
      {top && (
        <section aria-labelledby="fl-rn-first">
          <h2 id="fl-rn-first">{L('ui.flow.road.startHere')}</h2>
          <div className="fl-rn-top">
            {name(top.p)}
            <p>{top.s.story.slice(0, 2).join(' ')}</p>
            <Btn kind="main" run={() => onOpen(top.p.id)}>{L('ui.flow.board.openProject')}</Btn>
          </div>
          {others.length > 0 && (
            <ul>
              {others.map(({ p, s }) => (
                <li key={p.id}><button type="button" className="fl-rn-row" onClick={() => onOpen(p.id)}><span>{name(p)}<small className={`is-${s.tone}`}>{s.short}</small></span><Icon name="chevron" size={15} /></button></li>
              ))}
            </ul>
          )}
          {first.length > FIRST && <button type="button" className="fl-link fl-rn-all" onClick={onAll}>{L('ui.flow.road.andMore', { n: first.length - FIRST })}</button>}
        </section>
      )}
      <section aria-labelledby="fl-rn-next">
        <h2 id="fl-rn-next">{L('ui.flow.road.upNext')}</h2>
        {next.length ? (
          <ul>
            {next.slice(0, ROWS).map((x) => {
              const at = startOf(x.day)
              const late = x.day < today
              const [d, month] = [new Date(at).getDate(), monthText(at)]
              return (
                <li key={x.key}>
                  <button type="button" className={`fl-rn-row is-day ${late ? 'is-late' : ''}`} onClick={() => onOpen(x.p.id)}>
                    <span className="fl-rn-d"><b>{d}</b>{month}</span>
                    <span><b>{x.text}</b><small style={{ ['--c' as string]: colorOf(view, x.p) }}><i className="fl-dot" /><span>{x.p.name}</span></small></span>
                    <em>{late ? L('ui.flow.road.daysLate', { n: daysTo(x.day, today) }) : daysTo(today, x.day) < 2 ? dayWords(at, now) : L('ui.flow.road.inDays', { n: daysTo(today, x.day) })}</em>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : <p className="fl-hint">{L('ui.flow.road.nothingNext', { n: SOON })}</p>}
        {next.length > ROWS && <p className="fl-hint fl-rn-more">{L('ui.flow.road.andMore', { n: next.length - ROWS })}</p>}
      </section>
    </div>
  )
}
