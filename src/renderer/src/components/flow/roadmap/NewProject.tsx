// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Dialog, Skeleton } from '../ui'
import type { NewProjectProps } from '../props'

export function NewProject({ onClose }: NewProjectProps): ReactNode {
  return (
    <Dialog usage="flow_project_new" title={L('ui.flow.board.newProject')} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
