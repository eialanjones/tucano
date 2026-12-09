// Small pieces the Avisos screens share: a row that opens in place, a choice of a few words, and the
// loading and error faces.
import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { Icon } from '../ui'

// A row that opens what is under it, in place (same look as the other settings rows).
export function Fold({ label, sub, value, children }: { label: string; sub?: string; value?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <details className="lrow-fold att-fold">
      <summary className="lrow">
        <span className="lrow__label">
          <span className="lrow__name">{label}</span>
          {sub && <span className="lrow__sub">{sub}</span>}
        </span>
        <span className="lrow__ctl lrow__value">
          {value} <Icon name="chevron" size={13} />
        </span>
      </summary>
      <div className="lrow-fold__body att-fold__body">{children}</div>
    </details>
  )
}

// A line inside an opened row: the words at the left, the control at the right.
export function Line({ label, sub, children }: { label: string; sub?: string; children?: ReactNode }): ReactNode {
  return (
    <div className="att-line">
      <div className="att-line__text">
        <div>{label}</div>
        {sub && <div className="att-line__sub">{sub}</div>}
      </div>
      {children !== undefined && <div className="att-line__ctl">{children}</div>}
    </div>
  )
}

export interface SegOption<T extends string> {
  value: T
  label: string
}

// A choice of a few words, one pressed. Same buttons as the app's other segmented choices. Like a radio group:
// Tab lands on the pressed one only, and the arrow keys move the choice (and the focus) along.
export function Seg<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: SegOption<T>[]; onChange: (v: T) => void; disabled?: boolean }): ReactNode {
  const stop = options.some((o) => o.value === value) ? value : options[0]?.value
  const arrow = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    const from = options.findIndex((o) => o.value === value)
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
    const at = (from + step + options.length) % options.length
    const next = options[at]
    if (!next) return
    e.preventDefault()
    if (next.value !== value) onChange(next.value)
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[at]?.focus()
  }
  return (
    <div className="segmented" role="radiogroup" aria-label={label} onKeyDown={arrow}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" tabIndex={o.value === stop ? 0 : -1} aria-checked={value === o.value} className={value === o.value ? 'is-active' : ''} disabled={disabled} onClick={() => value !== o.value && onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

// A checkbox with its words, for a list where several can be on.
export function Check({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }): ReactNode {
  const id = useId()
  return (
    <label className="att-check" htmlFor={id}>
      <input id={id} type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

// Grey bars where the settings will be, so the card has its shape before the numbers arrive.
export function AttentionSkeleton(): ReactNode {
  return (
    <div className="att" aria-busy="true" aria-label={L('Carregando seus avisos', 'Loading your notices')}>
      <div className="att-skel att-skel--title" />
      <div className="att-presets">
        {[0, 1, 2].map((i) => (
          <div key={i} className="att-skel att-skel--card" />
        ))}
      </div>
      <div className="att-skel att-skel--line" />
      <div className="att-skel att-skel--row" />
      <div className="att-skel att-skel--row" />
      <div className="att-skel att-skel--row" />
    </div>
  )
}

export function AttentionError({ onRetry }: { onRetry: () => void }): ReactNode {
  return (
    <div className="att att-error" role="alert">
      <p>{L('Não consegui ler seus avisos.', "I couldn't read your notices.")}</p>
      <button className="btn btn--sm" onClick={onRetry}>
        {L('Tentar de novo', 'Try again')}
      </button>
    </div>
  )
}
