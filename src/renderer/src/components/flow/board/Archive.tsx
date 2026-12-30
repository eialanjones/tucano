// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Dialog, Skeleton } from '../ui'
import type { ArchiveProps } from '../props'

export function Archive({ view, onClose }: ArchiveProps): ReactNode {
  return (
    <Dialog usage="flow_archive" title={L('ui.flow.board.archivedCards', { n: view.away })} onClose={onClose}>
      <Skeleton />
    </Dialog>
  )
}
