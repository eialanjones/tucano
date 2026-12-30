// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Dialog, Skeleton } from '../ui'
import type { PaceDialogProps } from '../props'

export function PaceDialog({ onClose }: PaceDialogProps): ReactNode {
  return (
    <Dialog usage="flow_pace" title={L('ui.flow.board.pace')} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
