// The "Preparado" column's strip: work that is merged and only waits for the release train (src/shared/board-work.ts
// onTrain). The rules are in the core (src/core/board-train.ts): "O trem subiu" calls the agent of every prepared
// task to check it in production.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { call } from '../rpc'
import { loadTasks, toast } from '../store'
import { releaseHolds } from './boardHold'

// The top of the column: how many wait, and the one button that sends them to production check.
// First press asks once ("Chamar os N devs…?"), so a stray click never wakes the whole team.
// `taskIds`: the prepared tasks the column shows; the call goes to exactly these, so the count is who is called.
export function TrainStrip({ taskIds }: { taskIds: string[] }): ReactNode {
  const count = taskIds.length
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!count) setAsking(false)
  }, [count])
  // The confirm step appears from a click: keyboard users land on "Chamar" at once.
  useEffect(() => {
    if (asking) confirmRef.current?.focus()
  }, [asking])
  const go = async (): Promise<void> => {
    releaseHolds()
    setBusy(true)
    try {
      const r = await call('trainLeft', { taskIds })
      toast(r.failed ? L('ui.boardTrain.calledButSomeCouldNotBe', { called: r.called, failed: r.failed }) : L('ui.boardTrain.calledToCheck', { called: r.called }))
      setAsking(false)
    } catch (e) {
      toast(e instanceof Error ? e.message : L('ui.boardTrain.couldntCallThemTryAgain'))
      void loadTasks()
    } finally {
      setBusy(false)
    }
  }
  if (!count) return null
  return asking ? (
    <div className="bd-train-bar ask" role="group" aria-label={L('ui.boardTrain.confirmTheTrainLeft')}>
      <span>{L('ui.boardTrain.callTheDevsToCheckInProduction', { count })}</span>
      <span className="act">
        <button ref={confirmRef} className="bd-btn ink sm" disabled={busy} onClick={() => void go()}>{L('ui.boardTrain.call')}</button>
        <button className="bd-btn quiet sm" disabled={busy} onClick={() => setAsking(false)}>{L('ui.boardTrain.notNow')}</button>
      </span>
    </div>
  ) : (
    <div className="bd-train-bar">
      <span><b>{L('ui.boardTrain.countWaiting', { count })}</b></span>
      <button className="bd-btn ink sm" onClick={() => setAsking(true)}>{L('ui.boardTrain.theTrainLeft')}</button>
    </div>
  )
}
