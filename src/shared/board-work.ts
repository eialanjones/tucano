// Board work in progress, read the same way by the core (ver_quadro, the agent's context) and the screens:
// when a task in "doing" last gave news, and whether it went quiet.
import { L } from './lang'
import type { Task, TrainPr } from './types'

export const QUIET_WORK_MS = 24 * 60 * 60 * 1000 // a day in "doing" with no news and waiting on no one
export const MAX_PROGRESS_TEXT = 300
export const MAX_WAITING_ON = 120
// How long the person's ask for the delivery holds the button: past it with no answer, they may ask again.
export const ASK_WAIT_MS = 15 * 60 * 1000

// The person asked for the delivery a moment ago (askedAt) and nothing came back since (answeredAt: the agent's last
// word on the task after the ask, when the caller knows it).
export const askPending = (t: Pick<Task, 'askedAt' | 'state'>, now: number, answeredAt?: number): boolean =>
  t.state === 'doing' && t.askedAt !== undefined && now - t.askedAt < ASK_WAIT_MS && !(answeredAt !== undefined && answeredAt > t.askedAt)

// A task the person it was given to could not do: it came back to the board's owner, who now holds it. `progress.about`
// is who gave up (a pass-on note has none, and an agent's wait always has a `kind`).
export const cameBack = (t: Pick<Task, 'owner' | 'personId' | 'state' | 'progress'>): boolean => !!t.personId && t.personId === t.owner && t.state !== 'done' && !!t.progress?.about && !t.progress.kind

// The longest a task may wait on the clock: past it, the wait is a forgotten task, not a wait.
export const MAX_CLOCK_MS = 14 * 24 * 60 * 60 * 1000

// On the clock: the task waits only for a time to come (progress.until). Nothing is asked of it before then: the
// board shows it apart, with the time it comes back, and no one presses its agent about it.
export const onClock = (t: Pick<Task, 'progress' | 'state'>, now: number): boolean =>
  t.progress?.until !== undefined && t.progress.until > now && t.state !== 'done' && t.state !== 'review'

// Prepared: in "doing", merged, and only waiting for the release train to reach production (progress.kind 'train' with
// its waitingOn). It shows in the board's "Preparado" column; the agent is called when the train leaves
// (src/core/board-train.ts) or, if the task has a clock, at its time. That call clears waitingOn, so the card goes
// back to "Fazendo" as the agent's work. While prepared it is not active work: the dispatcher gives its agent another task.
// A train wait that got stuck (stuckWait) is not prepared: it stays in Fazendo, with its stuck controls.
export const onTrain = (t: Pick<Task, 'progress' | 'state'>): boolean => t.state === 'doing' && t.progress?.kind === 'train' && !!t.progress.waitingOn && !stuckWait(t)

// Work that takes its agent's attention now: in "doing", started, off the clock, and not waiting on someone.
// One per agent at a time when the dispatcher hands the work out (src/core/dispatch.ts).
export const activeWork = (t: Pick<Task, 'state' | 'workMessageId' | 'startedBy' | 'progress'>, now: number): boolean =>
  t.state === 'doing' && !!t.startedBy && !!t.workMessageId && !onClock(t, now) && !t.progress?.waitingOn

// A delivery that waits in "review" for the person only because no reviewer had looked yet, while the dispatcher has
// a reviewer agent: it is on its way to that reviewer (src/core/dispatch.ts sends them one at a time), not the person's
// to decide. `team`: every team agent (the one that started it must be one); `reviewerId`: who would check it, when valid.
export const queuedForReviewer = (t: Pick<Task, 'state' | 'reviewStage' | 'delivery' | 'reviewerAgentId' | 'reviewNote' | 'reviewRound' | 'startedBy' | 'agentId'>, team: ReadonlySet<string>, reviewerId: string | undefined): boolean =>
  !!reviewerId && t.state === 'review' && t.reviewStage === 'person' && !!t.delivery && !t.reviewerAgentId && !t.reviewNote && !t.reviewRound && !!t.startedBy && team.has(t.startedBy) && t.agentId !== reviewerId

// A time an agent gives for the clock: an ISO 8601 date and time with its zone ("2026-12-04T15:35:00Z"), between a
// minute and MAX_CLOCK_MS from now.
export function parseClock(v: unknown, now: number): { until?: number; error?: string } {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return {}
  const s = typeof v === 'string' ? v.trim() : ''
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? Date.parse(s) : NaN
  const nowWords = L('shared.boardWork.itIsNowClockwords', { clockWords: clockWords(now) })
  if (!Number.isFinite(at)) return { error: L('shared.boardWork.invalidTimeUseADateAndTime') + nowWords }
  if (at < now + 60_000) return { error: L('shared.boardWork.thatTimeHasPassedOrIsLess') + nowWords }
  if (at > now + MAX_CLOCK_MS) return { error: L('shared.boardWork.clockGoesUpTo14DaysForLonger') + nowWords }
  return { until: at }
}

// A clock time as agents read it: UTC, so every agent and server reads the same time.
export const clockWords = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

// The last time the work said something: its start, or the agent's last word on it.
export const lastNews = (t: Pick<Task, 'progress' | 'startedAt' | 'createdAt'>): number => Math.max(t.progress?.at ?? 0, t.startedAt ?? t.createdAt)

// How long a task in "doing" has been quiet, when that is past QUIET_WORK_MS; undefined otherwise.
// Work that waits on someone isn't quiet: the board says who it waits on instead.
export function quietFor(t: Pick<Task, 'state' | 'workMessageId' | 'progress' | 'startedAt' | 'createdAt'>, now: number): number | undefined {
  if (t.state !== 'doing' || !t.workMessageId || t.progress?.waitingOn || t.progress?.until !== undefined) return undefined
  const ms = now - lastNews(t)
  return ms > QUIET_WORK_MS ? ms : undefined
}

// Clock wakes in a row on the same wait (kind and about) before the app stops waking the agent and tells the person.
export const WAIT_MAX_ROUNDS = 3
// A task whose agent stopped checking: it waited WAIT_MAX_ROUNDS times on the same thing (src/core/board-wait.ts).
export function stuckWait(t: Pick<Task, 'state' | 'progress'>): boolean {
  return t.state === 'doing' && t.progress?.stuckAt !== undefined
}

// On hold ("Aguardando"): in "doing", off the release train and not stuck, and it only waits: for a time (the clock) or for
// another board task (kind 'task' with its blockedBy and waitingOn). Nothing is asked of its agent meanwhile: the app wakes
// it at the time or when the other task is accepted. The board's "Aguardando" column and ver_quadro use this one rule.
// Train waits stay in "Preparado" (onTrain); a stuck wait stays in "Fazendo" with its controls (stuckWait).
export function onHold(t: Pick<Task, 'state' | 'progress' | 'blockedBy'>, now: number): boolean {
  if (t.state !== 'doing' || onTrain(t) || stuckWait(t)) return false
  return onClock(t, now) || (t.progress?.kind === 'task' && !!t.blockedBy && !!t.progress.waitingOn)
}

// A PR as people read it ("web #718"), and a card's list of them: the first two, then "+N" for the rest.
export const prLabel = (p: TrainPr): string => `${p.repo} #${p.n}`
export const prsWords = (prs: TrainPr[]): string => prs.slice(0, 2).map(prLabel).join(', ') + (prs.length > 2 ? ` +${prs.length - 2}` : '')
