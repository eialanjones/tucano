// Whether the agent may also call people: one switch under "Answer calls", with the risk said beside it.
import type { ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { confirmDialog } from './Dialogs'
import { Toggle } from './Pages'
import { Icon } from './ui'

export function CallsOut({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }): ReactNode {
  const change = async (next: boolean): Promise<void> => {
    const ok = !next || (await confirmDialog({ title: L('ui.calls.out.confirmTitle'), body: L('ui.calls.out.confirmBody'), confirm: L('ui.calls.out.confirm') }))
    if (ok) onChange(next)
  }
  return (
    <div className="key-row" role="group" aria-labelledby="wa-calls-out">
      <div className="grow">
        <strong id="wa-calls-out">{L('ui.calls.out.title')}</strong>
        <p className="muted small">{L('ui.calls.out.text')}</p>
        <p className="muted small wa-calls__risk">
          <Icon name="shield" size={13} />
          <span>{L('ui.calls.out.risk')}</span>
        </p>
      </div>
      <Toggle label={L('ui.calls.out.title')} on={on} onChange={(v) => void change(v)} />
    </div>
  )
}
