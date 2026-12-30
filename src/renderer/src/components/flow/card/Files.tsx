// What was handed in with a subtask. The app's own viewer opens beside the page, behind this window: here a file is saved.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowStepView } from '../../../../../shared/flow/view'
import { saveArtifact } from '../../../store'
import { Icon } from '../../ui'

export function Files({ files }: { files: FlowStepView['files'] }): ReactNode {
  if (!files?.length) return null
  return (
    <div className="fl-docs is-compact">
      <ul>{files.map((f) => <li key={f.id}><button type="button" className="fl-doc" aria-label={L('ui.flow.step.saveFile', { name: f.name })} onClick={() => saveArtifact(f)}><span className="fl-doc-i"><Icon name="doc" size={14} /></span><span className="fl-doc-t"><b>{f.name}</b></span></button></li>)}</ul>
    </div>
  )
}
