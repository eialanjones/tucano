// What a board task waits on, structurally (depende_de). An agent used to park a task on the clock with a free-text
// note that changed every round, so a wait that never moved could not be told from one that was moving. Now each wait
// has a kind and an "about"; the clock wakes in a row on the same ones are counted (progress.rounds), and past
// WAIT_MAX_ROUNDS the app stops waking the agent and tells the person (progress.stuckAt). A task that waits on another
// task (blockedBy) has no clock: it is started or woken when the other is accepted (releaseDependents, in delivery.ts).
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { WAIT_MAX_ROUNDS, stuckWait } from '../shared/board-work'
import type { NoticeInput } from '../shared/attention'
import type { Task, WaitKind } from '../shared/types'
import type { Db } from './db'
import type { DeliveryDeps } from './delivery'

export type Notify = (n: NoticeInput) => void
export const MAX_ABOUT = 60
const DAY_MS = 24 * 60 * 60 * 1000

// depende_de (what the agent says) -> the kind stored. "voce" is the person: that is a question to ask, not a wait.
export const WAIT_KIND_OF: Record<string, WaitKind | 'person'> = { tarefa: 'task', evento: 'event', colega: 'teammate', fora: 'outside', pessoa: 'task', voce: 'person', decisao: 'decision' }

// What `about` is compared by: case, accents and spacing never make a wait look new.
export const normAbout = (s: string | undefined): string => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

// Why `blocker` can't be what `t` waits on, or undefined: it is itself, it is already accepted, or it waits on `t` (a loop).
export function blockerError(db: Db, t: Task, blocker: Task): string | undefined {
  if (blocker.id === t.id) return L('Uma tarefa não pode esperar por ela mesma.', 'A task cannot wait for itself.')
  if (blocker.state === 'done') return L(`"${blocker.title}" já foi aceita: não há o que esperar. Siga com a tarefa.`, `"${blocker.title}" was already accepted: there is nothing to wait for. Go on with the task.`)
  for (let at: Task | undefined = blocker, hops = 0; at && hops < 50; at = at.blockedBy ? db.task(at.blockedBy) : undefined, hops++)
    if (at.id === t.id) return L(`"${blocker.title}" já espera por esta tarefa: uma não pode esperar a outra.`, `"${blocker.title}" already waits on this task: neither can wait for the other.`)
  return undefined
}

// A notice to the board's owner about a wait, in the conversation of the task's own work thread.
export function raiseWaitNotice(db: Db, notice: Notify | undefined, task: Task, key: string, title: string, body: string, origin: 'board' | 'agent'): void {
  const conversationId = task.workMessageId ? db.messageConversation(task.workMessageId) : undefined
  if (!notice || !conversationId || !task.agentId) return
  notice({ type: 'task_waiting', origin, title, body, conversationId, ...(task.workMessageId ? { threadId: task.workMessageId } : {}), to: [task.owner], agentId: task.agentId, key, meta: { agentId: task.agentId, taskId: task.id } })
}

// An agent said it waits on someone outside the team: told once per such wait, so someone on our side can act on it.
export function outsideNotice(db: Db, notice: Notify | undefined, task: Task, agentName: string, about: string, waitingOn: string): void {
  raiseWaitNotice(
    db,
    notice,
    task,
    `wait:${task.id}:outside:${normAbout(about)}`,
    L(`${agentName} espera alguém de fora`, `${agentName} waits on someone outside`),
    L(`${agentName} depende de alguém de fora: ${about} — ${waitingOn}. Alguém do nosso lado precisa agir?`, `${agentName} depends on someone outside: ${about} — ${waitingOn}. Does someone on our side need to act?`),
    'agent'
  )
}

// A clock wake that is about to happen. Returns the task as it stays after it (the progress kept, one round more) and
// whether the wait is stuck: it reached WAIT_MAX_ROUNDS on the same kind and about, so the agent is not woken and the
// person is told. Only the clock's own time counts; the person's clicks ('now', 'close') never do (they call with wake false).
export function countWake(deps: Pick<DeliveryDeps, 'db' | 'emit' | 'notice'>, task: Task, now: number, counts: boolean): { task: Task; stuck: boolean } {
  const p = task.progress
  if (!p) return { task, stuck: false }
  const rounds = (p.rounds ?? 0) + (counts ? 1 : 0)
  const kept = { text: p.text, ...(p.waitingOn ? { waitingOn: p.waitingOn } : {}), ...(p.kind ? { kind: p.kind } : {}), ...(p.about ? { about: p.about } : {}), ...(p.kind || p.rounds ? { rounds } : {}) }
  const stuck = counts && !!p.kind && p.kind !== 'task' && rounds >= WAIT_MAX_ROUNDS
  // Woken, the task is work again: without its waitingOn, so the dispatcher counts it as held (activeWork) and nudges it.
  // The kind, about and rounds stay, so the agent's next report on the same wait carries the count on.
  if (!stuck) return { task: { ...task, progress: { text: kept.text, ...(kept.kind ? { kind: kept.kind } : {}), ...(kept.about ? { about: kept.about } : {}), ...('rounds' in kept ? { rounds: kept.rounds } : {}), at: now } }, stuck: false }
  const saved: Task = { ...task, progress: { ...kept, at: now, stuckAt: now } }
  deps.db.saveTask(saved)
  deps.emit({ type: 'tasks', for: task.owner })
  const agent = (task.agentId ? deps.db.agent(task.agentId)?.name : undefined) ?? L('O agente', 'The agent')
  raiseWaitNotice(
    deps.db,
    deps.notice,
    saved,
    `wait:${task.id}:stuck:${now}`,
    L(`Tarefa parada: ${task.title}`, `Task stuck: ${task.title}`),
    L(`“${task.title}” parou: ${agent} esperou ${rounds} vezes e “${p.waitingOn ?? p.text}” não andou.`, `“${task.title}” stopped: ${agent} waited ${rounds} times and “${p.waitingOn ?? p.text}” did not move.`),
    'board'
  )
  return { task: saved, stuck: true }
}

// The person keeps waiting on a stuck task: one more day on the clock. Two rounds are left before it is stuck again:
// the next clock wake is delivered, and only the one after it stops.
export function extendWait(deps: Pick<DeliveryDeps, 'db' | 'emit'>, taskId: string, ownerId: string, now = Date.now()): void {
  const t = deps.db.task(taskId)
  if (t?.owner !== ownerId) throw new UserError(L('Essa tarefa não existe mais.', 'That task no longer exists.'))
  if (!stuckWait(t) || !t.progress) throw new UserError(L('Essa tarefa não está parada esperando: nada a prolongar.', 'This task is not stopped waiting: nothing to extend.'))
  const { stuckAt, ...rest } = t.progress
  deps.db.saveTask({ ...t, progress: { ...rest, until: now + DAY_MS, rounds: WAIT_MAX_ROUNDS - 2, at: now } })
  try {
    deps.db.noticeActed(ownerId, `wait:${t.id}:stuck:${stuckAt}`, now)
  } catch (e) {
    console.error('[wait]', e instanceof Error ? e.message : 'failed')
  }
  deps.emit({ type: 'tasks', for: ownerId })
}
