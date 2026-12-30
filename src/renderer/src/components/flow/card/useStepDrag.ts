// Dragging a subtask by its handle: it follows the pointer and the others make room. Everything moves by transform while
// it lasts; the list only changes when it is dropped. (What the row holds never opens a window meanwhile, so a transform
// on it is safe.)
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { holdUpdates } from '../../../store/flow'

const EDGE = 48 // this close to the edge of what scrolls, it scrolls

export function useStepDrag(list: RefObject<HTMLElement | null>, onDrop: (id: string, to: number) => void): { dragging: string | null; grab: (e: PointerEvent, id: string) => void } {
  const [dragging, setDragging] = useState<string | null>(null)
  const stop = useRef<((drop: boolean) => void) | null>(null)
  useEffect(() => () => stop.current?.(false), []) // leaving in the middle must not leave the board waiting

  const grab = (e: PointerEvent, id: string): void => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-step]') ?? [])]
    const from = rows.findIndex((r) => r.dataset['step'] === id)
    if (e.button !== 0 || from < 0 || rows.length < 2 || stop.current) return
    e.preventDefault()
    const me = rows[from]!
    const box = me.closest<HTMLElement>('[data-scroll]')
    const rects = rows.map((r) => r.getBoundingClientRect())
    const mine = rects[from]!
    const gap = rects[from + 1] ? rects[from + 1]!.top - mine.bottom : mine.top - rects[from - 1]!.bottom
    const { clientY: y0, pointerId } = e
    const top0 = box?.scrollTop ?? 0
    let [y, to, frame] = [y0, from, 0]
    me.querySelector<HTMLElement>('.fl-cx-step-t')?.focus({ preventScroll: true }) // so that Esc is the drag's, and not the window's
    holdUpdates(true)
    setDragging(id)
    const place = (): void => {
      const by = y - y0 + (box?.scrollTop ?? 0) - top0
      const center = mine.top + mine.height / 2 + by
      to = rects.filter((r, i) => i !== from && r.top + r.height / 2 < center).length
      me.style.transform = `translateY(${by}px)`
      rows.forEach((r, i) => {
        if (i === from) return
        const shift = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0
        r.style.transform = shift ? `translateY(${shift * (mine.height + gap)}px)` : ''
      })
    }
    const tick = (): void => {
      const r = box?.getBoundingClientRect()
      const go = r ? (y < r.top + EDGE ? -1 : y > r.bottom - EDGE ? 1 : 0) : 0
      if (go) ((box!.scrollTop += go * 7), place())
      frame = requestAnimationFrame(tick)
    }
    const move = (m: globalThis.PointerEvent): void => {
      if (m.pointerId === pointerId) ((y = m.clientY), place())
    }
    const end = (drop: boolean): void => {
      cancelAnimationFrame(frame)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', off)
      removeEventListener('keydown', keys, true)
      stop.current = null
      // The new order is drawn before the page is: with their places changed for real, nothing has to slide back.
      rows.forEach((r) => ((r.style.transition = 'none'), (r.style.transform = '')))
      if (drop && to !== from) onDrop(id, to)
      holdUpdates(false)
      setDragging(null)
      requestAnimationFrame(() => rows.forEach((r) => (r.style.transition = '')))
    }
    const up = (u: globalThis.PointerEvent): void => void (u.pointerId === pointerId && end(true))
    const off = (): void => end(false)
    const keys = (k: KeyboardEvent): void => {
      if (k.key === 'Escape') (k.stopImmediatePropagation(), k.preventDefault(), end(false))
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', off)
    addEventListener('keydown', keys, true)
    stop.current = end
    frame = requestAnimationFrame(tick)
  }
  return { dragging, grab }
}
