// Folded under the plan: how the days are going against the days before it, what an observed plan would change, and its
// versions.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowDayStats, FlowPlanView } from '../../../../../shared/flow/view'
import { useNow } from '../../../store/flow'
import { Face } from '../Face'
import { Btn } from '../ui'
import { dayWords, startOf } from '../when'
import type { Rows } from './CardRow'
import { Fold } from './Fold'
import { undoPlan } from './planActions'

export function History({ x, data }: { x: Rows; data: FlowPlanView }): ReactNode {
  const now = useNow()
  const { days, base, shadow, versions } = data
  const row = (label: string, d: Omit<FlowDayStats, 'day'>): ReactNode => (
    <tr key={label}>
      <th scope="row">{label}</th>
      <td>{d.finished}</td>
      <td>{d.agents ?? '–'}</td>
      <td>{d.added ?? '–'}</td>
    </tr>
  )
  const title = (id: string | undefined): ReactNode => (id ? <button type="button" className="fl-link" onClick={() => x.onOpen(id)}>{x.tiles.get(id)?.title}</button> : <span className="fl-none">{L('ui.flow.plan.nothing')}</span>)
  return (
    <>
      {shadow.length > 0 && (
        <Fold title={L('ui.flow.plan.shadowTitle')} note={L('ui.flow.plan.shadowNote')}>
          <ul className="fl-pl-shadow">
            {shadow.map((s) => {
              const who = x.who(s.agentId)
              return (
                <li key={s.agentId}>
                  <p><Face who={who} size={24} /><b>{who.name}</b></p>
                  <dl>
                    <div><dt>{L('ui.flow.plan.today')}</dt><dd>{title(s.today)}</dd></div>
                    <div><dt>{L('ui.flow.plan.byPlan')}</dt><dd>{title(s.planned)}</dd></div>
                  </dl>
                </li>
              )
            })}
          </ul>
        </Fold>
      )}
      {days.length > 0 && (
        <Fold title={L('ui.flow.plan.progress')} note={base ? L('ui.flow.plan.progressBase') : L('ui.flow.plan.progressNote')}>
          <table className="fl-pl-days">
            <thead>
              <tr>
                <th scope="col">{L('ui.flow.plan.day')}</th>
                <th scope="col">{L('ui.flow.plan.finished')}</th>
                <th scope="col">{L('ui.flow.plan.agentsPerCard')}</th>
                <th scope="col">{L('ui.flow.plan.added')}</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => row(dayWords(startOf(d.day), now), d))}
              {base && row(L('ui.flow.plan.before'), base)}
            </tbody>
          </table>
        </Fold>
      )}
      {versions.length > 0 && (
        <Fold title={L('ui.flow.plan.versions')}>
          <ul className="fl-pl-versions">
            {versions.map((v) => (
              <li key={v.id}>
                <span>
                  <b>{v.why || L('ui.flow.plan.noWhy')}</b>
                  <small>{[dayWords(v.at, now), x.who(v.by).name, v.state === 'proposed' ? L('ui.flow.plan.waitingYes') : v.state === 'active' ? L('ui.flow.plan.inUse') : ''].filter(Boolean).join(' · ')}</small>
                </span>
                {v.undo && <Btn small run={() => undoPlan(x.view.board.id, v.id)}>{L('ui.flow.common.undo')}</Btn>}
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </>
  )
}
