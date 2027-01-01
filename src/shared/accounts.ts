// Which login of a harness a reply runs on, and how much each has left.
// A harness has its usual login and the accounts added in Settings. In 'order' each agent stays on
// its own and moves on only when it runs out. In 'balance' a reply goes to the login with the most to
// spend before its budget (its longest window, the week on Claude) resets, so what is left at the reset
// isn't lost. The short window (5 hours on Claude) decides whether a login can take one more reply: it is
// forecast FORECAST_MIN minutes ahead (or to its reset, if sooner) from its use now and how fast replies
// are spending it (Login.load), and a login is entered only under ENTER_UNDER and left only past KEEP_UNDER,
// so no login is filled to its limit while another has room.
// A session lives in its login's folder: changing login sends the whole conversation again. So the
// login in use is kept until it is forecast to run out, another is clearly more urgent, or it is nearly out.
import type { Account, AccountHold, AccountLoad, AccountType, CodexQuota, EngineId, Quota, Settings } from './types'

export interface QuotaWindow {
  minutes: number
  utilization: number // 0..1
  resetsAt: number // ms; 0 when the CLI didn't say
}

// One login: the usual one (id '') or an account. `windows` is unset until it has reported them.
export interface Login {
  id: string
  account?: Account
  windows?: QuotaWindow[]
  at?: number // when the windows were read
  hold?: AccountHold // the admin's hold on it (settings.accountHolds); unset: none
  load?: AccountLoad // what it is doing now (settings.accountLoad); unset: nothing known, as if idle
  type?: AccountType // Claude only: the admin's word (settings.accountTypes), else the sign-in's, else Premium
  relogin?: true // its sign-in ran out: a person has to sign in again (settings.accountRelogin, src/shared/relogin.ts)
}

export const USUAL_LOGIN = ''
// The key of a login's check in settings.accountChecks: the usual logins of two harnesses share the id ''.
export const checkKey = (engine: EngineId, id: string): string => id || `usual:${engine}`
export const SWITCH_GAP = 0.15 // no longer used by the pick; only kept for the old tests
export const SWITCH_RATIO = 1.5 // how many times more urgent another login must be to take over from the one in use
export const SWITCH_MIN = 0.15 // a login takes over from the one in use only with this much of its budget left: less isn't worth sending the conversation again
export const STALE_MS = 6 * 60 * 60_000 // a reading older than this is read again: a frozen login's, and any login's outside balancing (a focus one)
export const BALANCE_STALE_MS = 60 * 60_000 // while balancing, a login that isn't frozen is read again after this: others use these accounts outside the app, and the 5-hour window moves fast
export const URGENCY_MAX = 100
export const NEARLY_OUT = 0.05 // with this little left, the login in use is given up
export const SPENT_MS = 30 * 60_000 // how long a login that hit its limit sits out, when no window was near its end
export const NEARLY_FULL = 0.9 // a window this used is the one a limit error is about
const FORECAST_MIN = 30 // minutes ahead the short window is forecast (cut at its reset, which empties it)
export const KEEP_UNDER = 0.92 // the login in use is kept while its forecast stays under this
export const ENTER_UNDER = 0.6 // a login is moved to only when its forecast, with one more reply on it, stays under this
const ROOMIER_BY = 0.3 // the login in use is forecast to fill up and none can be entered: it still gives way to one forecast this much lower (less made replies hop between full logins)
export const SIDE_UNDER = 0.7 // background work (memory, wiki) only takes a login whose short window is used less than this
export const SIDE_WAIT_MS = 2 * 60 * 60_000 // background work that waited this long takes any login with something left
export const RUN_RATE = 0.005 // points of the short window (0..1) one reply spends per minute; measured on 17/12/2026, used until readings show the real rate

export const quotaWindows = (q: Quota | CodexQuota | undefined): QuotaWindow[] | undefined => {
  if (!q) return undefined
  if ('windows' in q) return q.windows.length ? q.windows : undefined
  const windows = [...(q.fiveHour ? [{ minutes: 300, ...q.fiveHour }] : []), ...(q.sevenDay ? [{ minutes: 10_080, ...q.sevenDay }] : [])]
  return windows.length ? windows : undefined
}

// A window that already reset counts as empty: what it said was about the one before.
export const usedOf = (w: QuotaWindow, now: number): number => (w.resetsAt > 0 && w.resetsAt <= now ? 0 : Math.min(1, Math.max(0, w.utilization)))

