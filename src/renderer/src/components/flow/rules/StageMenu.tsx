// The ⋯ of a stage, on the board.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { useNow } from '../../../store/flow'
import type { StageMenuProps } from '../props'
import { Menu, menuFrom } from '../ui'
import { saveRule } from './save'
import { useAftermath } from './saver'
import { nameNext, stageMenu, type Save } from './stageOps'

export function StageMenu({ view, stage, from, onRename, onEdit, onClose }: StageMenuProps): ReactNode {
  const now = useNow()
  const after = useAftermath(view.board.id)
  // Refused, it is a notice: this menu is gone by then.
  const save: Save = async (_key, send, to, o) => {
    const out = await saveRule(view, send, to, o)
    after(out)
    return out
  }
  const items = stageMenu(view, save, stage, now, {
    rename: onRename,
    edit: onEdit,
    // Personalizar opens on this one, and from there goes to the new one.
    made: (id) => (nameNext(id), onEdit())
  })
  const [at] = useState(() => menuFrom(from, L('ui.flow.board.stageOptions', { stage: stage.name }), []))
  return <Menu at={{ ...at, items }} onClose={onClose} />
}
