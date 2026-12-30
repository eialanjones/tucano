// Small pieces the parts of the card's window share: a part with its title, long text that folds, text that turns into a
// field when pressed, and the short light on what someone else just changed.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { hasKept } from '../text'
import { Linked, Text } from '../ui'
import { lastEdit, type Cx } from './cx'

export function Part({ title, count, side, empty, className, children }: { title: string; count?: ReactNode; side?: ReactNode; empty?: boolean; className?: string; children: ReactNode }): ReactNode {
  return (
    <section className={`fl-cx-part ${empty ? 'is-empty' : ''} ${className ?? ''}`} aria-label={title}>
      {!empty && (
        <header className="fl-cx-part-h">
          <h3>{title}</h3>
          {count}
          <span className="fl-gap" />
          {side}
        </header>
      )}
      {children}
    </section>
  )
}

// Text far taller than the rest folds, so what comes after it is still in reach.
export function Clamp({ max = 264, children }: { max?: number; children: ReactNode }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const el = box.current?.firstElementChild
    if (!el) return
    const see = (): void => setLong(el.scrollHeight > max * 1.3) // folding away two lines would hide more than it saves
    see()
    const saw = new ResizeObserver(see)
    saw.observe(el)
    return () => saw.disconnect()
  }, [max])
  const shut = long && !open
  return (
    <>
      <div ref={box} className={`fl-cx-clamp ${shut ? 'is-shut' : ''}`} style={shut ? { maxHeight: max } : undefined}><div>{children}</div></div>
      {long && <button type="button" className="fl-link" aria-expanded={open} onClick={(e) => (e.stopPropagation(), setOpen(!open))}>{open ? L('ui.flow.card.showLess') : L('ui.flow.card.showAll')}</button>}
    </>
  )
}

// Done with a field from the keyboard: what was written is kept, and the focus stays in the window. A second Esc closes it.
const leave = (e: KeyboardEvent): void => {
  e.preventDefault()
  e.stopPropagation()
  const field = e.target as HTMLElement
  field.closest<HTMLElement>('.fl-cx')?.focus({ preventScroll: true })
  field.blur()
}

// One line of meaning in a field that wraps: Enter saves, and a pasted line break becomes a space.
export function LineText({ value, label, max, keep, by, className, onSave }: { value: string; label: string; max: number; keep: string; by?: string; className?: string; onSave: (v: string) => unknown }): ReactNode {
  return (
    <div className={className} data-own-esc onKeyDownCapture={(e) => (e.key === 'Enter' || e.key === 'Escape') && !e.nativeEvent.isComposing && e.target instanceof HTMLTextAreaElement && leave(e)}>
      <Text multi required value={value} label={label} max={max} keep={keep} by={by} onSave={(v) => {
        const line = v.replace(/\s+/g, ' ').trim()
        return line === value ? undefined : onSave(line)
      }} />
    </div>
  )
}

// Read as text, with its links; pressed, it becomes a field. It stays a field until what was written is kept, and is one
// from the start when words were left in it.
export function Prose({ value, label, placeholder, max, keep, by, edits, onSave }: { value: string; label: string; placeholder: string; max: number; keep: string; by?: string; edits: boolean; onSave: (v: string, base: string) => Promise<unknown> }): ReactNode {
  const [given] = useState(() => edits && hasKept(keep, value))
  const [editing, setEditing] = useState(given)
  const open = useRef(given) // there are words in it that aren't saved
  const pressed = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  const again = useRef<HTMLButtonElement>(null)
  const saving = useRef(false)
  const wrote = useRef(false)
  useEffect(() => {
    // Saved from the keyboard: the focus stays here instead of falling out of the window.
    if (!editing) return void (wrote.current && !!document.activeElement?.matches('body, .fl-cx') && again.current?.focus({ preventScroll: true }))
    wrote.current = true
    const field = box.current?.querySelector('textarea')
    if (!field || !pressed.current) return // given back, it doesn't pull the page to it
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }, [editing])
  const edit = (): void => {
    pressed.current = true
    setEditing(true)
  }
  if (editing)
    return (
      <div ref={box} className="fl-cx-prose is-on" data-own-esc onKeyDown={(e) => e.key === 'Escape' && leave(e)} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && !saving.current && !open.current && setEditing(false)}>
        <Text multi value={value} label={label} max={max} keep={keep} by={by} placeholder={placeholder} onDraft={(v) => void (open.current = v !== null)} onSave={async (v, base) => {
          saving.current = true
          const done = await onSave(v, base)
          saving.current = false
          if (done) setEditing(false)
          return done
        }} />
      </div>
    )
  if (!value) return edits ? <button type="button" className="fl-cx-prose-add" onClick={edit}>{placeholder}</button> : null
  // Selecting a piece of it, or following a link in it, isn't asking to write.
  const press = (e: MouseEvent): void => {
    if (edits && !(e.target as Element).closest('a, button') && !getSelection()?.toString()) edit()
  }
  return (
    <div ref={box} className={`fl-cx-prose ${edits ? 'is-pressed' : ''}`} onClick={press}>
      <Clamp><p className="fl-text-ro"><Linked text={value} /></p></Clamp>
      {edits && <button ref={again} type="button" className="fl-cx-pen fl-link" aria-label={L('ui.flow.card.editWhat', { what: label })} onClick={edit}>{L('ui.flow.common.edit')}</button>}
    </div>
  )
}

// A value someone else changed while the card is open lights up for a moment. What the reader changes doesn't: they saw it.
export function Fresh({ x, of, children }: { x: Cx; of: unknown; children: ReactNode }): ReactNode {
  const el = useRef<HTMLSpanElement>(null)
  const top = lastEdit(x)
  const now = { of: JSON.stringify(of), event: top?.id }
  const was = useRef(now)
  useEffect(() => {
    const had = was.current
    was.current = now
    if (had.of === now.of || !had.event || had.event === now.event || !top || x.who(top.by).me) return
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.current?.animate([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }], { duration: 900, easing: 'ease-out' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now.of, now.event])
  return <span ref={el} className="fl-cx-fresh">{children}</span>
}

// What was being written stays when the window closes, until it is sent.
const drafts = new Map<string, string>()
export function useDraft(key: string): [string, (v: string) => void] {
  const [text, setText] = useState(() => drafts.get(key) ?? '')
  return [text, (v) => (v ? drafts.set(key, v) : drafts.delete(key), setText(v))]
}
