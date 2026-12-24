// The button that ends a guided task, with a note only for who wants to write one.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { getState, toast } from '../../store'
import { useAsker, usePersonTask } from '../PersonTask'
import { fit } from './ui'
import { finishedWords, handedTasks, useAgentWaits } from './guide'

export function GuideFinish({ t, primary, onStart, onDone, onFail, id }: { t: Task; primary: boolean; onStart?: () => void; onDone?: () => void; onFail?: () => void; id?: string }): ReactNode {
  const { busy, run } = usePersonTask(t)
  const { name } = useAsker(t)
  const waits = useAgentWaits(t)
  const [noting, setNoting] = useState(false)
  const [note, setNote] = useState('')
  const finish = (): void => {
    onStart?.()
    const go = async (): Promise<void> => {
      const workId = getState().tasks?.find((x) => x.blockedBy === t.id && x.state !== 'done')?.id
      const { told } = await call('finishGuide', { taskId: t.id, ...(note.trim() ? { note: note.trim() } : {}) })
      handedTasks.set(t.id, { told, ...(workId ? { workId } : {}) })
      toast(finishedWords(told, name))
    }
    void run(go, undefined, L('ui.personGuide.couldntFinish')).then((ok) => (ok ? onDone?.() : onFail?.()))
  }
  return (
    <div className="cq-guide-finish">
      {noting && (
        <label className="cq-guide-note">
          <span>{L('ui.personGuide.noteLabel', { name })}</span>
          <textarea rows={2} autoFocus value={note} maxLength={1000} placeholder={L('ui.personGuide.notePlaceholder')} onChange={(e) => (setNote(e.target.value), fit(e.currentTarget))} />
        </label>
      )}
      <button id={id} type="button" className={`cq-btn cq-guide-go ${primary ? 'is-ink' : ''}`} disabled={busy} aria-busy={busy} onClick={finish}>
        {busy ? L('ui.personGuide.finishing') : waits ? L('ui.personGuide.giveBack', { name }) : L('ui.personGuide.finish')}
      </button>
      {!noting && <button type="button" className="cq-link" onClick={() => setNoting(true)}>{L('ui.personGuide.addNote')}</button>}
    </div>
  )
}
