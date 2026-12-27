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
// A train wait that got stuck (stuckWait) is not prepared: it shows in "Aguardando", with its stuck controls.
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

// Clock wakes in a row on the same wait (kind and about) before the app stops waking the agent: the area's head takes the task, or the person is told.
export const WAIT_MAX_ROUNDS = 3
// A task whose agent stopped checking: it waited WAIT_MAX_ROUNDS times on the same thing (src/core/board-wait.ts).
export function stuckWait(t: Pick<Task, 'state' | 'progress'>): boolean {
  return t.state === 'doing' && t.progress?.stuckAt !== undefined
}

// The longest a task stays in "Fazendo" only waiting for a time, counted from when the wait began.
export const SHORT_WAIT_MS = 60 * 60 * 1000

// On hold ("Aguardando"): in "doing", off the release train, and nobody is expected to work on it for a while: another board
// task blocks it, its wait got stuck (stuckWait), it waits on someone with no time to come back, or it is on the clock for
// more than SHORT_WAIT_MS (the whole wait, renewals included). A shorter clock stays in "Fazendo", shown as a short wait.
// The board's columns and ver_quadro use this one rule; the dispatcher does not (activeWork frees the agent either way).
// Train waits stay in "Preparado" (onTrain).
export function onHold(t: Pick<Task, 'state' | 'progress' | 'blockedBy'>, now: number): boolean {
  if (t.state !== 'doing' || onTrain(t)) return false
  if (t.blockedBy || stuckWait(t)) return true
  const p = t.progress
  if (!p) return false
  if (p.until === undefined) return !!p.waitingOn
  const since = p.since ?? p.at
  return p.until > now && (p.until - since > SHORT_WAIT_MS || now - since > SHORT_WAIT_MS)
}

// A freeze everyone waits on ("Parada: backend até segunda"): an ordinary task, told apart by how its title starts
// (after its marks, as in "P1 · T2 · Parada: …"). Cards
// wait on it with blockedBy, so ending it wakes them all. It is never work: not handed out, not started.
export const isPause = (t: Pick<Task, 'title'>): boolean => /^\s*(?:[[(]?[pt]\d[\])]?\s*[·:–—-]?\s*){0,3}(parada|pause)\s*:/i.test(t.title)

// Whether `text` names a teammate: its first or full name, as a whole word, ignoring case and accents (never the words for "the person").
export function namesAgent(text: string, name: string): boolean {
  const words = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  const t = ` ${words(text)} `
  const full = words(name).trim()
  const first = full.split(' ')[0] ?? ''
  return [full, first].some((n) => n.length > 1 && t.includes(` ${n} `))
}

// Not started and can't start yet: it is a pause, another open task comes first, or its time hasn't come. It shows in "Aguardando",
// so "A fazer" holds only what can start now.
export const startsLater = (t: Pick<Task, 'title' | 'state' | 'progress' | 'blockedBy' | 'suggestedBy' | 'routineId'>, tasks: Pick<Task, 'id' | 'state'>[], now: number): boolean =>
  !t.state && !t.suggestedBy && !t.routineId && (isPause(t) || onClock(t, now) || (!!t.blockedBy && tasks.some((x) => x.id === t.blockedBy && x.state !== 'done')))

// Back in "A fazer" after it was started (src/core/board-return.ts): its agent goes on from where it stopped, in the
// same thread. Only that agent gets it.
export const returnedWork = (t: Pick<Task, 'state' | 'workMessageId' | 'progress' | 'agentId' | 'personId'>): boolean =>
  (!t.state || t.state === 'todo') && !!t.workMessageId && !!t.agentId && !t.personId && t.progress?.back !== undefined

// Turns ended without handing in after which the app stops starting the task again by itself.
export const MAX_BACKS = 3
export const gaveUp = (t: Parameters<typeof returnedWork>[0]): boolean => returnedWork(t) && (t.progress?.back ?? 0) >= MAX_BACKS

// The count of returns, to keep on a progress written anew: without it the task would go round for ever.
export const carriedBack = (p: Task['progress']): { back?: number } => (p?.back !== undefined ? { back: p.back } : {})

// A PR as people read it ("web #718"), and a card's list of them: the first two, then "+N" for the rest.
export const prLabel = (p: TrainPr): string => `${p.repo} #${p.n}`
export const prsWords = (prs: TrainPr[]): string => prs.slice(0, 2).map(prLabel).join(', ') + (prs.length > 2 ? ` +${prs.length - 2}` : '')
