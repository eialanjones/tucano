// How the agents take work: the pace (with the queue under it) and whether they take several tasks of a card at once.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { amAdmin, updateSettings, useStore } from '../../store'
import { QueuedCount, RhythmControl, RhythmPanel, useDispatch } from '../epics/BoardRhythm'
import type { ViewProps } from './viewProps'

export function TeamControls({ b, data, onOpen }: Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const admin = useStore(amAdmin)
  const batch = useStore((s) => s.settings.boardBatch !== false)
  // Closed until asked for: a full queue would leave the team below no room.
  const [open, setOpen] = useState(false)
  const dispatch = useDispatch(data.team.length > 0)
  if (!data.team.length) return null
  const openTask = (taskId: string): void => {
    const v = b.views.find((x) => x.tasks.some((t) => t.id === taskId))
    if (v) onOpen(v, taskId)
  }
  return (
    <section className="cq-tm-ctl" aria-label={L('ui.cards.howAgentsTakeWork')}>
      <div className="cq-tm-ctl-r">
        <div className="bd cq-bd cq-tm-rh">
          <RhythmControl admin={admin} open={open} onToggle={() => setOpen(!open)} dispatch={dispatch} />
          <QueuedCount dispatch={dispatch} />
        </div>
        <button type="button" className="cq-switch" role="switch" aria-checked={batch} disabled={!admin} title={admin ? L('ui.cards.batchHint') : L('ui.cards.onlyAdmins')} onClick={() => updateSettings({ boardBatch: !batch })}>
          <i aria-hidden="true" />
          <span>{L('ui.cards.batchWork')}</span>
        </button>
      </div>
      <div className="bd cq-bd cq-tm-queue">
        <RhythmPanel dispatch={dispatch} team={data.team} admin={admin} open={open} onOpenTask={openTask} />
      </div>
    </section>
  )
}
