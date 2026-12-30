// A few words beside the pointer: the dates of what is held and what they do to the others, or what a mark is. It is
// moved by hand, not by React, so it never falls behind.
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

export interface TipWords { title: string; lines: { text: string; tone?: 'warn' }[] }

export function Tip({ words, from, at }: { words: TipWords | null; from: RefObject<{ x: number; y: number }>; at: RefObject<(x: number, y: number) => void> }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const put = (x: number, y: number): void => {
      const el = box.current
      if (!el) return
      const [w, h] = [el.offsetWidth, el.offsetHeight]
      const left = Math.max(8, Math.min(x + 14, innerWidth - w - 8))
      const top = y - h - 16 > 8 ? y - h - 16 : y + 22
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
    }
    at.current = put
    put(from.current.x, from.current.y)
  }, [words, from, at])
  if (!words) return null
  return (
    <div className="fl-tl-tip" ref={box} role="presentation">
      <b>{words.title}</b>
      {words.lines.map((l) => <span key={l.text} className={l.tone && `is-${l.tone}`}>{l.text}</span>)}
    </div>
  )
}
