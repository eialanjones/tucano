// What is dragged on the timeline: a bar (moves), its ends (longer or shorter), the dot after it (links it to what comes
// next), a milestone, a project with no dates (onto a day), the last row (draws a new one) and the empty ground (walks in
// time). What is held follows the pointer, not the days: two numbers kept outside React (--dx, --dw) hold the difference,
// while the dates jump from day to day.
import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { addDays } from '../../../../../shared/flow/progress'
import { holdUpdates } from '../../../store/flow'
import type { Span } from './projectActions'
import { dayAt } from './scale'

export type Grip = 'move' | 'start' | 'end' | 'link' | 'mile' | 'draw' | 'chip' | 'pan'
export interface Held {
  grip: Grip
  id?: string // the project
  mile?: string
  span?: Span // the dates it would have
  day?: string // the milestone's
  over?: string // link: the project under the pointer
}
export interface Ground { px: number; from: number; names: number } // names: how wide the column on the left is
export interface Board {
  ground: () => Ground
  span: (id: string) => Span | undefined
  onHeld: (h: Held | null, x: number, y: number) => void // at each move; null: let go
  onDrop: (h: Held) => void
  onPan: () => void
}
const HOLD_MS = 260
const EDGE = 56
const NEW_DAYS = 14 // how long a project with no dates is when it is dropped on a day

interface Press { grip: Grip; el: HTMLElement; id?: string; mile?: string; was?: Span; touch: boolean; pointer: number; x: number; y: number; at: number; left: number; top: number; onDays?: boolean; hold?: ReturnType<typeof setTimeout> }