// How much of its tightest window a login has left, 0..1. A login that never reported counts as
// full here, but isn't picked while another has reported (see pickLogin): the app checks it first.
export const leftOf = (login: Pick<Login, 'windows'>, now: number): number => (login.windows?.length ? 1 - Math.max(...login.windows.map((w) => usedOf(w, now))) : 1)

// All the accounts of a harness added up, window by window, against an even pace. Windows are matched by
// length (the 5-hour of one account with the 5-hour of the others); a length that fewer than two accounts
// reported says nothing about a sum, so it is left out. `pace` is where the average usage would be if it were
// spent evenly until the reset, so `used` past it means the accounts together run out before the window ends.
export interface Pace { minutes: number; used: number; pace: number; counted: number } // used, pace: 0..1
export const PACE_OVER = 3 // points past the pace the total may run before it counts as over
export const PACE_MIN_USED = 10 // below this many points used, a window that just opened is never over
export function paceOf(logins: Pick<Login, 'windows' | 'hold'>[], now: number): Pace[] {
  // A frozen login isn't the team's to spend (someone else needs it): it says nothing about the pace.
  const reported = logins.filter((l) => l.windows?.length && l.hold !== 'frozen')
  if (reported.length < 2) return []
  const groups = new Map<number, QuotaWindow[]>()
  for (const l of reported)
    for (const w of l.windows ?? []) {
      if (w.resetsAt <= 0) continue
      groups.set(w.minutes, [...(groups.get(w.minutes) ?? []), w])
    }
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
  const paces: Pace[] = [...groups.entries()]
    .filter(([, ws]) => ws.length >= 2)
    .map(([minutes, ws]) => ({
      minutes,
      used: mean(ws.map((w) => usedOf(w, now))),
      pace: mean(ws.map((w) => (w.resetsAt <= now ? 0 : Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / (w.minutes * 60_000)))))),
      counted: ws.length
    }))
    .sort((a, b) => a.minutes - b.minutes)
  return paces.filter((_, i) => i === 0 || i === paces.length - 1)
}

// The signed-in logins of a harness: the usual one first, then the accounts in the order they were added.
// The harnesses whose logins report how much they have left: only these are checked and balanced.
// Another harness's extra logins (Antigravity's) stay each with its own agents.
export const QUOTA_ENGINES = ['claude', 'codex'] as const
export type QuotaEngine = (typeof QUOTA_ENGINES)[number]
export const hasQuota = (engine: EngineId): engine is QuotaEngine => (QUOTA_ENGINES as readonly EngineId[]).includes(engine)

// A frozen login stays in the list: the usage screen shows it; pickLogin and the others leave it out.
export function loginsOf(settings: Pick<Settings, 'engines' | 'accounts' | 'quota' | 'codexQuota' | 'accountQuota' | 'accountHolds' | 'accountLoad'> & Partial<Pick<Settings, 'accountRelogin' | 'accountTypes' | 'accountPlanTypes'>>, engine: EngineId): Login[] {
  if (!hasQuota(engine)) return []
  const usualQuota = engine === 'claude' ? settings.quota : settings.codexQuota
  const hold = (id: string): { hold?: AccountHold } => {
    const h = settings.accountHolds?.[checkKey(engine, id)]
    return h ? { hold: h } : {}
  }
  const load = (id: string): { load?: AccountLoad } => {
    const l = settings.accountLoad?.[checkKey(engine, id)]
    return l ? { load: l } : {}
  }
  const relogin = (id: string): { relogin?: true } => (settings.accountRelogin?.[checkKey(engine, id)] !== undefined ? { relogin: true } : {})
  const type = (id: string): { type?: AccountType } => (engine === 'claude' ? { type: settings.accountTypes?.[checkKey(engine, id)] ?? settings.accountPlanTypes?.[checkKey(engine, id)] ?? 'premium' } : {})
  const usual = { windows: quotaWindows(usualQuota), at: usualQuota?.at, ...type(USUAL_LOGIN), ...hold(USUAL_LOGIN), ...load(USUAL_LOGIN), ...relogin(USUAL_LOGIN) }
  return [
    ...(settings.engines[engine]?.loggedIn ? [{ id: USUAL_LOGIN, ...usual }] : []),
    ...(settings.accounts ?? [])
      .filter((a) => a.engine === engine && a.loggedIn)
      .map((a) => ({ id: a.id, account: a, windows: quotaWindows(settings.accountQuota?.[a.id]), at: settings.accountQuota?.[a.id]?.at, ...type(a.id), ...hold(a.id), ...load(a.id), ...relogin(a.id) }))
  ]
}

