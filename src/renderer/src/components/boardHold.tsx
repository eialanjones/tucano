// Board columns that hold still while the person looks at them, and the live-card swap that doesn't flicker.
//
// Scrolling a column while agents work used to make cards jump: the board re-sorts on every update. A column is
// "held" while the pointer is over it, it was scrolled in the last 1.5 s, or a card in it has keyboard focus: it keeps
// showing the list it had (cards still update in place), and what changed waits behind a small "N novidades" pill.
// The person's own actions call releaseHolds(): their result shows at once.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'

const HOLD_MS = 1500 // how long a column stays held after the last scroll
const GRACE_MS = 4000 // after an action of the person, the answer may take a moment: nothing is held meanwhile
const SETTLE_MS = 10_000 // a task shows its live card only after being live this long

let graceUntil = 0
const listeners = new Set<() => void>()

/** The person did something here: every column shows what is new now, and for a few seconds no column holds. */
export function releaseHolds(): void {
  graceUntil = Date.now() + GRACE_MS
  listeners.forEach((f) => f())
}

export type HoldItem = { key: string; node: ReactNode } // keys starting with "~" (a label) are not counted as news

export function HoldCol({ className, col, off, before, items, after }: { className: string; col: string; off: boolean; before?: ReactNode; items: HoldItem[]; after?: ReactNode }): ReactNode {
  const [held, setHeld] = useState(false)
  const [, force] = useState(0)
  const hover = useRef(false)
  const el = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const snap = useRef<string[] | null>(null)
  const stale = useRef(new Map<string, ReactNode>())

  // Focus is read from the DOM each time: a keyboard-focused card in this column holds it; the news pill does not.
  const sync = useCallback((): void => {
    clearTimeout(timer.current)
    const active = document.activeElement as Element | null
    const focus = !!el.current && !!active && el.current.contains(active) && active.matches(':focus-visible') && !active.closest('.bd-news-pill')
    const idle = !hover.current && !focus
    const wait = last.current + HOLD_MS - Date.now()
    if (idle && wait <= 0) return setHeld(false)
    setHeld(true)
    if (idle) timer.current = setTimeout(sync, wait + 10)
  }, [])
  useEffect(() => {
    const f = (): void => {
      snap.current = null
      force((n) => n + 1)
    }
    listeners.add(f)
    return () => {
      listeners.delete(f)
      clearTimeout(timer.current)
    }
  }, [])

  const cur = new Map(items.map((i) => [i.key, i.node]))
  const keys = items.map((i) => i.key)
  const frozen = held && !off && Date.now() >= graceUntil
  if (!frozen || !snap.current) snap.current = keys
  const shown = snap.current
  // What a card looked like last time, for one that left the data while the column was held.
  if (!frozen) stale.current = new Map(cur)
  else for (const [k, n] of cur) stale.current.set(k, n)

  const real = (k: string): boolean => !k.startsWith('~')
  let pending = 0
  if (frozen) {
    const was = new Set(shown)
    const added = keys.filter((k) => real(k) && !was.has(k)).length
    const removed = shown.filter((k) => real(k) && !cur.has(k)).length
    const moved = keys.filter((k) => real(k) && was.has(k)).join('|') !== shown.filter((k) => real(k) && cur.has(k)).join('|')
    pending = added + removed + (moved && !added && !removed ? 1 : 0)
  }
  const apply = (): void => {
    snap.current = null
    force((n) => n + 1)
  }
  const touch = (): void => {
    last.current = Date.now()
    sync()
  }

  return (
    <div
      ref={el}
      className={className}
      data-col={col}
      onPointerEnter={() => ((hover.current = true), sync())}
      onPointerLeave={() => ((hover.current = false), sync())}
      onWheel={touch}
      onScroll={touch}
      onFocus={sync}
      onBlur={sync}
    >
      {pending > 0 && (
        <div className="bd-news" role="status">
          <button className="bd-news-pill" onClick={apply}>{pending === 1 ? L('ui.board.holdOneNews') : L('ui.board.holdManyNews', { count: pending })}</button>
        </div>
      )}
      {before}
      {shown.map((k) => <Fragment key={k}>{cur.has(k) ? cur.get(k) : stale.current.get(k)}</Fragment>)}
      {after}
    </div>
  )
}

/**
 * The tasks whose live card may replace the task card: live for SETTLE_MS in a row. A task that stops being live
 * keeps its time for SETTLE_MS, so a blink in the data doesn't start the wait again. The first render trusts what is live.
 */
export function useSettledLive(live: ReadonlySet<string>): Set<string> {
  const book = useRef<Map<string, { since: number; lost?: number }> | null>(null)
  const [, bump] = useState(0)
  const now = Date.now()
  if (!book.current) book.current = new Map([...live].map((id) => [id, { since: 0 }]))
  const m = book.current
  for (const [id, e] of m) {
    if (live.has(id)) {
      // Back after a long gap: it starts its settle time again, only a short blip keeps the old one.
      if (e.lost !== undefined && now - e.lost >= SETTLE_MS) e.since = now
      delete e.lost
    } else if (e.lost === undefined) e.lost = now
    else if (now - e.lost >= SETTLE_MS) m.delete(id)
  }
  for (const id of live) if (!m.has(id)) m.set(id, { since: now })
  const settled = new Set<string>()
  let next = Infinity
  for (const id of live) {
    const left = m.get(id)!.since + SETTLE_MS - now
    if (left <= 0) settled.add(id)
    else next = Math.min(next, left)
  }
  useEffect(() => {
    if (next === Infinity) return
    const t = setTimeout(() => bump((n) => n + 1), next + 20)
    return () => clearTimeout(t)
  })
  return settled
}