export function useBarDrag(box: RefObject<HTMLElement | null>, on: { edits: boolean; pans: boolean }, board: Board): void {
  const b = useRef(board)
  b.current = board
  const { edits, pans } = on
  useEffect(() => {
    const el = box.current
    if (!el || !pans) return
    let press: Press | null = null
    let held: Held | null = null
    let [x, y, frame, endedAt] = [0, 0, 0, 0]

    // The day under the pointer, with its fraction.
    const dayUnder = (): number => {
      const { px, from, names } = b.current.ground()
      return from + (x - el.getBoundingClientRect().left - names + el.scrollLeft) / px
    }
    const loose = (dx: number, dw: number): void => {
      press!.el.style.setProperty('--dx', dx.toFixed(1))
      press!.el.style.setProperty('--dw', dw.toFixed(1))
    }
    const aim = (): void => {
      if (!press || !held) return
      const { px } = b.current.ground()
      const p = press
      if (p.grip === 'pan') {
        el.scrollLeft = p.left - (x - p.x)
        el.scrollTop = p.top - (y - p.y)
        return b.current.onPan()
      }
      const raw = dayUnder() - p.at
      const n = Math.round(raw)
      const rest = (raw - n) * px
      if (p.was && (p.grip === 'move' || p.grip === 'start' || p.grip === 'end')) {
        const span = { start: p.grip === 'end' ? p.was.start : addDays(p.was.start, n), end: p.grip === 'start' ? p.was.end : addDays(p.was.end, n) }
        const short = span.end < span.start // never shorter than a day
        if (short && p.grip === 'start') span.start = span.end
        if (short && p.grip === 'end') span.end = span.start
        loose(p.grip === 'end' || short ? 0 : rest, short ? 0 : p.grip === 'end' ? rest : p.grip === 'start' ? -rest : 0)
        held = { ...held, span }
      } else if (p.grip === 'mile') {
        held = { ...held, day: dayAt(dayUnder()) }
      } else if (p.grip === 'chip') {
        const r = el.getBoundingClientRect()
        const over = x > r.left + b.current.ground().names && x < r.right && y > r.top && y < r.bottom
        if (over) p.onDays = true
        const start = dayAt(dayUnder())
        held = { ...held, span: over ? { start, end: addDays(start, NEW_DAYS - 1) } : undefined } // let go outside, nothing happens
      } else if (p.grip === 'draw') {
        const [a, z] = [p.at, dayUnder()].sort((m, k) => m - k) as [number, number]
        held = { ...held, span: { start: dayAt(a), end: dayAt(z) } }
      } else if (p.grip === 'link') {
        const over = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-row-of]')?.dataset.rowOf
        held = { grip: 'link', id: p.id, ...(over && over !== p.id ? { over } : {}) }
      }
      b.current.onHeld(held, x, y)
    }
    const pull = (p: number, a: number, z: number): number => (p < a + EDGE ? -Math.min(1, (a + EDGE - p) / EDGE) : p > z - EDGE ? Math.min(1, (p - z + EDGE) / EDGE) : 0)
    // Near an edge, time goes on walking under what is held.
    const tick = (): void => {
      if (!held || !press) return
      const r = el.getBoundingClientRect()
      const [sx, sy] = [el.scrollLeft, el.scrollTop]
      // A project with no dates is picked up over the names, which is past the left edge: time stays still until it gets to the days.
      if (press.grip !== 'chip' || press.onDays) el.scrollLeft += pull(x, r.left + b.current.ground().names, r.right) * 14
      if (press.grip === 'link' || press.grip === 'chip') el.scrollTop += pull(y, r.top + 40, r.bottom) * 10
      if (el.scrollLeft !== sx || el.scrollTop !== sy) aim()
      frame = requestAnimationFrame(tick)
    }

    const lift = (): void => {
      const p = press!
      clearTimeout(p.hold)
      held = { grip: p.grip, ...(p.id ? { id: p.id } : {}), ...(p.mile ? { mile: p.mile } : {}) }
      el.classList.add('is-held', `is-${p.grip}`)
      if (p.grip !== 'pan') {
        holdUpdates(true)
        frame = requestAnimationFrame(tick)
        if (p.touch) navigator.vibrate?.(8)
      }
      aim()
    }
    const unhook = (): void => {
      clearTimeout(press?.hold)
      cancelAnimationFrame(frame)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', cancel)
      removeEventListener('keydown', key, true)
      press = null
    }
    const end = (keep: boolean): void => {
      const [p, h] = [press, held]
      unhook()
      held = null
      if (!p || !h) return
      endedAt = Date.now()
      el.classList.remove('is-held', `is-${h.grip}`)
      if (h.grip === 'pan') return
      // All in one drawing: the bar slides from where it was let go to the day it fell on.
      flushSync(() => {
        if (keep) b.current.onDrop(h)
        b.current.onHeld(null, x, y)
        holdUpdates(false)
      })
      p.el.style.removeProperty('--dx')
      p.el.style.removeProperty('--dw')
    }
    const move = (e: PointerEvent): void => {
      if (!press || e.pointerId !== press.pointer) return
      ;[x, y] = [e.clientX, e.clientY]
      if (held) return aim()
      const far = Math.hypot(x - press.x, y - press.y)
      if (press.touch ? far > 9 : far > 4) press.touch ? unhook() : lift() // a finger that moves before the hold is scrolling
    }
    const up = (e: PointerEvent): void => void (press && e.pointerId === press.pointer && end(true))
    const cancel = (e: PointerEvent): void => void (press && e.pointerId === press.pointer && end(false))
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !held) return
      e.preventDefault()
      e.stopImmediatePropagation()
      end(false)
    }
    const down = (e: PointerEvent): void => {
      if (press || e.button !== 0 || e.ctrlKey) return
      const target = e.target as Element
      const node = edits ? target.closest<HTMLElement>('[data-grip]') : null
      const touch = e.pointerType !== 'mouse'
      const grip = (node?.dataset.grip as Grip | undefined) ?? (!touch && target.closest('[data-ground]') && (!edits || !target.closest('button, a')) ? 'pan' : undefined)
      if (!grip) return
      if (grip === 'pan' || grip === 'draw') e.preventDefault() // no text gets selected under it
      ;[x, y] = [e.clientX, e.clientY]
      const id = node?.dataset.of
      const lane = node?.closest<HTMLElement>('[data-ground]') ?? node ?? el
      press = { grip, el: lane, ...(id ? { id, was: b.current.span(id) } : {}), ...(node?.dataset.mile ? { mile: node.dataset.mile } : {}), touch, pointer: e.pointerId, x, y, at: dayUnder(), left: el.scrollLeft, top: el.scrollTop }
      if (touch) press.hold = setTimeout(lift, HOLD_MS)
      addEventListener('pointermove', move)
      addEventListener('pointerup', up)
      addEventListener('pointercancel', cancel)
      addEventListener('keydown', key, true)
    }
    // Listening from the start: one added after the finger is down can't stop the scroll any more.
    const still = (e: TouchEvent): void => void (held && e.cancelable && e.preventDefault())
    // The click that ends a drag opens nothing.
    const click = (e: MouseEvent): void => void (Date.now() - endedAt < 80 && (e.preventDefault(), e.stopPropagation()))
    const context = (e: MouseEvent): void => void ((held || press?.touch) && e.preventDefault())
    const native = (e: DragEvent): void => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('touchmove', still, { passive: false })
    el.addEventListener('click', click, true)
    el.addEventListener('contextmenu', context)
    el.addEventListener('dragstart', native)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('touchmove', still)
      el.removeEventListener('click', click, true)
      el.removeEventListener('contextmenu', context)
      el.removeEventListener('dragstart', native)
      const grip = held?.grip
      unhook()
      held = null
      if (!grip) return
      el.classList.remove('is-held', `is-${grip}`)
      if (grip !== 'pan') holdUpdates(false)
    }
  }, [box, edits, pans])
}
