// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Menu, menuFrom } from '../ui'
import type { StageMenuProps } from '../props'

export function StageMenu({ stage, from, onEdit, onClose }: StageMenuProps): ReactNode {
  return <Menu at={menuFrom(from, stage.name, [{ key: 'edit', label: L('ui.flow.board.customize'), run: onEdit }])} onClose={onClose} />
}
