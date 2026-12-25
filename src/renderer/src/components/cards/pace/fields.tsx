// The fields of the board's pace dialog.
import type { ReactNode } from 'react'
import type { Pace } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import { CqIcon } from '../ui'
import { nameOf } from './words'

export const PaceSwitch = ({ value, onPick }: { value: Pace; onPick: (p: Pace) => void }): ReactNode => (
  <span className="cq-seg cq-ps-seg" role="group" aria-label={L('ui.cards.pace.pace')}>
    {(['normal', 'fast'] as Pace[]).map((p) => <button key={p} type="button" className={`is-${p}`} aria-pressed={value === p} onClick={() => onPick(p)}>{nameOf(p)}</button>)}
  </span>
)

export const Check = ({ on, label, note, onPick }: { on: boolean; label: string; note?: string; onPick: (on: boolean) => void }): ReactNode => (
  <button type="button" className="cq-row cq-switch" role="switch" aria-checked={on} onClick={() => onPick(!on)}>
    <span><b>{label}</b>{note && <small>{note}</small>}</span>
    <i aria-hidden="true" />
  </button>
)

export const Pick = <T extends string | number>({ label, value, options, onPick, strong }: { label: string; value: T; options: [T, string][]; onPick: (v: T) => void; strong?: boolean }): ReactNode => (
  <span className={`cq-prop ${strong ? 'is-strong' : ''}`}>
    <span>{options.find(([v]) => v === value)?.[1] ?? value}</span>
    <CqIcon name="chev" size={13} />
    <select aria-label={label} value={value} onChange={(e) => onPick(options.find(([v]) => String(v) === e.target.value)![0])}>
      {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  </span>
)
