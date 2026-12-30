// The pieces the panels of Personalizar are made of.
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowDone } from '../../../../../shared/flow/view'
import { Icon } from '../../ui'
import { COLORS, FlIcon } from '../symbols'
import { Btn, Pop, Text } from '../ui'
import { MAX_NAME } from './save'
import { Err, useRules } from './saver'

// A group with its name, and at most one sentence about it.
export function Group({ title, note, children, action }: { title?: string; note?: string; children: ReactNode; action?: ReactNode }): ReactNode {
  const id = useId()
  return (
    <section className="fl-r-group" aria-labelledby={title ? id : undefined}>
      {title && <header><h3 id={id}>{title}</h3>{action}</header>}
      {children}
      {note && <p className="fl-hint">{note}</p>}
    </section>
  )
}

// Rules that are rarely touched: closed, it still says what they are now.
export function Fold({ title, now, on, children }: { title: string; now: string; on?: boolean; children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <section className={`fl-r-fold ${open ? 'is-open' : ''}`}>
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <span><b>{title}</b>{!open && <small className={on ? 'is-set' : undefined}>{now}</small>}</span>
        <FlIcon name="down" size={17} />
      </button>
      {open && <div id={id} className="fl-r-fold-in">{children}</div>}
    </section>
  )
}

export const Labelled = ({ label, note, children }: { label: string; note?: string; children: ReactNode }): ReactNode => (
  <div className="fl-field fl-r-field"><span className="fl-r-label" aria-hidden="true">{label}</span>{children}{note && <p className="fl-hint">{note}</p>}</div>
)

// Words that save by themselves. Once they are back to what is saved, the reason they were refused goes too.
export function Words({ of, ...text }: { of: string } & ComponentProps<typeof Text>): ReactNode {
  const { view, forget } = useRules()
  return <Text keep={`rules:${view.board.id}:${of}`} {...text} onDraft={(v) => v === null && forget(of)} />
}

// A number with − and +. Several quick presses are one change: every change of the rules is told to the agents again.
const WAIT_MS = 600
export function Stepper({ value, label, note, none, max = 999, onSave }: { value: number; label: string; note?: string; none: string; max?: number; onSave: (n: number) => unknown }): ReactNode {
  const [draft, setDraft] = useState<number | null>(null)
  const now = useRef({ draft, onSave, value })
  now.current = { ...now.current, onSave, value }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const id = useId()
  const flush = (): void => {
    clearTimeout(timer.current)
    const { draft: d, value: v } = now.current
    now.current.draft = null
    if (d === null) return
    if (d !== v) now.current.onSave(d)
    setDraft(null)
  }
  const put = (n: number): void => {
    const to = Math.max(0, Math.min(max, n))
    now.current.draft = to
    setDraft(to)
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, WAIT_MS)
  }
  useEffect(() => () => flush(), []) // eslint-disable-line react-hooks/exhaustive-deps
  const n = draft ?? value
  return (
    <div className="fl-r-num">
      <span><b id={id}>{label}</b>{note && <small>{note}</small>}</span>
      <div role="group" aria-labelledby={id} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && flush()}>
        <button type="button" aria-label={L('ui.flow.rules.less', { what: label })} disabled={!n} onClick={() => put(n - 1)}>−</button>
        <input inputMode="numeric" aria-label={label} value={n || ''} placeholder={none} maxLength={3} onFocus={(e) => e.currentTarget.select()} onChange={(e) => put(Number(e.target.value.replace(/\D/g, '')) || 0)} onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') (e.preventDefault(), put(n + (e.key === 'ArrowUp' ? 1 : -1)))
          else if (e.key === 'Enter') flush()
        }} />
        <button type="button" aria-label={L('ui.flow.rules.more', { what: label })} onClick={() => put(n + 1)}>+</button>
      </div>
    </div>
  )
}

