// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Dialog, Skeleton } from '../ui'
import type { BoardDialogProps } from '../props'

export function BoardDialog({ board, onClose }: BoardDialogProps): ReactNode {
  return (
    <Dialog usage="flow_board" title={board ? L('ui.flow.board.editBoard') : L('ui.flow.board.newBoard')} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
