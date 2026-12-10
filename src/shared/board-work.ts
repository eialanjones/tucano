// Board work in progress, read the same way by the core (ver_quadro, the agent's context) and the screens:
// when a task in "doing" last gave news, and whether it went quiet.
import { L } from './lang'
import type { Task } from './types'

export const QUIET_WORK_MS = 24 * 60 * 60 * 1000 // a day in "doing" with no news and waiting on no one
export const MAX_PROGRESS_TEXT = 300
export const MAX_WAITING_ON = 120
// How long the person's ask for the delivery holds the button: past it with no answer, they may ask again.
export const ASK_WAIT_MS = 15 * 60 * 1000

// The person asked for the delivery a moment ago (askedAt) and nothing came back since (answeredAt: the agent's last
// word on the task after the ask, when the caller knows it).
export const askPending = (t: Pick<Task, 'askedAt' | 'state'>, now: number, answeredAt?: number): boolean =>
  t.state === 'doing' && t.askedAt !== undefined && now - t.askedAt < ASK_WAIT_MS && !(answeredAt !== undefined && answeredAt > t.askedAt)

// The longest a task may wait on the clock: past it, the wait is a forgotten task, not a wait.
export const MAX_CLOCK_MS = 14 * 24 * 60 * 60 * 1000

// On the clock: the task waits only for a time to come (progress.until). Nothing is asked of it before then: the
// board shows it apart, with the time it comes back, and no one presses its agent about it.
export const onClock = (t: Pick<Task, 'progress' | 'state'>, now: number): boolean =>
  t.progress?.until !== undefined && t.progress.until > now && t.state !== 'done' && t.state !== 'review'

// Work that takes its agent's attention now: in "doing", started, off the clock, and not waiting on someone.
// One per agent at a time when the dispatcher hands the work out (src/core/dispatch.ts).
export const activeWork = (t: Pick<Task, 'state' | 'workMessageId' | 'startedBy' | 'progress'>, now: number): boolean =>
  t.state === 'doing' && !!t.startedBy && !!t.workMessageId && !onClock(t, now) && !t.progress?.waitingOn

// A delivery that waits in "review" for the person only because no reviewer had looked yet, while the dispatcher has
// a reviewer agent: it is on its way to that reviewer (src/core/dispatch.ts sends them one at a time), not the person's
// to decide. `served`: the dispatcher's agents; `reviewerId`: its reviewer, when valid.
export const queuedForReviewer = (t: Pick<Task, 'state' | 'reviewStage' | 'delivery' | 'reviewerAgentId' | 'reviewNote' | 'reviewRound' | 'startedBy' | 'agentId'>, served: ReadonlySet<string>, reviewerId: string | undefined): boolean =>
  !!reviewerId && t.state === 'review' && t.reviewStage === 'person' && !!t.delivery && !t.reviewerAgentId && !t.reviewNote && !t.reviewRound && !!t.startedBy && served.has(t.startedBy) && t.agentId !== reviewerId

// A time an agent gives for the clock: an ISO 8601 date and time with its zone ("2026-12-04T15:35:00Z"), between a
// minute and MAX_CLOCK_MS from now.
export function parseClock(v: unknown, now: number): { until?: number; error?: string } {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return {}
  const s = typeof v === 'string' ? v.trim() : ''
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? Date.parse(s) : NaN
  const nowWords = L(` Agora são ${clockWords(now)}.`, ` It is now ${clockWords(now)}.`)
  if (!Number.isFinite(at)) return { error: L('Hora inválida: use data e hora com o fuso, como 2026-12-04T15:35:00Z.', 'Invalid time: use a date and time with its zone, like 2026-12-04T15:35:00Z.') + nowWords }
  if (at < now + 60_000) return { error: L('Essa hora já passou ou está a menos de um minuto: confira agora em vez de esperar.', 'That time has passed or is less than a minute away: check now instead of waiting.') + nowWords }
  if (at > now + MAX_CLOCK_MS) return { error: L('O relógio vai até 14 dias. Para mais que isso, devolva a tarefa e crie outra para depois.', 'The clock goes up to 14 days. For longer, return the task and create another for later.') + nowWords }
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
export const stuckWait = (t: Pick<Task, 'state' | 'progress'>): boolean => t.state === 'doing' && t.progress?.stuckAt !== undefined
