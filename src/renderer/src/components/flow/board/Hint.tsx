// Why a card that says nothing isn't moving: a small line beside it, while the pointer rests on it or the keyboard is
// there. One for the whole board, asked for when it is needed: worked out for every card it would be said for none.
import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

const REST_MS = 450
interface Shown { text: string; x: number; y: number; up: boolean }

// `why` gives the words for a card, or nothing. The cards it comes after light up meanwhile.
export function Hint({ box, why }: { box: RefObject<HTMLElement | null>; why: (cardId: string) => string | undefined }): ReactNode {
  const [shown, setShown] = useState<Shown | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    let on: HTMLElement | null = null
    let wait: ReturnType<typeof setTimeout> | undefined
    const light = (tile: HTMLElement | null): void => {
      for (const n of el.querySelectorAll('[data-lit]')) n.removeAttribute('data-lit')
      for (const id of tile?.dataset.after?.split(' ') ?? []) if (id) el.querySelector(`[data-tile="${CSS.escape(id)}"]`)?.setAttribute('data-lit', '')
    }
    const off = (): void => {
      clearTimeout(wait)
      if (!on) return
      on.querySelector('[data-act="open"]')?.removeAttribute('aria-description')
      on = null
      light(null)
      setShown(null)
    }
    const to = (tile: HTMLElement | null, soon: boolean): void => {
      if (tile === on) return
      off()
      if (!tile || el.classList.contains('is-dragging')) return
      on = tile
      light(tile)
      const text = why(tile.dataset.tile!)
      if (!text) return
      tile.querySelector('[data-act="open"]')?.setAttribute('aria-description', text)
      wait = setTimeout(() => {
        if (!tile.isConnected) return
        const r = tile.getBoundingClientRect()
        const up = r.bottom + 70 > innerHeight
        setShown({ text, x: Math.max(8, r.left), y: up ? r.top - 6 : r.bottom + 6, up })
      }, soon ? 60 : REST_MS)
    }
    const over = (e: PointerEvent): void => void (e.pointerType === 'mouse' && to((e.target as Element).closest<HTMLElement>('[data-tile]'), false))
    const focus = (e: FocusEvent): void => void ((e.target as Element).matches(':focus-visible') && to((e.target as Element).closest<HTMLElement>('[data-tile]'), true))
    el.addEventListener('pointerover', over)
    el.addEventListener('pointerleave', off)
    el.addEventListener('pointerdown', off)
    el.addEventListener('focusin', focus)
    el.addEventListener('focusout', off)
    el.addEventListener('scroll', off, true)
    return () => {
      off()
      el.removeEventListener('pointerover', over)
      el.removeEventListener('pointerleave', off)
      el.removeEventListener('pointerdown', off)
      el.removeEventListener('focusin', focus)
      el.removeEventListener('focusout', off)
      el.removeEventListener('scroll', off, true)
    }
  }, [box, why])
  return shown && createPortal(<p className={`fl fl-why ${shown.up ? 'is-up' : ''}`} aria-hidden="true" style={{ left: shown.x, top: shown.y }}>{shown.text}</p>, document.body)
}
