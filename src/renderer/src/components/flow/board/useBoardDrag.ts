// A card carried with the pointer: a mouse, a pen, or a finger after holding for a moment. While it is carried nothing
// of the board changes in React: a copy follows the pointer and a hole opens where it would land. At the end the move is
// drawn at once, and the copy flies to its place.
import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { holdUpdates } from '../../../store/flow'
import { calm, fly, slide, stamp } from './motion'

export interface Drop { id: string; from: string; to: string; over?: string; under?: string } // over, under: the drawn cards around it
const HOLD_MS = 280
const EDGE = 60
const GRAB = '[data-tile]'

interface Drag { node: HTMLElement; id: string; from: string; ghost: HTMLElement; hole: HTMLElement; dx: number; dy: number; w: number; tilt: number; speed: number; last: number; at: number; frame: number }

// `onDrop` changes the board and says whether it did; false: the card goes back to where it was.
export function useBoardDrag(box: RefObject<HTMLElement | null>, on: boolean, onDrop: (d: Drop) => boolean): void {
  const drop = useRef(onDrop)
  drop.current = onDrop
  useEffect(() => {
    const el = box.current
    if (!el || !on) return
    let drag: Drag | null = null
    let press: { node: HTMLElement; x: number; y: number; id: number; touch: boolean; hold?: ReturnType<typeof setTimeout> } | null = null
    let [x, y] = [0, 0]
    let endedAt = 0

    const lists = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('[data-list]')]
    const cards = (list: Element): HTMLElement[] => [...list.querySelectorAll<HTMLElement>(`${GRAB}:not([data-lifted])`)]
    const stageOf = (n: Element): HTMLElement => n.closest<HTMLElement>('[data-stage]')!

    const lift = (): void => {
      const { node, touch } = press!
      const r = node.getBoundingClientRect()
      const ghost = node.cloneNode(true) as HTMLElement
      ghost.removeAttribute('data-tile')
      ghost.classList.add('fl', 'is-ghost')
      ghost.inert = true
      Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, transformOrigin: `${press!.x - r.left}px ${press!.y - r.top}px` })
      const hole = document.createElement('div')
      hole.className = 'fl-hole'
      hole.style.height = `${r.height}px`
      drag = { node, id: node.dataset.tile!, from: stageOf(node).dataset.stage!, ghost, hole, dx: press!.x - r.left, dy: press!.y - r.top, w: r.width, tilt: 0, speed: 0, last: x, at: performance.now(), frame: 0 }
      holdUpdates(true)
      node.before(hole)
      node.setAttribute('data-lifted', '')
      document.body.append(ghost)
      el.classList.add('is-dragging')
      if (touch) navigator.vibrate?.(8)
      follow()
      aim()
      drag.frame = requestAnimationFrame(tick)
    }
    const follow = (): void => {
      if (drag) drag.ghost.style.transform = `translate(${x - drag.dx}px, ${y - drag.dy}px) rotate(${drag.tilt.toFixed(2)}deg)`
    }
    // The nearest stage to the pointer counts, so the gaps between them are never a miss.
    const aim = (): void => {
      if (!drag) return
      const { hole } = drag
      let [list, gap] = [undefined as HTMLElement | undefined, Infinity]
      for (const l of lists()) {
        const r = l.getBoundingClientRect()
        const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0
        if (d < gap) [list, gap] = [l, d]
      }
      if (!list) return
      const stage = stageOf(list)
      const done = stage.classList.contains('is-done')
      const all = cards(list)
      // The end is in order of date: what gets there goes on top, and nothing changes place in it.
      const top = list.getBoundingClientRect().top - list.scrollTop
      const next = !done ? all.find((n) => y < top + n.offsetTop + n.offsetHeight / 2) : drag.from === stage.dataset.stage ? (drag.node.nextElementSibling ?? undefined) : all[0]
      // Over the line that parts the waiting ones, the hole opens above that line.
      let line = next?.previousElementSibling
      while (line && (line === hole || line.hasAttribute('data-lifted'))) line = line.previousElementSibling
      const above = line?.matches('.fl-waitline') && y < top + (line as HTMLElement).offsetTop + (line as HTMLElement).offsetHeight / 2 ? line : next
      const before = above ?? list.querySelector('.fl-nocards, .fl-first, .fl-more')
      let cur = hole.nextElementSibling
      while (cur?.hasAttribute('data-lifted')) cur = cur.nextElementSibling
      for (const s of el.querySelectorAll('.is-over')) if (s !== stage) s.classList.remove('is-over')
      stage.classList.add('is-over')
      if (hole.parentElement === list && cur === (before ?? null)) return
      const old = hole.parentElement
      slide([...new Set([...all, ...(old ? cards(old) : [])])], () => list.insertBefore(hole, before ?? null))
    }
    const pull = (p: number, a: number, b: number): number => (p < a + EDGE ? -Math.min(1, (a + EDGE - p) / EDGE) : p > b - EDGE ? Math.min(1, (p - b + EDGE) / EDGE) : 0)
    // Each frame: what is near an edge scrolls, and the card swings a little with how fast it goes.
    const tick = (now: number): void => {
      if (!drag) return
      const r = el.getBoundingClientRect()
      const list = drag.hole.closest<HTMLElement>('[data-list]')
      const lr = list?.getBoundingClientRect()
      const [sx, sy] = [el.scrollLeft, list?.scrollTop ?? 0]
      el.scrollLeft += pull(x, r.left, r.right) * 18
      if (list && lr) list.scrollTop += pull(y, lr.top, lr.bottom) * 14
      if (el.scrollLeft !== sx || (list && list.scrollTop !== sy)) aim()
      if (!calm()) {
        const dt = Math.max(1, now - drag.at)
        const speed = (x - drag.last) / dt
        const want = 1.5 + Math.max(-5, Math.min(5, speed * 4))
        drag.speed += ((want - drag.tilt) * 0.12 - drag.speed * 0.32) * Math.min(2, dt / 16)
        drag.tilt += drag.speed * Math.min(2, dt / 16)
        ;[drag.last, drag.at] = [x, now]
        follow()
      }
      drag.frame = requestAnimationFrame(tick)
    }

    const unhook = (): void => {
      clearTimeout(press?.hold)
      press = null
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', cancel)
      removeEventListener('keydown', key, true)
    }
    const end = (keep: boolean): void => {
      unhook()
      const d = drag
      drag = null
      if (!d) return
      cancelAnimationFrame(d.frame)
      endedAt = Date.now()
      const list = d.hole.parentElement
      const around = (go: 'previousElementSibling' | 'nextElementSibling'): string | undefined => {
        let n = d.hole[go]
        while (n && (!n.matches(GRAB) || n.hasAttribute('data-lifted'))) n = n[go]
        return (n as HTMLElement | null)?.dataset.tile
      }
      const to = list ? stageOf(list) : null
      const where: Drop | null = to && { id: d.id, from: d.from, to: to.dataset.stage!, over: around('previousElementSibling'), under: around('nextElementSibling') }
      d.hole.remove()
      d.node.removeAttribute('data-lifted')
      el.classList.remove('is-dragging')
      for (const s of el.querySelectorAll('.is-over')) s.classList.remove('is-over')
      let moved = false
      // Drawn before the next frame: the copy has to know where it lands.
      flushSync(() => {
        moved = keep && !!where && drop.current(where)
        holdUpdates(false)
      })
      const tile = el.querySelector<HTMLElement>(`${GRAB}[data-tile="${CSS.escape(d.id)}"]`)
      const ended = moved && !!to?.classList.contains('is-done')
      fly(d.ghost, tile, () => ended && tile && stamp(tile))
    }
    const move = (e: PointerEvent): void => {
      if (!press || e.pointerId !== press.id) return
      ;[x, y] = [e.clientX, e.clientY]
      if (drag) return (follow(), aim())
      const far = Math.hypot(x - press.x, y - press.y)
      if (press.touch ? far > 9 : far > 6) press.touch ? unhook() : lift() // a finger that moves before the hold is scrolling
    }
    const up = (e: PointerEvent): void => void (press && e.pointerId === press.id && end(true))
    const cancel = (e: PointerEvent): void => void (press && e.pointerId === press.id && end(false))
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !drag) return
      e.preventDefault()
      e.stopImmediatePropagation() // only the drag ends: what is open behind stays
      end(false)
    }
    const down = (e: PointerEvent): void => {
      if (press || drag || e.button !== 0) return
      const target = e.target as Element
      const node = target.closest<HTMLElement>(GRAB)
      if (!node || target.closest('a, input, textarea, button:not([data-act="open"])')) return
      const touch = e.pointerType === 'touch'
      ;[x, y] = [e.clientX, e.clientY]
      press = { node, x, y, id: e.pointerId, touch, ...(touch ? { hold: setTimeout(lift, HOLD_MS) } : {}) }
      addEventListener('pointermove', move)
      addEventListener('pointerup', up)
      addEventListener('pointercancel', cancel)
      addEventListener('keydown', key, true)
    }
    // Listening from the start: one added after the finger is down can't stop the scroll any more.
    const still = (e: TouchEvent): void => void (drag && e.cancelable && e.preventDefault())
    // The click that ends a drag doesn't open the card, and a long press opens no menu of the browser.
    const click = (e: MouseEvent): void => void (Date.now() - endedAt < 300 && (e.preventDefault(), e.stopPropagation()))
    const context = (e: MouseEvent): void => void ((drag || press?.touch) && (e.preventDefault(), e.stopPropagation()))
    const native = (e: DragEvent): void => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('touchmove', still, { passive: false })
    el.addEventListener('click', click, true)
    el.addEventListener('contextmenu', context, true)
    el.addEventListener('dragstart', native)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('touchmove', still)
      el.removeEventListener('click', click, true)
      el.removeEventListener('contextmenu', context, true)
      el.removeEventListener('dragstart', native)
      unhook()
      if (!drag) return
      cancelAnimationFrame(drag.frame)
      drag.ghost.remove()
      drag.hole.remove()
      drag.node.removeAttribute('data-lifted')
      drag = null
      holdUpdates(false)
    }
  }, [box, on])
}
