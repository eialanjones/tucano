// The small menu on a goal's card: edit it, put it away, or delete it (after being asked once more).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Goal } from '../../../../shared/goals'
import { call } from '../../rpc'
import { toast } from '../../store'
import { act } from './epics'

export function GoalMenu({ goal, epicCount, onEdit }: { goal: Goal; epicCount: number; onEdit: () => void }): ReactNode {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', key)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', key)
    }
  }, [open])

  const close = (): void => {
    setOpen(false)
    setAsk(false)
  }
  const archive = async (): Promise<void> => {
    setBusy(true)
    const r = await act(() => call('saveGoal', { id: goal.id, title: goal.title, measure: goal.measure, guard: goal.guard ?? null, state: 'archived' }), L('ui.epics.goalMenu.iCouldntPutItAway'))
    setBusy(false)
    if (r) toast(L('ui.epics.goalMenu.goalPutAwayItLeavesTheScreen'))
    close()
  }
  const remove = async (): Promise<void> => {
    setBusy(true)
    const r = await act(() => call('removeGoal', { id: goal.id }), L('ui.epics.goalMenu.iCouldntDeleteIt'))
    setBusy(false)
    if (r) toast(L('ui.epics.goalMenu.goalDeleted'))
    close()
  }

  return (
    <div className="ep-menu-wrap" ref={root}>
      <button className="ep-menu-btn" aria-haspopup="menu" aria-expanded={open} aria-label={L('ui.epics.goalMenu.goalOptions')} onClick={() => (open ? close() : setOpen(true))}>⋯</button>
      {open && (
        <div className="ep-menu" role="menu">
          {ask ? (
            <>
              <div className="ask">{epicCount ? L('ui.epics.goalMenu.deleteThisGoalItsEpiccount', { epicCount }) : L('ui.epics.goalMenu.deleteThisGoalThisCantBe')}</div>
              <div className="acts">
                <button className="bd-btn quiet sm" disabled={busy} onClick={() => setAsk(false)}>{L('ui.epics.goalMenu.back')}</button>
                <button className="bd-btn ink sm" disabled={busy} onClick={() => void remove()}>{L('ui.epics.goalMenu.delete')}</button>
              </div>
            </>
          ) : (
            <>
              <button role="menuitem" onClick={() => (close(), onEdit())}>{L('ui.epics.goalMenu.editGoal')}</button>
              <button role="menuitem" disabled={busy} onClick={() => void archive()}>{L('ui.epics.goalMenu.putAwayOffTheScreen')}</button>
              <button role="menuitem" className="danger" onClick={() => setAsk(true)}>{L('ui.epics.goalMenu.delete2')}</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
