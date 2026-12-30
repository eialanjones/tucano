// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Dialog, Skeleton } from '../ui'
import type { NewCardProps } from '../props'

export function NewCard({ onClose }: NewCardProps): ReactNode {
  return (
    <Dialog usage="flow_card_new" title={L('ui.flow.board.newCard')} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
