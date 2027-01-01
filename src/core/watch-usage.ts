// The watch's usage screen: what the agents this person sees spent today, and the pace of the Claude
// logins. Counted the way the desktop's Uso e limites does (src/core/usage.ts). Wire shapes: src/shared/watch.ts.
import { L } from '../shared/lang'
import { PACE_MIN_USED, PACE_OVER, budgetOf, loginsOf, paceOf, urgencyOf, usedOf, type Login, type QuotaWindow } from '../shared/accounts'
import { allOut, forecast, takesPart } from '../shared/account-forecast'
import { countedTokens, type Person, type Settings } from '../shared/types'
import type { WatchUsage, WatchUsageLogin, WatchUsageWindow } from '../shared/watch'
import { agentsFor } from './access-policy'
import type { Db } from './db'
import { agentHex, avatarOf } from './watch'

const DAY = 86_400_000
const SPARE_MIN = 0.15 // a login has this much of its budget left to be worth naming
const SPARE_WITHIN = DAY // and its budget resets within this
const STOP_WITHIN = 2 * DAY // a forecast stop this close is over the pace

const familyOf = (model: string): string => {
  const m = model.toLowerCase()
  return ['opus', 'sonnet', 'haiku'].find((f) => m.includes(f)) ?? model
}

const windowOf = (w: QuotaWindow | undefined, now: number): WatchUsageWindow | null =>
  w ? { minutes: w.minutes, used: usedOf(w, now), pace: w.resetsAt <= now ? 0 : Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / (w.minutes * 60_000))), resetsAt: Math.max(0, w.resetsAt) } : null

export function watchUsage(db: Db, person: Person, settings: Settings, now: number, tz: number): WatchUsage {
  const start = Math.floor((now + tz * 60_000) / DAY) * DAY - tz * 60_000
  const weekStart = start - 6 * DAY
  const seen = new Map(agentsFor(db, person, db.agents()).filter((a) => !a.deleted).map((a) => [a.id, a]))
  const receipts = db.receiptsSince(weekStart - DAY).filter((r) => seen.has(r.agentId))

  const week = Array.from({ length: 7 }, (_, i) => ({ start: weekStart + i * DAY, tokens: 0 }))
  const perAgent = new Map<string, { tokens: number; apiUsd: number }>()
  const perModel = new Map<string, number>()
  let total = 0
  let apiUsd = 0
  let sameHourYesterday = 0
  for (const r of receipts) {
    const t = countedTokens(r)
    if (r.at >= start - DAY && r.at <= now - DAY) sameHourYesterday += t
    if (r.at < weekStart || r.at > now) continue
    week[Math.min(6, Math.floor((r.at - weekStart) / DAY))]!.tokens += t
    if (r.at < start) continue
    total += t
    apiUsd += r.apiCostUsd ?? 0
    const a = perAgent.get(r.agentId) ?? { tokens: 0, apiUsd: 0 }
    a.tokens += t
    a.apiUsd += r.apiCostUsd ?? 0
    perAgent.set(r.agentId, a)
    const f = familyOf(r.model)
    perModel.set(f, (perModel.get(f) ?? 0) + t)
  }
  const agents = [...perAgent]
    .filter(([, v]) => v.tokens > 0)
    .map(([id, v]) => {
      const a = seen.get(id)!
      return { id, name: a.name, color: agentHex(a), avatar: avatarOf(a), tokens: v.tokens, apiUsd: v.apiUsd }
    })
    .sort((x, y) => y.tokens - x.tokens)
  const day = {
    start,
    total,
    apiUsd,
    sameHourYesterday,
    agents,
    week,
    models: [...perModel].map(([name, n]) => ({ name, share: total > 0 ? n / total : 0 })).sort((x, y) => y.share - x.share)
  }

  const logins = loginsOf(settings, 'claude')
  const paces = paceOf(logins, now)
  const windows = paces.map((p) => {
    const resets = logins.filter((l) => l.hold !== 'frozen').flatMap((l) => (l.windows ?? []).filter((w) => w.minutes === p.minutes && w.resetsAt > now).map((w) => w.resetsAt))
    return { ...p, firstResetAt: resets.length ? Math.min(...resets) : 0 }
  })
  // Over: every login taking part is used up, or (with the 3-day pace measured) a forecast stop is close by;
  // without the pace, the accounts added up against an even pace.
  const taking = logins.filter((l) => takesPart(l))
  const perDay = settings.accountPace?.avg
  const stop = perDay !== undefined && perDay > 0 && taking.length ? forecast(logins, perDay, now).stop : undefined
  const spentOut = allOut(logins, now)
  const over =
    spentOut ||
    (stop !== undefined
      ? stop !== null && stop - now <= STOP_WITHIN
      : paces.some((p) => {
          const usedPct = Math.round(p.used * 100)
          return usedPct >= PACE_MIN_USED && -(Math.round(p.pace * 100) - usedPct) > PACE_OVER
        }))
  const name = (l: Login): string => l.account?.name ?? L('core.watchUsage.usualOne')
  const reported: WatchUsageLogin[] = logins.map((l) => {
    const budget = budgetOf(l)
    return {
      id: l.id,
      name: name(l),
      // a budget that is only the 300-minute window is already shown as `short`
      week: budget && budget.minutes > 300 ? windowOf(budget, now) : null,
      short: windowOf(l.windows?.find((w) => w.minutes === 300), now),
      readAt: l.at ?? null
    }
  })
  return { now, day, pace: { windows, verdict: windows.length ? (over ? 'over' : 'ok') : null, logins: reported, spare: spareOf(logins, settings, now, name) } }
}

// The login whose budget is about to reset with the most left: only when balancing would spend it first.
function spareOf(logins: Login[], settings: Settings, now: number, name: (l: Login) => string): WatchUsage['pace']['spare'] {
  if (settings.accountUse !== 'balance') return null
  // A frozen login isn't the team's to spend; with a focus, only that one is spent first, so only it can be the spare.
  const focus = logins.find((l) => l.hold === 'focus')
  const open = focus ? [focus] : logins.filter((l) => l.hold !== 'frozen')
  if (!open.length) return null
  const top = open.reduce((a, b) => (urgencyOf(b, now) > urgencyOf(a, now) ? b : a))
  const budget = budgetOf(top)
  if (!budget || budget.resetsAt <= now || budget.resetsAt - now > SPARE_WITHIN) return null
  const left = 1 - usedOf(budget, now)
  return left >= SPARE_MIN ? { loginId: top.id, name: name(top), left, resetsAt: budget.resetsAt } : null
}
