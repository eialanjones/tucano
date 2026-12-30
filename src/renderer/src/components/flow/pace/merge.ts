// What one person changed in the window, over what is saved by now: someone else's change to another part of it stays.
import type { BoardPlan } from '../../../../../shared/board-hours'

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function mergeKeys<T extends object>(was: T, mine: T, saved: T): T {
  const out = { ...saved } as Record<string, unknown>
  const [a, b] = [was as Record<string, unknown>, mine as Record<string, unknown>]
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[k], b[k])) continue
    if (b[k] === undefined) delete out[k]
    else out[k] = b[k]
  }
  return out as T
}
export const mergePlan = (was: BoardPlan, mine: BoardPlan, saved: BoardPlan): BoardPlan => ({
  ...mergeKeys(was, mine, saved),
  speeds: { normal: mergeKeys(was.speeds.normal, mine.speeds.normal, saved.speeds.normal), fast: mergeKeys(was.speeds.fast, mine.speeds.fast, saved.speeds.fast) },
  own: mergeKeys(was.own, mine.own, saved.own)
})
