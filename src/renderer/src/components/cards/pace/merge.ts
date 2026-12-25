// What one person changed in the pace dialog, applied over what is saved now.
import type { BoardPlan } from '../../../../../shared/board-hours'

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function mergeKeys<T extends object>(was: T, mine: T, saved: T): T {
  const out = { ...saved } as Record<string, unknown>
  const a = was as Record<string, unknown>
  const b = mine as Record<string, unknown>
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

export function mergeList<T>(was: T[], mine: T[], saved: T[], id: (x: T) => string): T[] {
  const before = new Map(was.map((x) => [id(x), x]))
  const after = new Map(mine.map((x) => [id(x), x]))
  const kept = saved.filter((x) => after.has(id(x)) || !before.has(id(x))).map((x) => (after.has(id(x)) && !same(after.get(id(x)), before.get(id(x))) ? after.get(id(x))! : x))
  return [...kept, ...mine.filter((x) => !before.has(id(x)) && !saved.some((s) => id(s) === id(x)))]
}
