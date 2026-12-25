// PREVIEW: the board's hours live only in this window. The pace, who gets tasks and who checks are the real settings;
// the hours, the numbers of each pace and the rest have no home in the core yet.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { PRESETS, scheduled, SPEEDS, type BoardPlan, type Change, type Doing } from '../../../../../shared/board-hours'
import type { Rhythm } from '../../../../../shared/types'
import { updateSettings, useStore } from '../../../store'
import type { Checker } from './PacePeople'

export interface Hold {
  pace: Rhythm
  until: number | null // null: until someone changes it
}
let saved: { plan: BoardPlan; hold: Hold | null; checks?: Checker[] } = {
  plan: { mode: 'always', week: PRESETS.office, tz: 'America/Sao_Paulo', urgent: true, review: true, speeds: SPEEDS, brake: null, own: {}, head: true },
  hold: null
}
const listeners = new Set<() => void>()
const set = (next: Partial<typeof saved>): void => {
  saved = { ...saved, ...next }
  listeners.forEach((l) => l())
}
const listen = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l))
export const savePlan = (plan: BoardPlan, checks: Checker[]): void => set({ plan, checks, hold: null })
export const setHold = (hold: Hold | null): void => set({ hold })
export const setBase = (rhythm: Rhythm): void => updateSettings({ rhythm })

export interface PaceNow {
  plan: BoardPlan
  base: Rhythm
  doing: Doing | 'stop' | 'paused'
  hold: Hold | null
  next?: Change
  at: number
  checks?: Checker[] // unset: the reviewers in the settings
}
export function usePace(): PaceNow {
  const s = useSyncExternalStore(listen, () => saved)
  const base = useStore((x) => x.settings.rhythm) ?? 'stop'
  const paused = useStore((x) => !!x.settings.paused)
  const [, tick] = useState(0)
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 20_000)
    return () => clearInterval(i)
  }, [])
  const at = Date.now()
  const hold = s.hold && (s.hold.until === null || s.hold.until > at) ? s.hold : null
  const sch = s.plan.mode === 'week' ? scheduled(s.plan.week, at, s.plan.tz) : undefined
  // Stopped by a person beats the hours: only a person starts the board again.
  const doing = paused ? 'paused' : hold ? hold.pace : base === 'stop' ? 'stop' : sch ? sch.now : base
  return { plan: s.plan, base, doing, hold, at, ...(s.checks ? { checks: s.checks } : {}), ...(sch?.next ? { next: sch.next } : {}) }
}
