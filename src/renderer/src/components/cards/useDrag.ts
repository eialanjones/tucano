// Cards dragged with the pointer, so it works with a mouse, a pen and a finger (there, after holding for a moment).
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { CardColumn } from '../../../../shared/cards'

export interface Drop {
  key: string
  column: CardColumn
  same: boolean // dropped back on its own column: its place among the others
  above?: string
  below?: string
}

const HOLD_MS = 280
const EDGE = 56

export function useDrag(box: RefObject<HTMLElement | null>, onDrop: (d: Drop) => void): { down: (e: ReactPointerEvent, key: string, movable: boolean) => void; justDropped: () => boolean } {
  const dropped = useRef(0)
  const cancel = useRef<(() => void) | null>(null)
  const drop = useRef(onDrop)
  drop.current = onDrop
  const dragging = useRef(false)

  // Registered from the start: a listener added after the finger is down can no longer stop the scroll.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const stop = (e: TouchEvent): void => {
      if (dragging.current && e.cancelable) e.preventDefault()
    }
    el.addEventListener('touchmove', stop, { passive: false })
    return () => {
      el.removeEventListener('touchmove', stop)
      cancel.current?.()
    }
  }, [box])

  const down = useCallback((e: ReactPointerEvent, key: string, movable: boolean): void => {
    if (e.button !== 0 || !movable || (e.target as HTMLElement).closest('button, a, input, select, textarea')) return
    cancel.current?.()
    const card = e.currentTarget as HTMLElement
    const touch = e.pointerType === 'touch'
    const start = { x: e.clientX, y: e.clientY }
    let at = start
    let ghost: HTMLElement | null = null
    let line: HTMLElement | null = null
    let found: Drop | null = null
    let frame = 0
    const grab = { x: 0, y: 0 }

    const lift = (): void => {
      const r = card.getBoundingClientRect()
      grab.x = start.x - r.left
      grab.y = start.y - r.top
      ghost = card.cloneNode(true) as HTMLElement
      ghost.removeAttribute('data-cq-card')
      ghost.classList.add('cq', 'is-ghost')
      ghost.style.width = `${r.width}px`
      document.body.append(ghost)
      card.classList.add('is-from')
      document.body.classList.add('cq-dragging')
      dragging.current = true
      if (touch) navigator.vibrate?.(8)
      follow()
      frame = requestAnimationFrame(scroll)
    }
    // Near an edge the columns, or the column, move under the finger.
    const scroll = (): void => {
      const cols = box.current
      if (cols) {
        const r = cols.getBoundingClientRect()
        const dx = at.x < r.left + EDGE ? -12 : at.x > r.right - EDGE ? 12 : 0
        const dy = at.y < r.top + EDGE ? -12 : at.y > r.bottom - EDGE ? 12 : 0
        if (dx || dy) (cols.scrollBy(dx, dy), aim())
      }
      frame = requestAnimationFrame(scroll)
    }
    const follow = (): void => {
      if (!ghost) return
      ghost.style.transform = `translate(${at.x - grab.x}px, ${at.y - grab.y}px) rotate(1.5deg)`
      aim()
    }
    const aim = (): void => {
      const col = document.elementsFromPoint(at.x, at.y).find((x) => x.matches('[data-cq-col]')) as HTMLElement | undefined
      box.current?.querySelectorAll('[data-cq-col].is-over').forEach((x) => x !== col && x.classList.remove('is-over', 'is-same'))
      found = null
      line?.remove()
      line = null
      if (!col) return
      const column = col.dataset.cqCol as CardColumn
      const same = col.contains(card)
      col.classList.add('is-over')
      col.classList.toggle('is-same', same)
      if (!same) return void (found = { key, column, same })
      const items = [...col.querySelectorAll<HTMLElement>('[data-cq-card]')].filter((x) => x !== card)
      const i = items.findIndex((x) => at.y < x.getBoundingClientRect().top + x.offsetHeight / 2)
      const above = items[i < 0 ? items.length - 1 : i - 1]
      const below = i < 0 ? undefined : items[i]
      const all = [...col.querySelectorAll<HTMLElement>('[data-cq-card]')]
      const was = all.indexOf(card)
      if ((!above && !below) || (all[was - 1] === above && all[was + 1] === below)) return
      found = { key, column, same, ...(above ? { above: above.dataset.cqCard! } : {}), ...(below ? { below: below.dataset.cqCard! } : {}) }
      const r = (below ?? above)!.getBoundingClientRect()
      line = document.createElement('div')
      line.className = 'cq cq-dropline'
      Object.assign(line.style, { left: `${r.left}px`, width: `${r.width}px`, top: `${(below ? r.top - 5 : r.bottom + 5) - 1.5}px` })
      document.body.append(line)
    }
    const move = (ev: PointerEvent): void => {
      at = { x: ev.clientX, y: ev.clientY }
      if (ghost) return follow()
      const far = Math.hypot(at.x - start.x, at.y - start.y)
      // A finger that moves before the hold is scrolling.
      if (touch) {
        if (far > 10) end(false)
      } else if (far > 6) lift()
    }
    const end = (keep: boolean): void => {
      clearTimeout(hold)
      cancelAnimationFrame(frame)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', off)
      removeEventListener('keydown', esc, true)
      cancel.current = null
      if (!ghost) return
      ghost.remove()
      line?.remove()
      card.classList.remove('is-from')
      document.body.classList.remove('cq-dragging')
      box.current?.querySelectorAll('[data-cq-col].is-over').forEach((x) => x.classList.remove('is-over', 'is-same'))
      dragging.current = false
      dropped.current = Date.now()
      if (keep && found) drop.current(found)
    }
    const up = (): void => end(true)
    const off = (): void => end(false)
    const esc = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') (ev.stopPropagation(), end(false))
    }
    const hold = touch ? setTimeout(lift, HOLD_MS) : undefined
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', off)
    addEventListener('keydown', esc, true)
    cancel.current = off
  }, [box])

  // The click that follows a drop is not a wish to open the card.
  return { down, justDropped: () => Date.now() - dropped.current < 250 }
}
