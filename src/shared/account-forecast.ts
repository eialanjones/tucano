// When the team's Claude accounts all run out, from the real readings of their windows. Pure: `now` comes in.
// Sizes and amounts are in Premium accounts: one week of a Premium account is 1, of a Standard one 0.2.
import type { Login, QuotaWindow } from './accounts'
import { leftOf, usedOf } from './accounts'
import type { AccountType, SpendRate } from './types'

export type { AccountType, SpendRate }

// One reading of a login's windows, as kept (core/db-quota.ts). `used` is raw: past 1 is what the CLI said.
export interface QuotaReading {
  key: string // checkKey
  at: number
  size?: number // the login's size then (sizeOf): a plan changed later doesn't shrink what was spent before; unset: 1
  short: { used: number; resetsAt: number } | null // the 5 hours
  week: { used: number; resetsAt: number } | null
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const SHORT = 5 * HOUR
const STEP = HOUR / 4
const STEPS = 672 // 7 days of 15 minutes
const BACK_STEPS = 16 // 4 hours
const STANDARD_SIZE = 0.2
const FULL_SHORT = 0.11 // of the week, what a full 5-hour window spends
const RESET_MOVED_MS = 5 * 60_000 // a reset time further off than this is another window
const USED_FELL = 0.02 // so is a use that fell by more than this
const LOOKS_STANDARD_OVER = 1.5

export const sizeOf = (login: { type?: AccountType }): number => (login.type === 'standard' ? STANDARD_SIZE : 1)

// A Premium login read far past full is likely a Standard one. Only said, never applied.
export const looksStandard = (login: Pick<Login, 'type' | 'windows'>, now: number): boolean =>
  login.type !== 'standard' && !!login.windows?.some((w) => w.utilization > LOOKS_STANDARD_OVER && w.resetsAt > now)

// What the team spent, from how far each login's week rose between readings, each at the size the login had then.
// The spans end at the last rise seen (3 days back at most), so a pause doesn't read as spare capacity.
// Undefined with less than a day of readings before that.
export function spendRate(readings: QuotaReading[], now: number): SpendRate | undefined {
  const byKey = new Map<string, { at: number; size: number; used: number; resetsAt: number }[]>()
  for (const r of readings) {
    if (!r.week) continue
    const list = byKey.get(r.key)
    const row = { at: r.at, size: r.size ?? 1, ...r.week }
    if (list) list.push(row)
    else byKey.set(r.key, [row])
  }
  const rises: { from: number; to: number; amount: number }[] = []
  let first = Infinity
  let last = 0
  for (const list of byKey.values()) {
    list.sort((a, b) => a.at - b.at)
    first = Math.min(first, list[0]!.at)
    for (let i = 1; i < list.length; i++) {
      const p = list[i - 1]!
      const q = list[i]!
      if (p.used > 1 || q.used > 1) continue
      const moved = p.resetsAt > 0 && q.resetsAt > 0 && Math.abs(q.resetsAt - p.resetsAt) > RESET_MOVED_MS // 0: not said
      const renewed = moved || p.used - q.used > USED_FELL
      const amount = (renewed ? q.used : Math.max(0, q.used - p.used)) * q.size
      if (amount <= 0) continue
      rises.push({ from: p.at, to: q.at, amount })
      last = Math.max(last, q.at)
    }
  }
  const until = Math.min(now, Math.max(last, now - 3 * DAY))
  const covered = Math.min(3 * DAY, until - first)
  if (!(covered >= DAY)) return undefined
  // Each rise is spread evenly between its two readings, and only the share inside the span counts.
  const within = (since: number): number =>
    rises.reduce((sum, r) => {
      if (r.to <= r.from) return sum + (r.to > since && r.to <= until ? r.amount : 0)
      return sum + (r.amount * Math.max(0, Math.min(until, r.to) - Math.max(since, r.from))) / (r.to - r.from)
    }, 0)
  return { day: within(until - DAY), avg: within(until - covered) / (covered / DAY), since: until - covered, until }
}

export interface Forecast {
  stop: number | null // when over half the work first finds no account; null: not within 7 days
  back: number | null // after `stop`, when nearly all of it finds one again; null: not within 7 days
  lost: number // hours of work with no account, over the 7 days
  line: { at: number; left: number }[] // what the team has left, hourly, in Premium accounts
}

const windowOf = (login: Login, minutes: number): QuotaWindow | undefined => login.windows?.find((w) => w.minutes === minutes)
// Out of the forecast: a login that must sign in again, a frozen one (unless `unfreeze` names it), one with no week read.
export const takesPart = (login: Login, unfreeze?: string): boolean => !login.relogin && (login.hold !== 'frozen' || login.id === unfreeze) && !!windowOf(login, 10_080)

// The next 7 days at `perDay` Premium accounts a day: the login most urgent to spend goes first (a focus one
// before all), a full 5-hour window spends FULL_SHORT of the week, and a window past its reset starts empty.
export function forecast(logins: Login[], perDay: number, now: number, opts: { unfreeze?: string } = {}): Forecast {
  const accounts = logins.filter((l) => takesPart(l, opts.unfreeze)).map((l) => {
    const week = windowOf(l, 10_080)!
    const short = windowOf(l, 300)
    return {
      size: sizeOf(l),
      focus: l.hold === 'focus',
      week: usedOf(week, now),
      weekResets: week.resetsAt || now + WEEK,
      short: short ? usedOf(short, now) : 0,
      shortResets: short ? short.resetsAt || now + SHORT : now
    }
  })
  const missed: number[] = [] // per step, the share of its work no account took
  const line: Forecast['line'] = []
  const perStep = Math.max(0, perDay) / 96
  for (let i = 0; i < STEPS; i++) {
    const x = now + i * STEP
    for (const a of accounts) {
      while (a.weekResets <= x) {
        a.week = 0
        a.weekResets += WEEK
      }
      if (a.shortResets <= x) {
        a.short = 0
        a.shortResets = x + SHORT
      }
    }
    if (i % 4 === 0) line.push({ at: x, left: accounts.reduce((sum, a) => sum + (1 - a.week) * a.size, 0) })
    let need = perStep
    const urgency = (a: (typeof accounts)[number]): number => (a.focus ? 1e6 : 0) + (1 - a.week) / Math.max(0.01, (a.weekResets - x) / WEEK)
    for (const a of accounts.filter((a) => a.week < 1 && a.short < 1).sort((p, q) => urgency(q) - urgency(p))) {
      const part = Math.min(need / a.size, 1 - a.week, (1 - a.short) * FULL_SHORT)
      a.week += part
      a.short += part / FULL_SHORT
      need -= part * a.size
      if (need < 1e-9) break
    }
    missed.push(perStep > 0 ? Math.max(0, need) / perStep : 0)
  }
  const hour = (i: number): number => (missed[i]! + missed[i + 1]! + missed[i + 2]! + missed[i + 3]!) / 4
  // Back only once it holds for a few hours: a 5-hour window starting over buys an hour and stops again.
  const holds = (i: number): boolean => {
    return i + BACK_STEPS <= STEPS && missed.slice(i, i + BACK_STEPS).reduce((a, b) => a + b, 0) / BACK_STEPS < 0.1
  }
  let stop = -1
  let back = -1
  for (let i = 0; i < STEPS - 3; i++) {
    if (stop < 0 && hour(i) > 0.5) stop = i
    else if (stop >= 0 && hour(i) < 0.1 && holds(i)) {
      back = i
      break
    }
  }
  return {
    stop: stop < 0 ? null : now + stop * STEP,
    back: back < 0 ? null : now + back * STEP,
    lost: missed.reduce((a, b) => a + b, 0) / 4,
    line
  }
}

export type BestMove =
  | { kind: 'unfreeze'; id: string; lost: number; avoids: boolean } // `lost`: hours still without an account after it; `avoids`: no stop at all
  | { kind: 'less'; percent: number } // how much less to spend so the team never stops

// What helps most when the forecast stops; null when it doesn't. Unfreezing is named only when it saves
// more than an hour. The usual login's id is '': test `kind`, not `id`.
export function bestMove(logins: Login[], perDay: number, now: number): BestMove | null {
  const held = forecast(logins, perDay, now)
  if (held.stop === null) return null
  const freed = logins
    .filter((l) => l.hold === 'frozen' && takesPart(l, l.id))
    .map((l) => {
      const f = forecast(logins, perDay, now, { unfreeze: l.id })
      return { id: l.id, lost: f.lost, avoids: f.stop === null }
    })
    .sort((a, b) => a.lost - b.lost)[0]
  if (freed && freed.lost < held.lost - 1) return { kind: 'unfreeze', ...freed }
  let low = 0
  let high = 1
  for (let i = 0; i < 9; i++) {
    const mid = (low + high) / 2
    if (forecast(logins, perDay * mid, now).stop !== null) high = mid
    else low = mid
  }
  return { kind: 'less', percent: Math.ceil((1 - low) * 100) }
}

// Every account taking part is used up. One not read yet may still answer, so with it there this isn't known.
export const allOut = (logins: Login[], now: number): boolean => {
  const taking = logins.filter((l) => takesPart(l))
  const unread = logins.some((l) => !l.relogin && l.hold !== 'frozen' && !l.windows?.length)
  return taking.length > 0 && !unread && taking.every((l) => leftOf(l, now) <= 0)
}

// When the team has an account again: over the logins that take part, each one is back once its full windows
// have reset (the latest of their resets); the earliest of those. Null when a full window's reset isn't known.
export function backAt(logins: Login[], now: number): number | null {
  const times: number[] = []
  for (const l of logins) {
    if (!takesPart(l)) continue
    const full = (l.windows ?? []).filter((w) => usedOf(w, now) >= 1)
    if (full.some((w) => !(w.resetsAt > 0))) return null
    times.push(Math.max(now, ...full.map((w) => w.resetsAt)))
  }
  return times.length ? Math.min(...times) : null
}
