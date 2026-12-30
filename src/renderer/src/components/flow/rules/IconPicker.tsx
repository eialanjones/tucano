// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { COLORS, Glyph, SYMBOLS, symbolName } from '../symbols'
import { Menu, menuFrom } from '../ui'
import type { IconPickerProps } from '../props'

export function IconPicker({ from, onPick, onClose }: IconPickerProps): ReactNode {
  return <Menu at={menuFrom(from, L('ui.flow.board.icon'), Object.keys(SYMBOLS).map((v) => ({ key: v, label: symbolName(v), icon: <Glyph icon={{ k: 'sym', v, c: COLORS[4] }} />, run: () => onPick({ k: 'sym', v, c: COLORS[4] }) })), true)} onClose={onClose} />
}