// Whether a login can be frozen: another signed-in login of the harness has to stay unfrozen, or nothing could answer.
export const canFreeze = (logins: Login[], id: string): boolean => logins.some((l) => l.id !== id && l.hold !== 'frozen')

// A login's budget: its longest window (the week on Claude). The others are short ones that only limit the speed.
export const budgetOf = (login: Pick<Login, 'windows'>): QuotaWindow | undefined =>
  login.windows?.length ? login.windows.reduce((a, b) => (b.minutes > a.minutes ? b : a)) : undefined

// How fast the budget must be spent for none of it to be left at the reset: what is left over the share of
// the window still ahead. 1 is on pace, above 1 a surplus that would be lost, below 1 already spent ahead.
export function urgencyOf(login: Pick<Login, 'windows'>, now: number): number {
  const budget = budgetOf(login)
  if (!budget) return 0
  const left = 1 - usedOf(budget, now)
  const ahead = budget.resetsAt <= now ? 1 : Math.min(1, (budget.resetsAt - now) / (budget.minutes * 60_000))
  return Math.min(URGENCY_MAX, Math.max(0, left / Math.max(ahead, 1 / URGENCY_MAX)))
}

// How much the tightest short window (any but the budget) has left, 0..1; 1 when there is none.
export function shortLeftOf(login: Pick<Login, 'windows'>, now: number): number {
  const budget = budgetOf(login)
  const shorts = (login.windows ?? []).filter((w) => w !== budget)
  return shorts.length ? Math.min(...shorts.map((w) => 1 - usedOf(w, now))) : 1
}

// The windows a forecast looks at: the short ones (any but the budget). A login whose only window is a short
// one (the budget itself is at most a day long, as on a plan with just the 5 hours) forecasts on that one.
export function shortWindowsOf(login: Pick<Login, 'windows'>): QuotaWindow[] {
  const budget = budgetOf(login)
  const shorts = (login.windows ?? []).filter((w) => w !== budget)
  return shorts.length ? shorts : budget && budget.minutes <= 24 * 60 ? [budget] : []
}

// The use the tightest short window is expected to reach FORECAST_MIN minutes from now, or at its reset if that
// comes first (it is empty after). Replies already running spend it at the login's measured rate (load.perMinute,
// at least RUN_RATE each); `extra` more replies that are about to start add one reply's rate each. Other people
// using the account outside the app show up in perMinute even with nothing running. Not clamped: past 1 it
// means the window runs out. A window past its reset counts as unused, and an unknown reset as the full time ahead.
// 0 for a login with no short window.
export function forecastOf(login: Pick<Login, 'windows' | 'load'>, now: number, extra = 0): number {
  const windows = shortWindowsOf(login)
  if (!windows.length) return 0
  const clean = (n: number | undefined): number => (n !== undefined && Number.isFinite(n) && n > 0 ? n : 0)
  const running = Math.floor(clean(login.load?.running))
  const perMinute = clean(login.load?.perMinute)
  const perReply = Math.max(RUN_RATE, running > 0 ? perMinute / running : 0)
  const rate = (running > 0 ? Math.max(perMinute, running * RUN_RATE) : perMinute) + clean(extra) * perReply
  return Math.max(
    ...windows.map((w) => {
      if (w.resetsAt > 0 && w.resetsAt <= now) return rate * FORECAST_MIN
      const ahead = w.resetsAt > 0 ? Math.min(FORECAST_MIN, (w.resetsAt - now) / 60_000) : FORECAST_MIN
      return usedOf(w, now) + rate * ahead
    })
  )
}

// Why a reply leaves the login it last ran on, for the log: 'limit' when it is out or gone, 'forecast' when
// it is forecast to fill up (or its budget is nearly spent), else another login is simply more urgent.
export function switchReason(current: Login | undefined, now: number): 'limit' | 'forecast' | 'urgency' {
  if (!current || leftOf(current, now) <= 0) return 'limit'
  const budget = budgetOf(current)
  return (budget && 1 - usedOf(budget, now) <= NEARLY_OUT) || forecastOf(current, now, 1) >= KEEP_UNDER ? 'forecast' : 'urgency'
}

