// The queue: who works on what and what each gets next. The pace and the hours are in the board's header (pace/).
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { amAdmin, useStore } from '../../store'
import { QueuedCount, RhythmPanel, useDispatch } from '../epics/BoardRhythm'
import { PaceDialog } from './pace/PaceDialog'
import type { ViewProps } from './viewProps'

export function TeamControls({ b, data, onOpen }: Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const admin = useStore(amAdmin)
  // Closed until asked for: a full queue would leave the team below no room.
  const [open, setOpen] = useState(false)
  const [choosing, setChoosing] = useState(false)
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
          <button className="bd-now-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? L('ui.epics.boardRhythm.hideTheQueue') : L('ui.epics.boardRhythm.seeTheQueue')} ›</button>
          <QueuedCount dispatch={dispatch} />
        </div>
      </div>
      <div className="bd cq-bd cq-tm-queue">
        <RhythmPanel dispatch={dispatch} team={data.team} admin={admin} open={open} onOpenTask={openTask} onChoose={() => setChoosing(true)} />
      </div>
      {choosing && <PaceDialog data={data} start="who" onClose={() => setChoosing(false)} />}
    </section>
  )
}
