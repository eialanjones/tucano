// What a board task waits on, structurally (depende_de). An agent used to park a task on the clock with a free-text
// note that changed every round, so a wait that never moved could not be told from one that was moving. Now each wait
// has a kind and an "about"; the clock wakes in a row on the same ones are counted (progress.rounds), and past
// WAIT_MAX_ROUNDS the app stops waking the agent: the head of its area takes the task (wakeClock, in delivery.ts), or,
// with none, the person is told (progress.stuckAt). A task that waits on another
// task (blockedBy) has no clock: it is started or woken when the other is accepted (releaseDependents, in delivery.ts).
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { carriedBack, isPause, MAX_WAITING_ON, WAIT_MAX_ROUNDS, stuckWait } from '../shared/board-work'
import type { NoticeInput } from '../shared/attention'
import type { Task, WaitKind } from '../shared/types'
import type { Db } from './db'
import type { DeliveryDeps } from './delivery'

export type Notify = (n: NoticeInput) => void
export const MAX_ABOUT = 60
const DAY_MS = 24 * 60 * 60 * 1000

// depende_de (what the agent says) -> the kind stored. "voce" is the person: that is a question to ask, not a wait.
export const WAIT_KIND_OF: Record<string, WaitKind | 'person'> = { tarefa: 'task', evento: 'event', colega: 'teammate', fora: 'outside', pessoa: 'task', voce: 'person', decisao: 'decision', trem: 'train' }

// What `about` is compared by: case, accents and spacing never make a wait look new.
export const normAbout = (s: string | undefined): string => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

// A pause holds every board: the same agents work for more than one person, so this one thing is read across them.
export const isOpenPause = (t: Task): boolean => t.state !== 'done' && !t.suggestedBy && isPause(t)
export const openPauses = (db: Db): Task[] => db.people().flatMap((p) => db.tasks(p.id)).filter(isOpenPause)

// A pause taken off the board while something open still holds it (the one it repeated, or its own blocker) hands its
// waits straight to that, on every board: nothing is let go early. What can't move is left for releaseDependents.
// `keep`: snapshots for undo, only of the same board (a card never stores another person's task).
export function handOver(db: Db, emit: DeliveryDeps['emit'], from: Task, next: Task, keep?: (t: Task) => void): void {
  for (const other of db.waitingOn(from.id)) {
    // Only a pause may hold another board's card.
    if (other.id === next.id || (other.owner !== next.owner && !isPause(next)) || blockerError(db, other, next)) continue
    if (other.owner === from.owner) keep?.(other)
    const p = other.progress
    const moved = p?.kind === 'task' ? { ...p, about: next.title.slice(0, MAX_ABOUT), ...(p.waitingOn ? { waitingOn: L('core.boardWork.taskTitle', { title: next.title }).slice(0, MAX_WAITING_ON) } : {}) } : p
    db.saveTask({ ...other, blockedBy: next.id, ...(moved ? { progress: moved } : {}) })
    emit({ type: 'tasks', for: other.owner })
  }
}

// Why `blocker` can't be what `t` waits on, or undefined: it is itself, it is already accepted, or it waits on `t` (a loop).
export function blockerError(db: Db, t: Task, blocker: Task): string | undefined {
  if (blocker.id === t.id) return L('core.boardWait.taskCannotWaitForItself')
  if (blocker.state === 'done') return L('core.boardWait.titleWasAlreadyAcceptedThere', { title: blocker.title })
  for (let at: Task | undefined = blocker, hops = 0; at && hops < 50; at = at.blockedBy ? db.task(at.blockedBy) : undefined, hops++)
    if (at.id === t.id) return L('core.boardWait.titleAlreadyWaitsOnThisTask', { title: blocker.title })
  return undefined
}

// A notice to the board's owner about a wait, in the conversation of the task's own work thread.
export function raiseWaitNotice(db: Db, notice: Notify | undefined, task: Task, key: string, title: string, body: string): void {
  const conversationId = task.workMessageId ? db.messageConversation(task.workMessageId) : undefined
  if (!notice || !conversationId || !task.agentId) return
  notice({ type: 'task_waiting', origin: 'board', title, body, conversationId, ...(task.workMessageId ? { threadId: task.workMessageId } : {}), to: [task.owner], agentId: task.agentId, key, meta: { agentId: task.agentId, taskId: task.id } })
}