// Whether a live login can take a reply: more than NEARLY_OUT of its budget left, and its forecast with this
// reply on it under ENTER_UNDER (it fills up in time, not just now). pickLogin adds its own SWITCH_MIN rule.
export function canEnter(login: Login, now: number): boolean {
  const budget = budgetOf(login)
  return !!budget && 1 - usedOf(budget, now) > NEARLY_OUT && forecastOf(login, now, 1) < ENTER_UNDER
}

// The login a reply should run on, balancing. `current`: the one this agent used last, kept while it is live,
// has more than NEARLY_OUT of its budget, is forecast (with this reply on it) under KEEP_UNDER, and no other
// login that can be entered is SWITCH_RATIO times more urgent. `prefer`: the agent's own, which wins a tie.
// A login can be entered when it has more than NEARLY_OUT of its budget and its forecast with this reply
// stays under ENTER_UNDER (it fills up in time, not just now). Among those the most urgent wins (what is left
// of its budget over the time to its reset), discounted when its short window is forecast fuller.
// A login takes over from one still usable only with SWITCH_MIN of its budget left (see canEnter). None can be entered:
// the one in use stays while it has more than NEARLY_OUT left, unless another is forecast ROOMIER_BY
// lower; else the login with the lowest forecast.
// `skip`: the ones that already failed in this reply. Undefined when none is left to try.
// Only a login whose windows are known is weighed: one that never reported waits for its check. It is
// used when every known one is out, and a spent one only when there is nothing else.
// A frozen login is never returned, not even as a last resort. A focus login with anything left wins at once:
// it bypasses the one in use, the switch ratio and the nearly-out cut, so it is spent right down to its limit.
// The caller counts the reply it is placing as not running yet: the forecast adds it (extra 1).
export function pickLogin(logins: Login[], opts: { now: number; current?: string; prefer?: string; skip?: ReadonlySet<string> }): Login | undefined {
  const left0 = logins.filter((l) => l.hold !== 'frozen' && !opts.skip?.has(l.id))
  const focus = left0.find((l) => l.hold === 'focus' && leftOf(l, opts.now) > 0)
  if (focus) return focus
  const live = left0.filter((l) => l.windows?.length && leftOf(l, opts.now) > 0)
  const unknown = left0.filter((l) => !l.windows?.length)
  const open = live.length ? live : unknown.length ? unknown : left0
  if (!open.length) return undefined
  const left = (l: Login): number => leftOf(l, opts.now)
  const rank = (l: Login): number => (l.id === opts.prefer ? 0 : l.id === opts.current ? 1 : 2)
  if (!live.length) return open.reduce((a, b) => (left(b) > left(a) || (left(b) === left(a) && rank(b) < rank(a)) ? b : a))
  const current = live.find((l) => l.id === opts.current)
  const budgetLeft = (l: Login): number => 1 - usedOf(budgetOf(l)!, opts.now)
  const forecast = (l: Login): number => forecastOf(l, opts.now, 1)
  const urgency = (l: Login): number => urgencyOf(l, opts.now)
  const canStay = !!current && left(current) > NEARLY_OUT
  // Against a login still usable, only one with enough budget left is worth the switch.
  const pool = live.filter((l) => canEnter(l, opts.now) && (l === current || !canStay || budgetLeft(l) >= SWITCH_MIN))
  if (current && budgetLeft(current) > NEARLY_OUT && forecast(current) < KEEP_UNDER) {
    const overtaken = pool.some((o) => o !== current && (urgency(current) > 0 ? urgency(o) >= urgency(current) * SWITCH_RATIO : urgency(o) > 0))
    if (!overtaken) return current
  }
  // None can be entered: stay while there is anything to stay on and none is much roomier, else the lowest forecast.
  if (!pool.length) {
    const lowest = (from: Login[]): Login => from.reduce((a, b) => (forecast(b) < forecast(a) || (forecast(b) === forecast(a) && (rank(b) < rank(a) || (rank(b) === rank(a) && left(b) > left(a)))) ? b : a))
    if (!canStay) return lowest(live)
    const roomier = live.filter((l) => budgetLeft(l) >= SWITCH_MIN && forecast(l) < KEEP_UNDER && forecast(l) <= forecast(current) - ROOMIER_BY)
    return roomier.length ? lowest(roomier) : current
  }
  const score = (l: Login): number => urgency(l) * (1 - 0.5 * Math.min(1, forecast(l)))
  return pool.reduce((a, b) => {
    if (Math.abs(score(b) - score(a)) > 1e-9) return score(b) > score(a) ? b : a
    return rank(b) < rank(a) || (rank(b) === rank(a) && left(b) > left(a)) ? b : a
  })
}

