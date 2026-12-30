// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { useCard } from '../../../store/flow'
import { Dialog, Skeleton } from '../ui'
import type { CardWindowProps } from '../props'

export function CardWindow({ cardId, view, onClose }: CardWindowProps): ReactNode {
  const { card } = useCard(cardId)
  return (
    <Dialog usage="flow_card" title={card?.tile.title ?? view?.tiles.find((t) => t.id === cardId)?.title ?? L('ui.flow.common.loading')} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
