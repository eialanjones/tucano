// Pure sums of the board's store: what stays the same between two answers, and when one goes stale by itself.
import type { FlowBoardView } from '../../../shared/flow/view'

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null

// `next`, with every part that says the same as in `was` being the very same object, so what draws it is left alone.
// Lists of things with an id are matched by it: a card that only changed places is still that card.
export function share<T>(was: unknown, next: T): T {
  if (Object.is(was, next)) return next
  if (!isObject(was) || !isObject(next) || Array.isArray(was) !== Array.isArray(next)) return next
  if (Array.isArray(next)) {
    const old = was as unknown as unknown[]
    const byId = isObject(next[0]) && typeof next[0]['id'] === 'string' ? new Map(old.map((x) => [isObject(x) ? x['id'] : undefined, x])) : undefined
    const out = next.map((x, i) => share(byId && isObject(x) ? byId.get(x['id']) : old[i], x))
    return (out.length === old.length && out.every((x, i) => x === old[i]) ? was : out) as T
  }
  const keys = Object.keys(next)
  const out: Record<string, unknown> = {}
  let same = keys.length === Object.keys(was).length
  for (const k of keys) {
    out[k] = share(was[k], next[k])
    if (out[k] !== was[k] || !(k in was)) same = false
  }
  return (same ? was : out) as T
}

// The next moment at which this board says something else with nobody touching it: a pause or a wait that ends, an agent
// whose turn comes, the hours. The core sends no event for those.
export function nextMoment(v: FlowBoardView, now: number): number | undefined {
  let first = Infinity
  const see = (at: number | null | undefined): void => {
    if (at && at > now && at < first) first = at
  }
  see(v.now.nextAt)
  see(v.now.hold?.until)
  for (const s of v.board.stages) see(s.paused?.until)
  for (const t of v.tiles) {
    see(t.waits?.until)
    t.runs?.forEach((r) => see(r.at))
    if (t.why && 'until' in t.why) see(t.why.until)
  }
  return first === Infinity ? undefined : first
}
