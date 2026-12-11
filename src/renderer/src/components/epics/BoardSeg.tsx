// "Tarefas | Épicos": the way into goals and epics, always there on the board, so the feature is easy to find.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { navigate } from '../../store'

export function BoardSeg({ mode }: { mode: 'tasks' | 'epics' }): ReactNode {
  return (
    <div className="bd-seg" role="group" aria-label={L('ui.epics.boardSeg.view')}>
      <button aria-pressed={mode === 'tasks'} onClick={() => navigate({ kind: 'board' })}>{L('ui.epics.boardSeg.tasks')}</button>
      <button aria-pressed={mode === 'epics'} onClick={() => navigate({ kind: 'board', tab: 'epics' })}>{L('ui.epics.boardSeg.epics')}</button>
    </div>
  )
}
