// The board's pace right now, from the settings: what a person paused or stopped, a change for a while (boardHold), the
// hours (boardPlan) and the quota brake, in that order. The only place that says it: the core and the screen ask here.
import { PRESETS, scheduled, SPEEDS, type BoardPlan, type Change, type Doing, type Pace, type Speed } from './board-hours'
import { loginsOf, usedOf } from './accounts'
import type { Rhythm, Settings } from './types'

export interface BoardHold {
  pace: Rhythm
  until: number | null // ms; null: until someone changes it
}
// What one agent checks. Work with no code in it goes to any of them.
export type CheckPart = 'all' | 'backend' | 'sites'
export interface BoardChecker {
  id: string
  part: CheckPart
}

export const DEFAULT_PLAN: BoardPlan = { mode: 'always', week: PRESETS.office, tz: 'America/Sao_Paulo', urgent: true, review: true, speeds: SPEEDS, brake: null, own: {}, head: true }
export const planOf = (s: Pick<Settings, 'boardPlan'>): BoardPlan => s.boardPlan ?? DEFAULT_PLAN

// Who checks the deliveries, in order. Until the list is saved: the two reviewers of before, the second for the sites.
export function checkersIn(s: Pick<Settings, 'boardCheckers' | 'rhythmReviewer' | 'rhythmSiteReviewer'>): BoardChecker[] {
  if (s.boardCheckers) return s.boardCheckers
  const { rhythmReviewer: first, rhythmSiteReviewer: sites } = s
  if (!first) return []
  return sites && sites !== first ? [{ id: first, part: 'backend' }, { id: sites, part: 'sites' }] : [{ id: first, part: 'all' }]
}
// The same list in the two old fields, so an older version still finds someone to check.
export function oldReviewers(list: BoardChecker[]): Pick<Settings, 'rhythmReviewer' | 'rhythmSiteReviewer'> {
  const first = list.find((c) => c.part !== 'sites') ?? list[0]
  const sites = list.find((c) => c.id !== first?.id && c.part !== 'backend')
  return { rhythmReviewer: first?.id ?? null, rhythmSiteReviewer: sites?.id ?? null }
}

type QuotaSettings = Pick<Settings, 'engines' | 'accounts' | 'quota' | 'codexQuota' | 'accountQuota' | 'accountHolds' | 'accountLoad' | 'accountRelogin'>
// How much of the 5-hour window the Claude login with the most room has used (0..100). Nothing read: undefined.
export function quotaUsed(s: QuotaSettings, now: number): number | undefined {
  if (!s.engines) return undefined
  const used = loginsOf(s, 'claude').filter((l) => l.hold !== 'frozen' && !l.relogin).flatMap((l) => l.windows?.filter((w) => w.minutes === 300).map((w) => usedOf(w, now)) ?? [])
  return used.length ? Math.min(...used) * 100 : undefined
}

export interface BoardNow {
  doing: Doing | 'stop' | 'paused' // 'off': outside the hours
  plan: BoardPlan
  closed: boolean // outside the hours, also with the board stopped then: what waits for them goes on waiting
  hold: BoardHold | null // the change for a while in force
  braked: boolean // the quota brake turned Fast into Normal
  next?: Change // when the hours change it, whatever is in force now
  nextAt?: number
}
export type NowSettings = Pick<Settings, 'paused' | 'rhythm' | 'boardPlan' | 'boardHold'> & QuotaSettings

export function boardNow(s: NowSettings, now: number): BoardNow {
  const plan = planOf(s)
  const hold = s.boardHold && (s.boardHold.until === null || s.boardHold.until > now) ? s.boardHold : null
  const sch = plan.mode === 'week' ? scheduled(plan.week, now, plan.tz) : undefined
  const base = s.rhythm ?? 'stop'
  const doing = s.paused ? 'paused' : hold ? hold.pace : base === 'stop' ? 'stop' : sch ? sch.now : base
  const braked = plan.brake !== null && (doing === 'fast' || (doing === 'normal' && Object.values(plan.own).includes('fast'))) && (quotaUsed(s, now) ?? 0) >= plan.brake
  return {
    doing: braked && doing === 'fast' ? 'normal' : doing,
    closed: doing === 'off' || (doing === 'stop' && sch?.now === 'off'),
    plan, hold, braked,
    // To the minute the hours turn, not that many minutes from now.
    ...(sch?.next ? { next: sch.next, nextAt: now - (now % 60_000) + sch.next.inMin * 60_000 } : {})
  }
}
// The pace and the numbers of one agent. Outside the hours (an urgent task) it goes at the normal pace, unless it has its own.
export function paceFor(n: BoardNow, agentId: string): { pace: Pace; speed: Speed } {
  const own = n.plan.own[agentId] ?? (n.doing === 'fast' ? 'fast' : 'normal')
  const pace: Pace = n.braked ? 'normal' : own
  return { pace, speed: n.plan.speeds[pace] }
}