const COLOR_NAMES = ['ui.flow.rules.orange', 'ui.flow.rules.red', 'ui.flow.rules.pink', 'ui.flow.rules.purple', 'ui.flow.rules.blue', 'ui.flow.rules.teal', 'ui.flow.rules.green', 'ui.flow.rules.mustard', 'ui.flow.rules.brown', 'ui.flow.rules.grey']
export function Swatches({ value, onPick }: { value: string | undefined; onPick: (color: string) => void }): ReactNode {
  const any = useRef<HTMLInputElement>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  // React hears every move inside the system's picker; only the color it closes with is one to keep.
  useEffect(() => {
    const el = any.current
    const chosen = (): void => pick.current(el!.value)
    el?.addEventListener('change', chosen)
    return () => el?.removeEventListener('change', chosen)
  }, [])
  const own = !!value && !COLORS.some((c) => c === value)
  return (
    <div className="fl-swatches" role="group" aria-label={L('ui.flow.rules.color')}>
      {COLORS.map((c, i) => <button key={c} type="button" style={{ ['--c' as string]: c }} aria-label={L(COLOR_NAMES[i]!)} title={L(COLOR_NAMES[i]!)} aria-pressed={c === value} onClick={() => c !== value && onPick(c)}>{c === value && <FlIcon name="check" size={15} />}</button>)}
      <label className={`fl-anycolor ${own ? 'is-on' : ''}`} style={own ? { ['--c' as string]: value } : undefined} title={L('ui.flow.rules.otherColor')}>
        <FlIcon name={own ? 'check' : 'plus'} size={15} />
        <input ref={any} type="color" aria-label={L('ui.flow.rules.otherColor')} defaultValue={value ?? COLORS[4]} key={value} />
      </label>
    </div>
  )
}
// What wears a color, pressed to change it.
export function ColorButton({ value, label, children, onPick }: { value: string; label: string; children: ReactNode; onPick: (color: string) => void }): ReactNode {
  const [from, setFrom] = useState<Element | null>(null)
  return (
    <>
      <button type="button" className="fl-r-mark" aria-haspopup="dialog" aria-expanded={!!from} aria-label={label} title={label} onClick={(e) => setFrom(e.currentTarget)}>{children}<FlIcon name="down" size={12} /></button>
      {from && <Pop from={from} label={label} onClose={() => setFrom(null)}><div className="fl-r-pop"><p className="fl-menu-h">{label}</p><Swatches value={value} onPick={(c) => (onPick(c), setFrom(null))} /></div></Pop>}
    </>
  )
}

// One more of something: a button that becomes its name.
export function AddNamed({ label, placeholder, k, main, onAdd }: { label: string; placeholder: string; k: string; main?: boolean; onAdd: (name: string) => Promise<FlowDone | undefined> }): ReactNode {
  const [name, setName] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const writing = name !== null
  useEffect(() => {
    if (writing) (field.current?.focus({ preventScroll: true }), field.current?.scrollIntoView({ block: 'nearest' }))
  }, [writing])
  const { forget } = useRules()
  const close = (): void => (forget(k), setName(null), void requestAnimationFrame(() => box.current?.querySelector('button')?.focus({ preventScroll: true })))
  const make = async (): Promise<void> => {
    const words = name?.trim()
    if (!words || busy.current) return
    busy.current = true
    const out = await onAdd(words)
    busy.current = false
    if (out) setName(null) // refused, what was typed stays
  }
  return (
    <div className="fl-r-add" ref={box}>
      {!writing ? <Btn kind={main ? 'plain' : 'quiet'} icon={<FlIcon name="plus" size={17} />} run={() => setName('')}>{label}</Btn> : (
        <form onSubmit={(e) => (e.preventDefault(), void make())} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), close())}>
          <input ref={field} className="fl-text" value={name} maxLength={MAX_NAME} placeholder={placeholder} aria-label={placeholder} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          <span className="fl-row"><Btn kind="main" small disabled={!name.trim()} run={make}>{L('ui.flow.rules.create')}</Btn><Btn kind="quiet" small run={close}>{L('ui.flow.common.cancel')}</Btn></span>
        </form>
      )}
      <Err of={k} />
    </div>
  )
}

// A line of a list that opens in its place, one at a time.
export function Item({ icon, name, side, open, onOpen, children, id }: { icon: ReactNode; name: string; side?: string; open: boolean; onOpen: () => void; children: ReactNode; id: string }): ReactNode {
  const box = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [open])
  return (
    <li ref={box} className={`fl-r-item ${open ? 'is-open' : ''}`} data-item={id}>
      <button type="button" className="fl-r-row" aria-expanded={open} onClick={onOpen}>
        {icon}<b>{name}</b>{side && <small>{side}</small>}<FlIcon name="down" size={16} />
      </button>
      {open && <div className="fl-r-item-in">{children}</div>}
    </li>
  )
}
export const Bin = ({ label, run }: { label: string; run: () => unknown }): ReactNode => <Btn kind="danger" small icon={<Icon name="trash" size={16} />} run={run}>{label}</Btn>
