// Not written yet: a small stand-in with the final props, so the page around it works.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Icon } from '../../ui'
import { Btn } from '../ui'
import { PaceDialog } from './PaceDialog'
import type { PaceButtonProps } from '../props'

export function PaceButton({ view }: PaceButtonProps): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Btn kind="quiet" icon={<Icon name="clock" size={18} />} label={L('ui.flow.board.pace')} run={() => setOpen(true)} />
      {open && <PaceDialog view={view} onClose={() => setOpen(false)} />}
    </>
  )
}
