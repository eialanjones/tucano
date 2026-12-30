// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { Btn, Skeleton } from '../ui'
import type { RulesPanelProps } from '../props'

export function RulesPanel({ onClose }: RulesPanelProps): ReactNode {
  return (
    <aside className="fl-panel" aria-label={L('ui.flow.board.customize')}>
      <header><h2>{L('ui.flow.board.customize')}</h2><Btn small run={onClose}>{L('ui.flow.common.done')}</Btn></header>
      <Skeleton />
    </aside>
  )
}
