// Small pieces the board's screens share: icons, faces, the project label, the progress bar and the menu.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { L } from '../../../../shared/lang'
import type { Priority, Standing } from '../../../../shared/cards'
import { PersonAvatar } from '../PersonPicture'
import { AgentAvatar } from '../ui'
import { projectColor, standing, type Board, type CardView } from './model'
import type { CardsData } from './useCards'

const PATHS = {
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  x: <path d="m6 6 12 12M18 6 6 18" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 7.5V12l3 2" /></>,
  lock: <><rect x="5.5" y="10.5" width="13" height="9" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  split: <path d="M5 12h5c3 0 3-6 6-6h3M10 12c3 0 3 6 6 6h3" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  chev: <path d="m9 6 6 6-6 6" />,
  doc: <path d="M7 3.5h7l4 4V20.5H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zM14 3.5V8h4" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />,
  image: <><rect x="4" y="4.5" width="16" height="15" rx="2.5" /><circle cx="9" cy="9.5" r="1.5" /><path d="m4.5 17 4.5-4 3 2.5 3.5-3.5 4 4" /></>,
  table: <><rect x="4" y="4.5" width="16" height="15" rx="2.5" /><path d="M4 10h16M4 14.5h16M10 4.5v15" /></>,
  page: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 9.5h17M7 7.3h.01" /></>,
  dots: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  repeat: <path d="M17 3.5 20 7l-3 3M4 12v-1a4 4 0 0 1 4-4h12M7 20.5 4 17l3-3M20 12v1a4 4 0 0 1-4 4H4" />
}
export type CqIconName = keyof typeof PATHS
export const CqIcon = ({ name, size = 16 }: { name: CqIconName; size?: number }): ReactNode => (
  <svg className="cq-i" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    {PATHS[name]}
  </svg>
)

export function Face({ id, data, size = 24, busy }: { id: string | undefined; data: CardsData; size?: number; busy?: boolean }): ReactNode {
  if (!id) return <span className="cq-face cq-none" style={{ width: size, height: size }} title={L('ui.cards.noOwner')} />
  const agent = data.agents.get(id)
  return (
    <span className="cq-face" style={{ width: size, height: size }} title={data.name(id)}>
      {agent ? <AgentAvatar agent={agent} size={size} busy={busy} /> : <PersonAvatar id={id} initials={data.initialsOf(id)} size={size} />}
    </span>
  )
}

export function ProjectLabel({ epicId, data }: { epicId: string | undefined; data: CardsData }): ReactNode {
  const epic = data.epics.find((e) => e.id === epicId)
  return epic ? (
    <span className="cq-label" style={{ ['--l' as string]: projectColor(epic.id) }}>
      <i />
      <span>{epic.title}</span>
    </span>
  ) : null
}

const BAR: Standing[] = ['done', 'check', 'doing', 'you', 'wait', 'later', 'todo']
export function Bar({ b, v }: { b: Board; v: Pick<CardView, 'tasks'> }): ReactNode {
  const at = v.tasks.map((t) => standing(b, t)).sort((x, y) => BAR.indexOf(x) - BAR.indexOf(y))
  return (
    <span className="cq-bar" role="img" aria-label={L('ui.cards.readyOf', { done: at.filter((s) => s === 'done').length, total: at.length })}>
      {at.map((s, i) => <i key={i} className={`is-${s}`} />)}
    </span>
  )
}

// A text field as tall as what is written in it.
export function fit(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  if (el.scrollHeight) el.style.height = `${el.scrollHeight + 1}px` // scrollHeight is rounded: a fraction short shows a scrollbar. 0: not on screen
}

// ---------- the menu ----------

export interface MenuItem {
  key: string
  label: string
  note?: string
  icon?: ReactNode
  checked?: boolean
  run: () => void
}
export interface MenuAt {
  x: number
  y: number
  title: string
  items: MenuItem[]
}
export const menuFrom = (el: Element, title: string, items: MenuItem[]): MenuAt => {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.bottom + 6, title, items }
}

export function Menu({ at, onClose }: { at: MenuAt; onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: at.x, top: at.y })
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const el = ref.current!
    setPos({ left: Math.max(8, Math.min(at.x, innerWidth - el.offsetWidth - 8)), top: at.y + el.offsetHeight > innerHeight - 8 ? Math.max(8, innerHeight - el.offsetHeight - 8) : at.y })
  }, [at])
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    ;(ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? ref.current?.querySelector('button'))?.focus({ preventScroll: true })
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    addEventListener('pointerdown', away, true)
    return () => {
      removeEventListener('pointerdown', away, true)
      if (back?.isConnected) back.focus({ preventScroll: true })
    }
  }, [at])
  return createPortal(
    <div
      ref={ref}
      className="cq cq-menu"
      role="menu"
      aria-label={at.title}
      data-own-esc
      style={pos}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' || e.key === 'Tab') return void (e.preventDefault(), onClose())
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const all = [...ref.current!.querySelectorAll('button')]
        const i = all.indexOf(document.activeElement as HTMLButtonElement)
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
      }}
    >
      <p>{at.title}</p>
      {at.items.map((it) => (
        <button
          key={it.key}
          type="button"
          role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={it.checked}
          onClick={() => {
            onClose()
            it.run()
          }}
        >
          {it.icon}
          <span className="cq-menu-t">
            <b>{it.label}</b>
            {it.note && <small>{it.note}</small>}
          </span>
          {it.checked && <CqIcon name="check" />}
        </button>
      ))}
    </div>,
    document.body
  )
}

// ---------- priority ----------

export const PRIORITY_NAMES = (): string[] => [L('ui.cards.urgent'), L('ui.cards.high'), L('ui.cards.normal'), L('ui.cards.low')]

export const PriorityIcon = ({ p }: { p: Priority }): ReactNode =>
  p === 0 ? (
    <svg className="cq-pi" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="1" width="14" height="14" rx="4.5" fill="currentColor" />
      <path d="M8 4.3v4.2M8 11.5v.1" className="cq-pi-x" />
    </svg>
  ) : (
    <svg className="cq-pi" viewBox="0 0 16 16" aria-hidden="true">
      {[0, 1, 2].map((i) => <rect key={i} x={1.5 + i * 5} y={10 - i * 4} width="3" height={4 + i * 4} rx="1.2" fill="currentColor" opacity={i < 4 - p ? 1 : 0.25} />)}
    </svg>
  )

export function PriorityMenu({ value, onPick, title, className = '', notes: say }: { value: Priority; onPick: (p: Priority) => void; title: string; className?: string; notes?: string[] }): ReactNode {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const names = PRIORITY_NAMES()
  const notes = say ?? [L('ui.cards.urgentNote'), L('ui.cards.highNote'), L('ui.cards.normalNote'), L('ui.cards.lowNote')]
  const items: MenuItem[] = names.map((label, i) => ({ key: String(i), label, note: notes[i]!, checked: i === value, icon: <span className={`cq-pri is-p${i}`}><PriorityIcon p={i as Priority} /></span>, run: () => onPick(i as Priority) }))
  return (
    <>
      <button
        type="button"
        className={`cq-pri is-p${value} ${className}`}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        title={L('ui.cards.priorityName', { name: names[value]! })}
        aria-label={L('ui.cards.priorityChange', { name: names[value]! })}
        onClick={(e) => (e.stopPropagation(), setMenu(menu ? null : menuFrom(e.currentTarget, title, items)))}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <PriorityIcon p={value} />
        <span>{names[value]}</span>
      </button>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </>
  )
}
