// Small pieces every screen of the board shares: buttons, chips, switches, fields, and what is shown while there is
// nothing to show.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { L } from '../../../../shared/lang'
import type { UsageWindow } from '../../../../shared/usage-actions'
import { Modal } from '../Modal'
import { FlIcon } from './symbols'

export { fit, Linked, Text } from './text'
export { arrowKeys, Menu, menuFrom, MenuHost, openMenu, Pop, Sheet, usePhone, type MenuAt, type MenuItem } from './Pop'

// ---------- buttons ----------

// `run` may give back what it waits for: until then the button says it is busy, and a second press does nothing.
export function Btn({ run, kind = 'plain', small, icon, label, disabled, first, menu, open, children }: { run: (el: HTMLButtonElement) => unknown; kind?: 'main' | 'plain' | 'quiet' | 'danger'; small?: boolean; icon?: ReactNode; label?: string; disabled?: boolean; first?: boolean; menu?: boolean; open?: boolean; children?: ReactNode }): ReactNode {
  const [busy, setBusy] = useState(false)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])
  const press = (el: HTMLButtonElement): void => {
    if (busy) return
    const job = run(el)
    if (!(job instanceof Promise)) return
    setBusy(true)
    void job.catch(() => {}).then(() => here.current && setBusy(false))
  }
  return (
    <button type="button" className={`fl-btn is-${kind} ${small ? 'is-small' : ''} ${children ? '' : 'is-icon'}`} aria-label={label} title={children ? undefined : label} aria-busy={busy || undefined} aria-haspopup={menu ? 'menu' : undefined} aria-expanded={menu ? !!open : undefined} disabled={disabled} data-first={first || undefined} onClick={(e) => (e.stopPropagation(), press(e.currentTarget))}>
      {busy ? <i className="fl-spin" /> : icon}
      {children && <span>{children}</span>}
    </button>
  )
}

// A filter, a fact, a choice. With `onClear`, a small ✕ takes it off.
export function Chip({ on, color, count, onClick, onClear, children }: { on?: boolean; color?: string; count?: number; onClick?: (el: Element) => void; onClear?: () => void; children: ReactNode }): ReactNode {
  const inside = (
    <>
      {color && <i className="fl-dot" />}
      <span>{children}</span>
      {count !== undefined && <b>{count}</b>}
    </>
  )
  return (
    <span className={`fl-chip ${on ? 'is-on' : ''} ${onClick ? 'is-button' : ''}`} style={color ? { ['--c' as string]: color } : undefined}>
      {onClick ? <button type="button" aria-pressed={on} onClick={(e) => onClick(e.currentTarget)}>{inside}</button> : <span className="fl-chip-in">{inside}</span>}
      {onClear && <button type="button" className="fl-chip-x" aria-label={L('ui.flow.common.takeOff')} onClick={onClear}><FlIcon name="x" size={13} /></button>}
    </span>
  )
}

export function Toggle({ on, label, note, disabled, onChange }: { on: boolean; label: string; note?: string; disabled?: boolean; onChange: (on: boolean) => void }): ReactNode {
  const id = useId()
  return (
    <button type="button" role="switch" aria-checked={on} aria-describedby={note ? id : undefined} aria-label={label} disabled={disabled} className="fl-toggle" onClick={() => onChange(!on)}>
      <span>
        <b>{label}</b>
        {note && <small id={id}>{note}</small>}
      </span>
      <i />
    </button>
  )
}

export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }): ReactNode {
  return (
    <div className="fl-seg" role="group" aria-label={label}>
      {options.map(([v, name]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => v !== value && onChange(v)}>{name}</button>)}
    </div>
  )
}

// `fresh`: how much of `done` is from today, marked at its end.
export function Bar({ done, total, fresh = 0, tone = 'ok' }: { done: number; total: number; fresh?: number; tone?: 'ok' | 'warn' }): ReactNode {
  return (
    <span className={`fl-bar is-${tone}`} role="img" aria-label={L('ui.flow.common.doneOf', { done, total })}>
      <i style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }}>{fresh > 0 && done > 0 && <em style={{ width: `${Math.min(100, (fresh / done) * 100)}%` }} />}</i>
    </span>
  )
}

// ---------- windows ----------

export function Dialog({ usage, title, onClose, children, foot, wide }: { usage: UsageWindow; title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }): ReactNode {
  return (
    <Modal usage={usage} title={title} onClose={onClose} className={`fl fl-dlg ${wide ? 'is-wide' : ''}`}>
      <div className="fl-dlg-in">{children}</div>
      {foot && <footer className="fl-dlg-f">{foot}</footer>}
    </Modal>
  )
}

// ---------- nothing to show ----------

export function Empty({ title, text, action }: { title: string; text?: string; action?: { label: string; run: () => void } }): ReactNode {
  return (
    <div className="fl-empty">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {action && <Btn kind="main" run={action.run}>{action.label}</Btn>}
    </div>
  )
}
export function Failed({ what, retry }: { what: string; retry: () => void }): ReactNode {
  return (
    <div className="fl-empty" role="alert">
      <h2>{what}</h2>
      <Btn kind="main" run={retry}>{L('ui.flow.common.tryAgain')}</Btn>
    </div>
  )
}
// Lines the size of what is coming, never a spinner alone.
export function Skeleton({ lines = 3 }: { lines?: number }): ReactNode {
  return (
    <div className="fl-skel" role="status" aria-label={L('ui.flow.common.loading')}>
      {Array.from({ length: lines }, (_, i) => <i key={i} />)}
    </div>
  )
}

// ---------- said aloud ----------

// One polite region for the page: moves, results of a search, anything the eyes see and a screen reader wouldn't.
let heard = ''
const ears = new Set<() => void>()
export function announce(text: string): void {
  heard = heard === text ? `${text}\u00a0` : text // the same words twice are said twice
  ears.forEach((l) => l())
}
export function Live(): ReactNode {
  const text = useSyncExternalStore((l) => (ears.add(l), () => void ears.delete(l)), () => heard)
  return <p className="sr-only" aria-live="polite">{text}</p>
}

// How wide a part of the page is: with the sidebar open the page is narrower than the window.
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => (typeof innerWidth === 'number' ? innerWidth : 1440))
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const saw = new ResizeObserver(() => setWidth(el.clientWidth))
    saw.observe(el)
    return () => saw.disconnect()
  }, [ref])
  return width
}
