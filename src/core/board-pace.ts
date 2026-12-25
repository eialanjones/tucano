// What may be saved as the board's hours, a change for a while and who checks (src/shared/board-now.ts reads them).
import { clashes, DAY, weekMinutes, type Band, type BoardPlan, type Pace, type Speed } from '../shared/board-hours'
import { checkersIn, oldReviewers, type BoardChecker, type BoardHold, type CheckPart } from '../shared/board-now'
import { L } from '../shared/lang'
import type { Settings } from '../shared/types'
import { isZone } from './due'

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const isPace = (v: unknown): v is Pace => v === 'normal' || v === 'fast'
const isPart = (v: unknown): v is CheckPart => v === 'all' || v === 'backend' || v === 'sites'
const MAX_BANDS = 12 // in a day

const bandOf = (v: unknown): Band | undefined => (obj(v) && int(v['from'], 0, DAY - 1) && int(v['to'], 0, DAY - 1) && isPace(v['pace']) ? { from: v['from'], to: v['to'], pace: v['pace'] } : undefined)
const speedOf = (v: unknown): Speed | undefined => (obj(v) && int(v['next'], 0, DAY) && int(v['nudge'], 1, DAY) && int(v['max'], 0, 1_000) ? { next: v['next'], nudge: v['nudge'], max: v['max'] } : undefined)

export function readPlan(v: unknown): BoardPlan | undefined {
  if (!obj(v) || !Array.isArray(v['week']) || v['week'].length !== 7 || !obj(v['speeds']) || !obj(v['own'])) return undefined
  const { mode, tz, urgent, review, brake, head } = v
  if ((mode !== 'always' && mode !== 'week') || typeof tz !== 'string' || !isZone(tz) || typeof urgent !== 'boolean' || typeof review !== 'boolean' || typeof head !== 'boolean') return undefined
  if (brake !== null && !int(brake, 1, 100)) return undefined
  const week: Band[][] = []
  for (const day of v['week'] as unknown[]) {
    if (!Array.isArray(day) || day.length > MAX_BANDS) return undefined
    const bands = day.map(bandOf)
    if (bands.some((b) => !b)) return undefined
    week.push(bands as Band[])
  }
  if (mode === 'week' && (clashes(week).size || !weekMinutes(week))) return undefined
  const normal = speedOf(v['speeds']['normal'])
  const fast = speedOf(v['speeds']['fast'])
  if (!normal || !fast) return undefined
  const own = Object.entries(v['own'])
  if (own.some(([, p]) => !isPace(p))) return undefined
  return { mode, week, tz, urgent, review, speeds: { normal, fast }, brake, own: Object.fromEntries(own) as Record<string, Pace>, head }
}
export function readHold(v: unknown): BoardHold | undefined {
  if (!obj(v) || (v['pace'] !== 'stop' && !isPace(v['pace']))) return undefined
  const until = v['until']
  return until === null || (typeof until === 'number' && Number.isFinite(until)) ? { pace: v['pace'], until } : undefined
}
export function readCheckers(v: unknown): BoardChecker[] | undefined {
  if (!Array.isArray(v) || !v.every((c) => obj(c) && typeof c['id'] === 'string' && isPart(c['part']))) return undefined
  const list = v.map((c: BoardChecker) => ({ id: c.id, part: c.part }))
  return new Set(list.map((c) => c.id)).size === list.length ? list : undefined
}

// The board's part of a settings change, checked and made whole: the old reviewer fields follow the list, one set by
// an older window replaces the list, and a pace set by a person ends the change for a while.
export function boardPatch(patch: Partial<Settings>): void {
  const bad = (): never => { throw new Error(L('core.boardPace.thoseHoursCantBeSaved')) }
  if (patch.boardPlan) patch.boardPlan = readPlan(patch.boardPlan) ?? bad()
  if (patch.boardHold) patch.boardHold = readHold(patch.boardHold) ?? bad()
  if (patch.rhythm !== undefined && patch.boardHold === undefined) patch.boardHold = null
  if (patch.boardCheckers) {
    patch.boardCheckers = readCheckers(patch.boardCheckers) ?? bad()
    Object.assign(patch, oldReviewers(patch.boardCheckers))
  } else if (patch.rhythmReviewer !== undefined || patch.rhythmSiteReviewer !== undefined) patch.boardCheckers = null
}
// Who was on the list before a change and is not after it.
export const checkersLeft = (before: Settings, after: Settings): string[] => {
  const now = new Set(checkersIn(after).map((c) => c.id))
  return checkersIn(before).map((c) => c.id).filter((id) => !now.has(id))
}
