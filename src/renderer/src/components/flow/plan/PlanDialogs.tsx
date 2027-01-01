// The windows of the plan's page: asking for a change, choosing which front leaves, and the lists behind the side's numbers.
import { useId, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowFrontSeen, FlowPlanView } from '../../../../../shared/flow/view'
import { Btn, Dialog } from '../ui'
import type { Rows } from './CardRow'
import { askPlan, cleanUp } from './planActions'

export function AskDialog({ boardId, onClose }: { boardId: string; onClose: () => void }): ReactNode {
  const [text, setText] = useState('')
  const id = useId()
  const send = async (): Promise<void> => {
    if (await askPlan(boardId, text.trim())) onClose()
  }
  return (
    <Dialog usage="flow_plan" title={L('ui.flow.plan.askTitle')} onClose={onClose} foot={<><Btn kind="quiet" run={onClose}>{L('ui.flow.common.cancel')}</Btn><Btn kind="main" disabled={!text.trim()} run={send}>{L('ui.flow.plan.send')}</Btn></>}>
      <p className="fl-hint" id={`${id}-n`}>{L('ui.flow.plan.askNote')}</p>
      <label htmlFor={id}>{L('ui.flow.plan.askLabel')}</label>
      <textarea id={id} className="fl-pl-ask" rows={4} maxLength={2000} value={text} aria-describedby={`${id}-n`} placeholder={L('ui.flow.plan.askHint')} data-first onChange={(e) => setText(e.target.value)} />
    </Dialog>
  )
}

export function SwapDialog({ up, now, onPick, onClose }: { up: FlowFrontSeen; now: FlowFrontSeen[]; onPick: (projectId: string) => void; onClose: () => void }): ReactNode {
  return (
    <Dialog usage="flow_plan" title={L('ui.flow.plan.swapTitle')} onClose={onClose}>
      <p>{L('ui.flow.plan.swapText', { name: up.name })}</p>
      <div className="fl-pl-opts">{now.map((f) => <Btn key={f.projectId} run={() => onPick(f.projectId)}>{f.name}</Btn>)}</div>
    </Dialog>
  )
}

export function ListDialog({ title, note, onClose, children }: { title: string; note?: string; onClose: () => void; children: ReactNode }): ReactNode {
  return (
    <Dialog usage="flow_plan" title={title} onClose={onClose}>
      {note && <p className="fl-hint">{note}</p>}
      {children}
    </Dialog>
  )
}

// Each one by itself, and asked again in its place before anything leaves the board.
export function CleanDialog({ x, planId, items, admin, onClose }: { x: Rows; planId: string; items: FlowPlanView['cleanUp']; admin: boolean; onClose: () => void }): ReactNode {
  const [sure, setSure] = useState<string>()
  const title = (id: string): string => x.tiles.get(id)?.title ?? ''
  return (
    <Dialog usage="flow_plan" title={L('ui.flow.plan.cleanTitle')} onClose={onClose}>
      <p className="fl-hint">{L('ui.flow.plan.cleanNote')}</p>
      {!items.length && <p role="status">{L('ui.flow.plan.cleanDone')}</p>}
      <ul className="fl-pl-clean">
        {items.map((c) => (
          <li key={c.cardId}>
            <button type="button" className="fl-link" onClick={() => (onClose(), x.onOpen(c.cardId))}>{title(c.cardId)}</button>
            <p className="fl-hint">{c.why}</p>
            {c.into && <p className="fl-hint">{L('ui.flow.plan.mergeInto', { title: title(c.into) })}</p>}
            {admin && (sure === c.cardId ? (
              <div className="fl-row" role="group" aria-label={title(c.cardId)}>
                <b>{c.kind === 'merge' ? L('ui.flow.plan.sureMerge') : L('ui.flow.plan.sureArchive')}</b>
                <Btn small kind="main" run={() => cleanUp(x.view.board.id, planId, c.cardId)}>{c.kind === 'merge' ? L('ui.flow.plan.yesMerge') : L('ui.flow.plan.yesArchive')}</Btn>
                <Btn small kind="quiet" run={() => setSure(undefined)}>{L('ui.flow.common.cancel')}</Btn>
              </div>
            ) : (
              <Btn small run={() => setSure(c.cardId)}>{c.kind === 'merge' ? L('ui.flow.plan.merge') : L('ui.flow.plan.archive')}</Btn>
            ))}
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
