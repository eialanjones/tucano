// The plan's tab with no plan to show: switched off, waiting for the first one, or with no one to make it.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowPlanView } from '../../../../../shared/flow/view'
import { navigate } from '../../../store'
import { WhoMenu } from '../pickers'
import { Btn, Skeleton } from '../ui'
import type { Rows } from './CardRow'
import { askPlan, setFocus, turnOff } from './planActions'

export function Start({ x, data }: { x: Rows; data: FlowPlanView }): ReactNode {
  const { mode, planner } = data
  const admin = data.role === 'admin'
  const board = x.view.board.id
  const [picked, setPicked] = useState<string>()
  const [from, setFrom] = useState<Element | null>(null)
  const chosen = picked ?? planner.id
  const off = mode === 'off'
  const busy = !off && (planner.state === 'working' || planner.state === 'asking')
  const failed = !off && planner.state === 'failed'
  const none = planner.state === 'none'
  const title = off ? L('ui.flow.plan.offHead') : busy ? L('ui.flow.plan.making') : failed ? L('ui.flow.plan.failedHead') : L('ui.flow.plan.emptyHead')
  const text = busy ? plannerText(data) : failed ? L('ui.flow.plan.failedText') : !admin ? L('ui.flow.plan.readerText') : off ? L('ui.flow.plan.offHeadText') : L('ui.flow.plan.emptyText')
  const picks = admin && !busy && (off || none)
  return (
    <div className="fl-empty" role={failed ? 'alert' : undefined}>
      <h2>{title}</h2>
      <p>{text}</p>
      {busy && <div className="fl-pl-wait"><Skeleton lines={3} /></div>}
      {picks && <Btn menu open={!!from} run={(el) => setFrom(el)}>{chosen ? L('ui.flow.plan.plannerIs', { name: x.who(chosen).name }) : L('ui.flow.plan.choosePlanner')}</Btn>}
      {admin && off && <Btn kind="main" disabled={!chosen} run={() => setFocus(board, 'shadow', chosen)}>{L('ui.flow.plan.start')}</Btn>}
      {admin && !off && none && <Btn kind="main" disabled={!picked} run={() => setFocus(board, mode, picked)}>{L('ui.flow.plan.usePlanner')}</Btn>}
      {admin && !off && !none && !busy && <Btn kind="main" run={() => askPlan(board)}>{failed ? L('ui.flow.common.tryAgain') : L('ui.flow.plan.askFirst')}</Btn>}
      {planner.conversationId && !off && <button type="button" className="fl-link" onClick={() => navigate({ kind: 'conversation', id: planner.conversationId! })}>{L('ui.flow.card.openTalk')}</button>}
      {admin && !off && <button type="button" className="fl-link" onClick={() => void turnOff(board)}>{L('ui.flow.plan.turnOff')}</button>}
      {from && <WhoMenu from={from} title={L('ui.flow.plan.choosePlanner')} view={x.view} value={chosen} only="agents" onPick={(id) => setPicked(id ?? undefined)} onClose={() => setFrom(null)} />}
    </div>
  )
}
const plannerText = (d: FlowPlanView): string => (d.planner.state === 'asking' ? L('ui.flow.plan.plannerAsking') : L('ui.flow.plan.makingText'))
