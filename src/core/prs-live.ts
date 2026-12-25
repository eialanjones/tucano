// What the app remembers about pull requests, in db.meta, for the two that act on it: the release announcement
// (`trem_saiu`, src/core/train-prs.ts) and the PR watch (src/core/pr-watch.ts). Which PRs were announced live, since a
// card may start waiting for one after its release was told, and which facts each card's agent already heard.
import { prLabel } from '../shared/board-work'
import type { TrainPr } from '../shared/types'
import type { Db } from './db'

const LIVE_KEY = 'prsLive' // db.meta: PR label -> when it was first announced live
const KEEP_LIVE_MS = 14 * 24 * 60 * 60 * 1000
const MAX_LIVE = 500
const SEEN_KEY = 'prSeen' // db.meta: task id -> the facts already told
export const RELEASE_CHECK_MS = 2 * 60 * 60 * 1000 // a card waiting for a backend release is checked again after this
export const RELEASE_RECHECK_MS = 8 * 60 * 60 * 1000 // and after this once it was checked: a few short ones would hand a slow release to the area's head (WAIT_MAX_ROUNDS)

function record(db: Db, key: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(db.meta(key) ?? 'null') as Record<string, unknown> | null
    if (raw && typeof raw === 'object') return raw
  } catch {
    // corrupt: start from nothing
  }
  return {}
}

export function livePrs(db: Db, now: number): Record<string, number> {
  return Object.fromEntries(Object.entries(record(db, LIVE_KEY)).filter((e): e is [string, number] => typeof e[1] === 'number' && now - e[1] < KEEP_LIVE_MS))
}

// The first time stays: a later release that carries the same PR again is not news about it.
export function rememberLive(db: Db, prs: TrainPr[], now: number): void {
  if (!prs.length) return
  const live = livePrs(db, now)
  for (const pr of prs) live[prLabel(pr)] ??= now
  db.setMeta(LIVE_KEY, JSON.stringify(Object.fromEntries(Object.entries(live).sort((a, b) => b[1] - a[1]).slice(0, MAX_LIVE))))
}

export const loadSeen = (db: Db): Record<string, string[]> => Object.fromEntries(Object.entries(record(db, SEEN_KEY)).filter((e): e is [string, string[]] => Array.isArray(e[1])))

export const saveSeen = (db: Db, seen: Record<string, string[]>): void => {
  const next = JSON.stringify(seen)
  if (next !== (db.meta(SEEN_KEY) ?? '{}')) db.setMeta(SEEN_KEY, next)
}

// The card's agent was told these are live: the PR watch does not say it again.
export function markTold(db: Db, taskId: string, prs: TrainPr[]): void {
  const seen = loadSeen(db)
  seen[taskId] = [...new Set([...(seen[taskId] ?? []), ...prs.flatMap((p) => [`${prLabel(p)}:merged`, `${prLabel(p)}:live`])])]
  saveSeen(db, seen)
}
