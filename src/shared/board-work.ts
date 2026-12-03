// Board work in progress, read the same way by the core (ver_quadro, the agent's context) and the screens:
// when a task in "doing" last gave news, and whether it went quiet.
import type { Task } from './types'

export const QUIET_WORK_MS = 24 * 60 * 60 * 1000 // a day in "doing" with no news and waiting on no one
export const MAX_PROGRESS_TEXT = 300
export const MAX_WAITING_ON = 120

// The last time the work said something: its start, or the agent's last word on it.
export const lastNews = (t: Pick<Task, 'progress' | 'startedAt' | 'createdAt'>): number => Math.max(t.progress?.at ?? 0, t.startedAt ?? t.createdAt)

// How long a task in "doing" has been quiet, when that is past QUIET_WORK_MS; undefined otherwise.
// Work that waits on someone isn't quiet: the board says who it waits on instead.
export function quietFor(t: Pick<Task, 'state' | 'workMessageId' | 'progress' | 'startedAt' | 'createdAt'>, now: number): number | undefined {
  if (t.state !== 'doing' || !t.workMessageId || t.progress?.waitingOn) return undefined
  const ms = now - lastNews(t)
  return ms > QUIET_WORK_MS ? ms : undefined
}
