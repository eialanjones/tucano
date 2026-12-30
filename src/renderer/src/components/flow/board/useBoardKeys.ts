// The board without a mouse. Tab stops at one card; the arrows walk them, Shift with an arrow moves the card, M asks
// where to. The focus follows a card that moves, and goes to the next one when it leaves.
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { smooth } from './motion'

export interface Keys {
  active: string | undefined // the card Tab stops at
  onActive: (id: string) => void
  onMove: (id: string, way: 'up' | 'down' | 'left' | 'right') => void
  onMenu: (id: string, from: Element) => void // "Mover para…"
}
const WAYS: Record<string, 'up' | 'down' | 'left' | 'right'> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
const tileOf = (el: Element | null | undefined): HTMLElement | null => el?.closest<HTMLElement>('[data-tile]') ?? null
const tilesIn = (el: Element): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('[data-tile]')]
const openerOf = (t: Element | null | undefined): HTMLElement | null => t?.querySelector<HTMLElement>('[data-act="open"]') ?? null

export function useBoardKeys(box: RefObject<HTMLElement | null>, k: Keys, drawn: unknown): void {
  const now = useRef(k)
  now.current = k
  // Where the focus was, to give it back when its card is drawn somewhere else, or to a neighbour when it is gone.
  const had = useRef<{ id: string; stage: string; at: number } | null>(null)
  const go = useCallback((tile: HTMLElement | null | undefined, scroll = true): void => {
    const to = openerOf(tile)
    if (!tile || !to) return
    to.focus({ preventScroll: true })
    if (scroll) tile.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: smooth() })
  }, [])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const near = (tile: HTMLElement, by: 1 | -1): HTMLElement | undefined => {
      const y = tile.getBoundingClientRect().top
      const stages = [...el.querySelectorAll<HTMLElement>('[data-stage]')]
      for (let i = stages.indexOf(tile.closest<HTMLElement>('[data-stage]')!) + by; stages[i]; i += by) {
        const all = tilesIn(stages[i]!)
        if (all.length) return all.reduce((a, b) => (Math.abs(b.getBoundingClientRect().top - y) < Math.abs(a.getBoundingClientRect().top - y) ? b : a))
      }
      return undefined
    }
    const press = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement
      const tile = tileOf(target)
      const id = tile?.dataset.tile
      if (!tile || !id || e.metaKey || e.ctrlKey || e.altKey) return
      const way = WAYS[e.key]
      if (way) {
        e.preventDefault()
        if (e.shiftKey) return now.current.onMove(id, way)
        const all = tilesIn(tile.closest('[data-stage]')!)
        go(way === 'up' ? all[all.indexOf(tile) - 1] : way === 'down' ? all[all.indexOf(tile) + 1] : near(tile, way === 'left' ? -1 : 1))
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        go(tilesIn(tile.closest('[data-stage]')!).at(e.key === 'Home' ? 0 : -1))
      } else if (e.key.toLowerCase() === 'm' && target.dataset.act === 'open') {
        e.preventDefault()
        now.current.onMenu(id, target)
      }
    }
    const into = (e: FocusEvent): void => {
      const tile = tileOf(e.target as Element)
      if (!tile) return void (had.current = null)
      const stage = tile.closest<HTMLElement>('[data-stage]')!
      had.current = { id: tile.dataset.tile!, stage: stage.dataset.stage!, at: tilesIn(stage).indexOf(tile) }
      now.current.onActive(tile.dataset.tile!)
    }
    // Out to a menu or a window it opened, it comes back; anywhere else, it was let go.
    const out = (e: FocusEvent): void => {
      const from = e.target as Element
      const to = e.relatedTarget as Element | null
      queueMicrotask(() => from.isConnected && !to?.closest('.fl-pop, [aria-modal="true"]') && !tileOf(to) && document.hasFocus() && (had.current = null))
    }
    // With nothing focused, the arrows begin at the card they were on last.
    const wake = (e: KeyboardEvent): void => {
      if (!WAYS[e.key] || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || document.activeElement !== document.body || document.querySelector('[aria-modal="true"], .fl-pop')) return
      e.preventDefault()
      go(el.querySelector<HTMLElement>(`[data-tile="${CSS.escape(now.current.active ?? '')}"]`) ?? tilesIn(el)[0])
    }
    el.addEventListener('keydown', press)
    el.addEventListener('focusin', into)
    el.addEventListener('focusout', out)
    window.addEventListener('keydown', wake)
    return () => {
      el.removeEventListener('keydown', press)
      el.removeEventListener('focusin', into)
      el.removeEventListener('focusout', out)
      window.removeEventListener('keydown', wake)
    }
  }, [box, go])

  useLayoutEffect(() => {
    const el = box.current
    const was = had.current
    if (!el || !was || (document.activeElement && document.activeElement !== document.body)) return
    const same = el.querySelector<HTMLElement>(`[data-tile="${CSS.escape(was.id)}"]`)
    if (same) return go(same)
    const stage = el.querySelector(`[data-stage="${CSS.escape(was.stage)}"]`)
    const rest = stage ? tilesIn(stage) : []
    go(rest[Math.min(was.at, rest.length - 1)] ?? tilesIn(el)[0])
  }, [drawn, box, go])
}
