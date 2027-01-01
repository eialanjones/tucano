// The board's plan: what is worked now and next, what is parked and what needs a person. One main action at a time: the
// yes to a plan that waits for one.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowPlanView } from '../../../../../shared/flow/view'
import { navigate } from '../../../store'
import { useNow, usePlan } from '../../../store/flow'
import { useWho } from '../Face'
import { Btn, Failed } from '../ui'
import { dateWords } from '../when'
import { CardList, type Rows } from './CardRow'
import { Fold } from './Fold'
import { Fronts } from './Fronts'
import { History } from './History'
import { approvePlan, askPlan, startFollowing, turnOff } from './planActions'
import { AskDialog } from './PlanDialogs'
import { Side } from './Side'
import { Start } from './Start'

const OLD_MS = 7 * 86_400_000
const HOUR_MS = 3_600_000
const NOTICES = 3

interface Notice { key: string; warn?: true; busy?: true; text: string; action?: { label: string; run: () => unknown } }

function notices(data: FlowPlanView, now: number): Notice[] {
  const { plan, planner, mode, boardId } = data
  if (!plan) return []
  const admin = data.role === 'admin'
  const again = (label: string): Notice['action'] => (admin ? { label, run: () => askPlan(boardId) } : undefined)
  const talk = planner.conversationId ? { label: L('ui.flow.card.openTalk'), run: () => navigate({ kind: 'conversation', id: planner.conversationId! }) } : undefined
  const all: (Notice | false)[] = [
    !!data.fell && { key: 'fell', warn: true, text: L('ui.flow.plan.fell'), ...(admin ? { action: { label: L('ui.flow.plan.goBack'), run: () => turnOff(boardId) } } : {}) },
    planner.state === 'failed' && { key: 'failed', warn: true, text: L('ui.flow.plan.failedText'), action: again(L('ui.flow.plan.askAgain')) },
    planner.state === 'working' && { key: 'working', busy: true, text: L('ui.flow.plan.plannerWorking') },
    planner.state === 'asking' && { key: 'asking', text: L('ui.flow.plan.plannerAsking'), action: talk },
    mode === 'shadow' && { key: 'shadow', text: L('ui.flow.plan.shadow'), ...(admin && !plan.proposed ? { action: { label: L('ui.flow.plan.follow'), run: () => startFollowing(boardId) } } : {}) },
    !!plan.holds && mode === 'on' && { key: 'holds', text: L('ui.flow.plan.holds') },
    !plan.proposed && now - plan.since > OLD_MS && { key: 'old', warn: true, text: L('ui.flow.plan.old'), action: again(L('ui.flow.plan.askNew')) },
    !admin && { key: 'reader', text: L('ui.flow.plan.readerText') }
  ]
  return all.filter((n): n is Notice => !!n).slice(0, NOTICES)
}

export function PlanPage({ view, onOpenCard, onOpenProject }: { view: FlowBoardView; onOpenCard: (cardId: string) => void; onOpenProject: (projectId: string) => void }): ReactNode {
  const { plan: data, failed, retry } = usePlan(view.board.id)
  const now = useNow()
  const who = useWho(useMemo(() => ({ ...view.names, ...data?.names }), [view.names, data?.names]))
  const tiles = useMemo(() => new Map(data?.tiles.map((t) => [t.id, t])), [data?.tiles])
  const [asking, setAsking] = useState(false)
  const [loose, setLoose] = useState(false)
  // A planner that ends with no plan changes nothing on the board: asked again each minute while it is at it.
  // And at each new hour: what was done today starts over at the board's midnight, in whatever time zone.
  const busy = data?.planner.state === 'working' || data?.planner.state === 'asking'
  useEffect(() => {
    if (busy || (data && Math.floor(now / HOUR_MS) > Math.floor(data.at / HOUR_MS))) retry()
  }, [now])

  if (!data) return failed ? <Failed what={L('ui.flow.plan.couldntOpen')} retry={retry} /> : <Loading />
  const x: Rows = { view, tiles, who, onOpen: onOpenCard }
  const { plan, mode } = data
  const admin = data.role === 'admin'
  if (mode === 'off' || !plan) return <Start x={x} data={data} />
  const shelved = new Map(data.shelf.flatMap((s) => (s.why ? [[s.cardId, s.why] as const] : [])))
  const line = plan.proposed ? (admin ? L('ui.flow.plan.needsYourYes') : L('ui.flow.plan.needsYes')) : mode === 'on' ? L('ui.flow.plan.followedSince', { day: dateWords(plan.since, now) }) : L('ui.flow.plan.observedSince', { day: dateWords(plan.since, now) })
  return (
    <div className="fl-pl">
      <header className="fl-pl-head">
        <div>
          <h2>{plan.proposed ? L('ui.flow.plan.proposal') : L('ui.flow.plan.title')}</h2>
          <p><i className={`fl-pl-dot ${!plan.proposed && mode === 'on' ? 'is-ok' : ''}`} />{line}</p>
          {plan.why && <p className="fl-pl-why">{plan.why}</p>}
        </div>
        {admin && (
          <div className="fl-pl-go">
            <Btn run={() => setAsking(true)}>{L('ui.flow.plan.askChange')}</Btn>
            {plan.proposed && <Btn kind="main" run={() => approvePlan(data.boardId, plan.id)}>{L('ui.flow.plan.approve')}</Btn>}
          </div>
        )}
      </header>
      {notices(data, now).map((n) => (
        <div key={n.key} className={`fl-pl-notice ${n.warn ? 'is-warn' : ''}`} role={n.warn ? 'alert' : 'status'}>
          {n.busy && <i className="fl-spin" />}
          <p>{n.text}</p>
          {n.action && <Btn small run={n.action.run}>{n.action.label}</Btn>}
        </div>
      ))}
      <div className="fl-pl-grid">
        <div className="fl-pl-main">
          <Fronts x={x} fronts={data.fronts} swaps={admin && !plan.proposed} onProject={onOpenProject} />
          {data.loose.length > 0 && (
            <Fold title={L('ui.flow.plan.loose', { n: data.loose.length })} note={L('ui.flow.plan.looseNote')}>
              <CardList x={x} ids={data.loose} shown={20} more={loose} onMore={() => setLoose(!loose)} />
            </Fold>
          )}
          {data.shelf.length > 0 && (
            <Fold title={L('ui.flow.plan.shelf', { n: data.shelf.length })} note={L('ui.flow.plan.shelfNote')}>
              <CardList x={x} ids={data.shelf.map((s) => s.cardId)} notes={shelved} />
            </Fold>
          )}
          {data.outside > 0 && <p className="fl-hint">{L('ui.flow.plan.outside', { n: data.outside })}</p>}
          <History x={x} data={data} />
          {admin && <button type="button" className="fl-link fl-pl-off" onClick={() => void turnOff(data.boardId)}>{L('ui.flow.plan.turnOff')}</button>}
        </div>
        <Side x={x} data={data} />
      </div>
      {asking && <AskDialog boardId={data.boardId} onClose={() => setAsking(false)} />}
    </div>
  )
}

// The shape of the plan, before it comes.
function Loading(): ReactNode {
  return (
    <div className="fl-loading" role="status" aria-label={L('ui.flow.common.loading')}>
      {[3, 2, 2].map((n, i) => <div key={i}><b />{Array.from({ length: n }, (_, k) => <i key={k} />)}</div>)}
    </div>
  )
}
