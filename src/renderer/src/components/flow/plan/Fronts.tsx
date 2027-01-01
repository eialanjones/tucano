// The plan's fronts: the ones worked now, side by side, and the ones that come after, in order.
import { useState, type CSSProperties, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowFrontSeen } from '../../../../../shared/flow/view'
import { tokens } from '../../ui'
import { Face } from '../Face'
import { FlIcon } from '../symbols'
import { Bar, Btn } from '../ui'
import { CardList, type Rows } from './CardRow'
import { swapFront } from './planActions'
import { SwapDialog } from './PlanDialogs'

const NOW_MAX = 3
const SHOWN = 3
const percent = ({ sum }: FlowFrontSeen): number => (sum.total ? Math.round((sum.done / sum.total) * 100) : 0)
// What was done today, as part of the whole front: the same scale as its percentage.
function Today({ sum }: FlowFrontSeen): ReactNode {
  const done = sum.today ?? 0
  const n = sum.total ? Math.round((done / sum.total) * 100) : 0
  return (
    <small className={done ? 'is-up' : undefined} title={L('ui.flow.plan.todayDone', { done, total: sum.total })}>
      {done ? (n ? L('ui.flow.plan.todayUp', { n }) : L('ui.flow.plan.todayUnder')) : L('ui.flow.plan.todayNone')}
    </small>
  )
}
const tint = (f: FlowFrontSeen): CSSProperties => ({ ['--c' as string]: f.color ?? 'var(--text-3)' })

function Front({ x, f, n, onProject }: { x: Rows; f: FlowFrontSeen; n: number; onProject: (id: string) => void }): ReactNode {
  const [more, setMore] = useState(false)
  const lead = f.lead ? x.who(f.lead) : undefined
  return (
    <article className="fl-pl-front" style={tint(f)}>
      <div className="fl-pl-front-top">
        <span className="fl-pl-num">{n}</span>
        {lead && <span><Face who={lead} size={24} /><small>{L('ui.flow.plan.leads', { name: lead.first })}</small></span>}
      </div>
      <h3><button type="button" onClick={() => onProject(f.projectId)}>{f.name}</button></h3>
      {f.doneWhen && <p className="fl-pl-done"><FlIcon name="flag" size={15} /><span>{f.doneWhen}</span></p>}
      <div className="fl-pl-bar">
        <Bar done={f.sum.done} total={f.sum.total} fresh={f.sum.today} />
        <Today {...f} />
      </div>
      <p className="fl-pl-nums">
        <b>{L('ui.flow.plan.percentDone', { n: percent(f) })}</b>
        <span>{L('ui.flow.common.doneOf', { done: f.sum.done, total: f.sum.total })}</span>
        {!!f.sum.tokens && <span>{L('ui.flow.plan.tokens', { tokens: tokens(f.sum.tokens) })}</span>}
      </p>
      {f.why && <p className="fl-pl-why">{f.why}</p>}
      {f.cardIds.length ? <CardList x={x} ids={f.cardIds} shown={SHOWN} more={more} onMore={() => setMore(!more)} /> : <p className="fl-hint">{L('ui.flow.plan.noCards')}</p>}
    </article>
  )
}

// `swaps`: a person may bring a later front to now; with three there already, one leaves.
export function Fronts({ x, fronts, swaps, onProject }: { x: Rows; fronts: FlowFrontSeen[]; swaps: boolean; onProject: (id: string) => void }): ReactNode {
  const [up, setUp] = useState<FlowFrontSeen>()
  const now = fronts.filter((f) => f.level === 'now')
  const later = fronts.filter((f) => f.level === 'next')
  const bring = (f: FlowFrontSeen): unknown => (now.length < NOW_MAX ? swapFront(x.view.board.id, f.projectId) : setUp(f))
  return (
    <>
      <section aria-labelledby="fl-pl-now">
        <header className="fl-pl-sec">
          <h2 id="fl-pl-now">{L('ui.flow.plan.now')}</h2>
          <p>{L('ui.flow.plan.nowHint')}</p>
        </header>
        {now.length ? <div className="fl-pl-fronts">{now.map((f, i) => <Front key={f.projectId} x={x} f={f} n={i + 1} onProject={onProject} />)}</div> : <p className="fl-hint">{L('ui.flow.plan.nowNone')}</p>}
      </section>
      {later.length > 0 && (
        <section aria-labelledby="fl-pl-later">
          <header className="fl-pl-sec">
            <h2 id="fl-pl-later">{L('ui.flow.plan.later')}</h2>
            <p>{L('ui.flow.plan.laterHint')}</p>
          </header>
          <ol className="fl-pl-later">
            {later.map((f, i) => (
              <li key={f.projectId} style={tint(f)}>
                <span className="fl-pl-num">{now.length + i + 1}</span>
                <button type="button" className="fl-pl-later-t" onClick={() => onProject(f.projectId)}>
                  <b>{f.name}</b>
                  {f.why && <small>{f.why}</small>}
                </button>
                <span className="fl-pl-later-p">{L('ui.flow.board.percent', { n: percent(f) })}</span>
                {swaps && <Btn small run={() => bring(f)}>{L('ui.flow.plan.bringNow')}</Btn>}
              </li>
            ))}
          </ol>
        </section>
      )}
      {up && <SwapDialog up={up} now={now} onPick={(down) => (setUp(undefined), void swapFront(x.view.board.id, up.projectId, down))} onClose={() => setUp(undefined)} />}
    </>
  )
}
