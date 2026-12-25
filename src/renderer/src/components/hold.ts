// Hold to approve, for the buttons of a high-risk card. CSS fills the 3px track of the button being held
// (.btn--hold.is-holding, 1.5s) and the timer here approves, so the approval does not depend on a
// transitionend a re-render or a throttled window can drop. Letting go drains it and clears the timer.
// Space or Enter hold too. One state for both buttons: holding one never fills or fires the other.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { alwaysRules } from '../../../shared/always'
import { L } from '../../../shared/lang'
import type { Approval } from '../../../shared/types'
import { getState, keepsAlways, subscribe, toast, useStore } from '../store'

export type Held = 'once' | 'always'

export function useHold({ id, live, onHeld }: { id: string; live: boolean; onHeld: (which: Held) => void }) {
  const [holding, setHolding] = useState<{ id: string; which: Held } | null>(null)
  const held = useRef(onHeld)
  held.current = onHeld
  // Decided on another device mid-hold, or another request on screen: the release may never come.
  useEffect(() => {
    if (!holding) return
    if (!live || holding.id !== id) return setHolding(null)
    const t = setTimeout(() => {
      setHolding(null)
      held.current(holding.which)
    }, 1500)
    return () => clearTimeout(t)
  }, [holding, live, id])

  return (which: Held, className: string) => {
    const start = (): void => setHolding((h) => h ?? { id, which })
    const cancel = (): void => setHolding((h) => (h?.which === which ? null : h))
    const key = (e: KeyboardEvent): boolean => e.key === ' ' || e.key === 'Enter'
    return {
      type: 'button' as const,
      className: `${className} btn--hold ${holding?.which === which && holding.id === id ? 'is-holding' : ''}`,
      // The hold can't depend on the pointer staying inside the button: taking capture makes the browser
      // fire pointerout/pointerleave on it at once, and a cursor that drifts off fires them too. Capture
      // keeps the release, and pointercancel is the real interruption.
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        start()
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onKeyDown: (e: KeyboardEvent) => {
        if (!key(e) || e.repeat) return
        e.preventDefault()
        start()
      },
      onKeyUp: (e: KeyboardEvent) => {
        if (key(e)) cancel()
      },
      onBlur: cancel,
      // A long press on a touch screen is the hold, not a menu.
      onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault()
    }
  }
}

// What holding "always allow" on a high-risk request would save: none for whoever the core wouldn't keep it from.
export function useForGood(approval: Approval | undefined): string[] {
  const agent = useStore((s) => s.agents.find((a) => a.id === approval?.agentId))
  const keeps = useStore((s) => !!approval && keepsAlways(s, approval))
  return useMemo(() => (approval?.highRisk && keeps ? alwaysRules(approval, false, { agent }) : []), [approval, agent, keeps])
}

// What a card says after its "always allow": only once the agent really has the rules.
export function useFreed(agentId: string | undefined): { line: string | undefined; freed: (rules: string[], label: string) => void } {
  const [asked, setAsked] = useState<{ rules: string[]; label: string }>()
  const saved = useStore((s) => !!asked && asked.rules.every((r) => s.agents.find((a) => a.id === agentId)?.autoApprove?.includes(r)))
  return { line: saved ? L('ui.conversation.allowedFromNowOn', { what: asked!.label }) : undefined, freed: (rules, label) => setAsked({ rules, label }) }
}

// The same, said in a toast: a card in a conversation is gone as soon as it is decided. It waits for the agent to
// have the rules, and gives up after a while.
export function toastFreed(agentId: string, rules: string[], label: string): void {
  const saved = (): boolean => rules.every((r) => getState().agents.find((a) => a.id === agentId)?.autoApprove?.includes(r))
  const say = (): void => toast(L('ui.conversation.allowedFromNowOn', { what: label }))
  if (saved()) return say()
  const stop = subscribe(() => {
    if (!saved()) return
    stop()
    say()
  })
  setTimeout(stop, 30_000)
}