// The login background work (memory, wiki, titles, documents) runs on, balancing: it never takes a login
// that replies need. Heavy work (the default) takes the live login with the lowest forecast among those whose
// short window is used less than SIDE_UNDER and with more than NEARLY_OUT of the budget; none: undefined, and
// the work waits. `light` work, or work that `waited` (SIDE_WAIT_MS), takes any login with something left.
// Frozen never; a focus login with anything left wins, as for a reply. A login that never reported is used
// only when none has reported at all. Undefined when nothing fits.
export function pickSideLogin(logins: Login[], opts: { now: number; skip?: ReadonlySet<string>; light?: boolean; waited?: boolean }): Login | undefined {
  const left0 = logins.filter((l) => l.hold !== 'frozen' && !opts.skip?.has(l.id))
  const focus = left0.find((l) => l.hold === 'focus' && leftOf(l, opts.now) > 0)
  if (focus) return focus
  if (!left0.some((l) => l.windows?.length)) return left0[0]
  const live = left0.filter((l) => l.windows?.length && leftOf(l, opts.now) > 0)
  const shortUsed = (l: Login): number => Math.max(0, ...shortWindowsOf(l).map((w) => usedOf(w, opts.now)))
  const fits = opts.light || opts.waited ? live : live.filter((l) => shortUsed(l) < SIDE_UNDER && 1 - usedOf(budgetOf(l)!, opts.now) > NEARLY_OUT)
  if (!fits.length) return undefined
  const forecast = (l: Login): number => forecastOf(l, opts.now, 0)
  return fits.reduce((a, b) => (forecast(b) < forecast(a) || (forecast(b) === forecast(a) && leftOf(b, opts.now) > leftOf(a, opts.now)) ? b : a))
}

// The login to use instead of `id` for work that names a login outside pickLogin (a reserve, the router, a
// side job). With no hold on the harness it is `id` itself. A focus login with anything left takes it over;
// else `id` stays unless frozen, and then the best of the others. Undefined: `id` is frozen and nothing else
// is usable (every other is frozen, skipped or not signed in), so the work must not run.
export function heldLogin(settings: Pick<Settings, 'engines' | 'accounts' | 'quota' | 'codexQuota' | 'accountQuota' | 'accountHolds'>, engine: EngineId, id: string, opts: { now: number; skip?: ReadonlySet<string> }): Login | undefined {
  const own: Login = { id, ...(id ? { account: (settings.accounts ?? []).find((a) => a.id === id) } : {}) }
  if (!hasQuota(engine)) return own
  const logins = loginsOf(settings, engine)
  const ownHold = settings.accountHolds?.[checkKey(engine, id)]
  if (!ownHold && !logins.some((l) => l.hold)) return own
  const focus = logins.find((l) => l.hold === 'focus' && !opts.skip?.has(l.id) && leftOf(l, opts.now) > 0)
  if (focus) return focus
  if (ownHold !== 'frozen') return own
  return pickLogin(logins, { now: opts.now, skip: opts.skip })
}

// A Claude login that just said it hit its limit: the window that was nearly full is full until it
// resets, so the login is passed over and shows as out. When no window was near its end (a passing
// "too many requests", or nothing known yet), it sits out SPENT_MS only.
export function spentQuota(prev: Quota | undefined, now: number): Quota {
  const near = (['fiveHour', 'sevenDay'] as const).filter((k) => !!prev?.[k] && prev[k]!.utilization >= NEARLY_FULL && prev[k]!.resetsAt > now)
  const full = near.sort((a, b) => prev![b]!.utilization - prev![a]!.utilization)[0]
  if (full) return { ...prev, [full]: { utilization: 1, resetsAt: prev![full]!.resetsAt }, at: now }
  return { ...prev, fiveHour: { utilization: 1, resetsAt: now + SPENT_MS }, at: now }
}
