// What opens over the board from a button: a small box beside it, or a sheet from the bottom on a phone. The menu, the
// pickers and the switcher are all one of these, so they close, trap the focus and give it back the same way.
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { L } from '../../../../shared/lang'
import { foldText } from '../WhoPicker'
import { Icon } from '../ui'
import { FlIcon } from './symbols'

const PHONE = '(max-width: 759.98px)'
const onPhone = (l: () => void): (() => void) => {
  const q = matchMedia(PHONE)
  q.addEventListener('change', l)
  return () => q.removeEventListener('change', l)
}
export const usePhone = (): boolean => useSyncExternalStore(onPhone, () => matchMedia(PHONE).matches)

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const open: object[] = [] // newest last: Esc and a press outside belong to the one on top

// Inside the window on top, if there is one: a window keeps the focus in itself, and would take it from outside.
const hostOf = (): Element => [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? document.body

interface Place { from?: Element | undefined; x?: number; y?: number }

// The box itself. `at`: where it goes on a wide screen; without one it is always a sheet.
function Box({ at, label, role, tall, onClose, children, onKeyDown }: { at?: Place; label: string; role: 'dialog' | 'menu'; tall?: boolean; onClose: () => void; children: ReactNode; onKeyDown?: (e: KeyboardEvent, box: HTMLElement) => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const [host] = useState(hostOf)
  const [me] = useState(() => ({}))
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const sheet = usePhone() || !at
  const close = useRef(onClose)
  close.current = onClose
  const from = at?.from

  useLayoutEffect(() => {
    const el = box.current
    if (sheet || !el) return
    const put = (): void => {
      const r = from?.isConnected ? from.getBoundingClientRect() : undefined
      const x = r?.left ?? at?.x ?? 0
      const under = (r?.bottom ?? at?.y ?? 0) + (r ? 6 : 0)
      const over = (r?.top ?? at?.y ?? 0) - (r ? 6 : 0)
      const h = el.scrollHeight + 2
      const [below, above] = [innerHeight - under - 10, over - 10]
      const up = h > below && above > below
      const room = Math.max(160, up ? above : below)
      setPos({ left: Math.max(10, Math.min(x, innerWidth - el.offsetWidth - 10)), top: up ? Math.max(10, over - Math.min(h, room)) : under, maxHeight: room })
    }
    put()
    const grew = new ResizeObserver(put)
    for (const c of el.children) grew.observe(c)
    addEventListener('resize', put)
    return () => {
      grew.disconnect()
      removeEventListener('resize', put)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, from, at?.x, at?.y])

  useEffect(() => {
    open.push(me)
    const back = document.activeElement as HTMLElement | null
    const el = box.current!
    const first = el.querySelector<HTMLElement>('[data-first]') ?? el.querySelector<HTMLElement>('[aria-checked="true"], [aria-current="true"]') ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el
    first.focus({ preventScroll: true })
    first.scrollIntoView?.({ block: 'nearest' })
    const away = (e: PointerEvent): void => {
      if (open.at(-1) !== me || el.contains(e.target as Node)) return
      // A window opened over it (a confirmation) is not outside.
      const over = (e.target as Element).closest?.('[aria-modal="true"]')
      if (over && !over.contains(el)) return
      // The press that closes it on its own button must not open it again.
      if (from?.contains(e.target as Node)) {
        const once = (c: Event): void => (c.stopPropagation(), c.preventDefault())
        addEventListener('click', once, { capture: true, once: true })
        setTimeout(() => removeEventListener('click', once, true), 600)
      }
      close.current()
    }
    addEventListener('pointerdown', away, true)
    return () => {
      removeEventListener('pointerdown', away, true)
      open.splice(open.indexOf(me), 1)
      const to = back?.isConnected && back !== document.body ? back : (from as HTMLElement | undefined)
      if (to?.isConnected && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) to.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const keys = (e: KeyboardEvent): void => {
    const el = box.current!
    e.stopPropagation()
    if (e.key === 'Escape') return void (e.preventDefault(), onClose())
    if (e.key === 'Tab') {
      if (role === 'menu') return void (e.preventDefault(), onClose())
      const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null)
      const inside = el.contains(document.activeElement)
      if (!all.length) return void e.preventDefault()
      if (!inside || document.activeElement === (e.shiftKey ? all[0] : all.at(-1)) || document.activeElement === el) (e.preventDefault(), (e.shiftKey ? all.at(-1) : all[0])!.focus())
      return
    }
    onKeyDown?.(e, el)
  }
  const body = (
    <div
      ref={box}
      className={`fl fl-pop ${sheet ? 'is-sheet' : ''} ${tall ? 'is-tall' : ''} ${role === 'menu' ? 'fl-menu' : ''}`}
      role={role}
      aria-label={label}
      tabIndex={-1}
      data-own-esc
      style={sheet ? undefined : (pos ?? { opacity: 0, left: 0, top: 0 })}
      onKeyDown={keys}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
  return createPortal(sheet ? <div className="fl fl-shade" onClick={(e) => e.stopPropagation()}>{body}</div> : body, host)
}

export function Pop({ from, label, onClose, children }: { from: Element; label: string; onClose: () => void; children: ReactNode }): ReactNode {
  return <Box at={{ from }} label={label} role="dialog" onClose={onClose}>{children}</Box>
}
// Always from the bottom, at any width. `tall`: most of the screen, for what is worked in rather than picked from.
export function Sheet({ label, onClose, children, tall }: { label: string; onClose: () => void; children: ReactNode; tall?: boolean }): ReactNode {
  return <Box label={label} role="dialog" tall={tall} onClose={onClose}>{children}</Box>
}

// ---------- the menu ----------

export interface MenuItem {
  key: string
  label: string
  note?: string
  icon?: ReactNode
  checked?: boolean
  danger?: boolean
  disabled?: string // why it can't be picked now, shown as the note
  run: (at: MenuAt) => void // `at`: where this menu was, for one that opens another in its place
}
export interface MenuAt {
  x: number
  y: number
  from?: Element // the button it came from: it opens over it when there is no room below, and gets the focus back
  title: string
  items: (MenuItem | 'line')[]
  search?: boolean // a field on top from 8 items on
}
export const menuFrom = (el: Element, title: string, items: MenuAt['items'], search?: boolean): MenuAt => {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.bottom + 6, from: el, title, items, ...(search ? { search } : {}) }
}

// Arrows, Home and End walk the buttons of a list.
export function arrowKeys(e: KeyboardEvent, box: HTMLElement): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const all = [...box.querySelectorAll<HTMLElement>('[data-row]')]
  const at = all.indexOf(document.activeElement as HTMLElement)
  if ((e.key === 'Home' || e.key === 'End') && at < 0) return // in the search field they move the cursor
  e.preventDefault()
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : at < 0 ? (e.key === 'ArrowDown' ? 0 : all.length - 1) : (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
  all[to]?.focus()
}

export function Menu({ at, onClose }: { at: MenuAt; onClose: () => void }): ReactNode {
  const [q, setQ] = useState('')
  const id = useId()
  const finds = !!at.search && at.items.length >= 8
  const words = foldText(q.trim())
  const items = words ? at.items.filter((i): i is MenuItem => i !== 'line' && foldText(`${i.label} ${i.note ?? ''}`).includes(words)) : at.items
  const pick = (i: MenuItem): void => {
    if (i.disabled) return
    onClose()
    i.run(at)
  }
  const first = items.find((i): i is MenuItem => i !== 'line' && !i.disabled)
  return (
    <Box at={at} label={at.title} role={finds ? 'dialog' : 'menu'} onClose={onClose} onKeyDown={arrowKeys}>
      <div className="fl-menu-in">
        <p className="fl-menu-h" id={id}>{at.title}</p>
        {finds && (
          <label className="fl-find">
            <Icon name="search" size={15} />
            <input data-first type="search" value={q} placeholder={L('ui.flow.common.search')} aria-label={L('ui.flow.common.search')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && first && (e.preventDefault(), pick(first))} />
          </label>
        )}
        <div className="fl-menu-l" role={finds ? 'menu' : 'none'} aria-labelledby={finds ? id : undefined}>
          {items.map((i, n) =>
            i === 'line' ? (
              <hr key={`line-${n}`} />
            ) : (
              <button key={i.key} type="button" data-row role={i.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={i.checked} aria-disabled={i.disabled ? true : undefined} className={i.danger ? 'is-danger' : undefined} onClick={() => pick(i)}>
                {i.icon && <span className="fl-menu-i">{i.icon}</span>}
                <span className="fl-menu-t">
                  <b>{i.label}</b>
                  {(i.disabled || i.note) && <small>{i.disabled || i.note}</small>}
                </span>
                {i.checked && <FlIcon name="check" size={16} />}
              </button>
            )
          )}
          {!items.length && <p className="fl-none">{L('ui.flow.common.nothingFound')}</p>}
        </div>
      </div>
    </Box>
  )
}

// One menu for the page, opened from anywhere: a card's ⋯, a right click, a key, or an item of another menu.
let shown: { at: MenuAt; n: number } | null = null
let count = 0
const hosts = new Set<() => void>()
const tell = (): void => hosts.forEach((l) => l())
export const openMenu = (at: MenuAt): void => ((shown = { at, n: ++count }), tell())
export function MenuHost(): ReactNode {
  const now = useSyncExternalStore((l) => (hosts.add(l), () => void hosts.delete(l)), () => shown)
  useEffect(() => () => void (shown = null), [])
  return now && <Menu key={now.n} at={now.at} onClose={() => ((shown = shown === now ? null : shown), tell())} />
}