// The key and words of a stuck wait's notice. The "needs you" list builds the same ones from the task as it is now
// (attention-items.ts), so a wait that ends, changes or is accepted leaves the list by itself.
export function stuckWords(task: Pick<Task, 'id' | 'title'>, stuckAt: number, agent: string, rounds: number, waitingOn: string): { key: string; title: string; body: string } {
  return {
    key: `wait:${task.id}:stuck:${stuckAt}`,
    title: L('core.boardWait.taskStuckTitle', { title: task.title }),
    body: L('core.boardWait.titleStoppedAgentWaitedRounds', { title: task.title, agent, rounds, waitingOn })
  }
}

// A clock wake that is about to happen. Returns the task as it stays after it (the progress kept, one round more) and
// whether the wait is stuck: it reached WAIT_MAX_ROUNDS on the same kind and about, so the agent is not woken. A stuck
// task comes back with `stuckAt`, not yet saved: who takes it is the caller's choice (tellStuck for the person).
// Only the clock's own time counts; the person's clicks ('now', 'close') never do (they call with wake false).
export function countWake(task: Task, now: number, counts: boolean): { task: Task; stuck: boolean } {
  const p = task.progress
  if (!p) return { task, stuck: false }
  const rounds = (p.rounds ?? 0) + (counts ? 1 : 0)
  const since = p.since ?? (p.waitingOn || p.until !== undefined ? p.at : undefined)
  const carried = { ...carriedBack(p), ...(since !== undefined ? { since } : {}) }
  const kept = { ...carried, text: p.text, ...(p.waitingOn ? { waitingOn: p.waitingOn } : {}), ...(p.kind ? { kind: p.kind } : {}), ...(p.about ? { about: p.about } : {}), ...(p.kind || p.rounds ? { rounds } : {}) }
  const stuck = counts && !!p.kind && p.kind !== 'task' && rounds >= WAIT_MAX_ROUNDS
  // Woken, the task is work again: without its waitingOn, so the dispatcher counts it as held (activeWork) and nudges it.
  // The kind, about and rounds stay, so the agent's next report on the same wait carries the count on.
  if (!stuck) return { task: { ...task, progress: { ...carried, text: kept.text, ...(kept.kind ? { kind: kept.kind } : {}), ...(kept.about ? { about: kept.about } : {}), ...('rounds' in kept ? { rounds: kept.rounds } : {}), at: now } }, stuck: false }
  // The wait keeps its PRs: what the release agent matches when the release goes up, or what the head is told.
  return { task: { ...task, progress: { ...kept, ...(p.prs?.length ? { prs: p.prs } : {}), at: now, stuckAt: now } }, stuck: true }
}

// No agent takes the stuck task over: it stays stopped on the board and the person is told.
export function tellStuck(deps: Pick<DeliveryDeps, 'db' | 'emit' | 'notice'>, task: Task): Task {
  const p = task.progress!
  deps.db.saveTask(task)
  deps.emit({ type: 'tasks', for: task.owner })
  const agent = (task.agentId ? deps.db.agent(task.agentId)?.name : undefined) ?? L('core.boardWait.agent')
  const w = stuckWords(task, p.stuckAt!, agent, p.rounds ?? 0, p.waitingOn ?? p.text)
  raiseWaitNotice(deps.db, deps.notice, task, w.key, w.title, w.body)
  return task
}

// The person keeps waiting on a stuck task: one more day on the clock. Two rounds are left before it is stuck again:
// the next clock wake is delivered, and only the one after it stops.
export function extendWait(deps: Pick<DeliveryDeps, 'db' | 'emit'>, taskId: string, ownerId: string, now = Date.now()): void {
  const t = deps.db.task(taskId)
  if (t?.owner !== ownerId) throw new UserError(L('core.boardWait.thatTaskNoLongerExists'))
  if (!stuckWait(t) || !t.progress) throw new UserError(L('core.boardWait.thisTaskIsNotStoppedWaiting'))
  const { stuckAt, ...rest } = t.progress
  deps.db.saveTask({ ...t, progress: { ...rest, since: rest.since ?? rest.at, until: now + DAY_MS, rounds: WAIT_MAX_ROUNDS - 2, at: now } })
  try {
    deps.db.noticeActed(ownerId, `wait:${t.id}:stuck:${stuckAt}`, now)
  } catch (e) {
    console.error('[wait]', e instanceof Error ? e.message : 'failed')
  }
  deps.emit({ type: 'tasks', for: ownerId })
}
