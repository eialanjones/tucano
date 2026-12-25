// The person hands several free tasks of one card to an agent and starts them together (the claimTasks RPC): the same
// start the dispatcher makes (src/core/dispatch.ts), with one message. What doesn't fit in the batch is only assigned.
import { inOrder, isFree, MAX_CARD_TASKS } from '../shared/cards'
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import type { Agent, Person, Settings, Task } from '../shared/types'
import { goWith, startBatchText } from './board-batch'
import type { DeliveryDeps } from './delivery'
import { launch, startText } from './dispatch'
import { assertFree } from './goals'
import { checkerFor } from './review-split'

// The tasks as they may be claimed, all checked before anything is changed.
export function claimable(deps: DeliveryDeps, taskIds: string[], owner: Person): Task[] {
  const { db } = deps
  const ids = [...new Set(taskIds)]
  if (!ids.length || ids.length > MAX_CARD_TASKS) throw new UserError(L('core.batch.pickTheTasksOfOneCard'))
  const all = db.tasks(owner.id)
  const tasks = ids.map((id) => {
    const t = db.task(id)
    if (!t || t.owner !== owner.id) throw new UserError(L('core.goals.thatTaskNoLongerExists'))
    if (!isFree(t, all, Date.now())) throw new UserError(L('core.batch.titleIsNotFreeToStart', { title: t.title }))
    assertFree(db, t)
    return t
  })
  if (tasks.length > 1 && (!tasks[0]!.cardId || tasks.some((t) => t.cardId !== tasks[0]!.cardId))) throw new UserError(L('core.batch.pickTheTasksOfOneCard'))
  return tasks
}

// Returns how many started; the others stay in "A fazer" with the agent, to be started later.
// `all`: what ranks the cards; unset, the whole board.
export function claim(deps: DeliveryDeps, settings: Settings, agent: Agent, tasks: Task[], owner: Person, all?: Task[]): number {
  const { db, emit } = deps
  const now = Date.now()
  const ordered = inOrder(tasks, all ?? db.tasks(owner.id), db.board.cards(owner.id)).map((t) => ({ ...t, agentId: agent.id, ...(t.reviewerAgentId === agent.id ? { reviewerAgentId: undefined } : {}) }))
  const lead = ordered[0]!
  const together = [lead, ...(settings.boardBatch === false ? [] : goWith(db, ordered, lead, now))]
  const started = new Set(together.map((t) => t.id))
  const reviewerId = checkerFor(db, settings, agent, owner)?.id
  const items = together.map((task) => ({
    task,
    patch: {
      state: 'doing', startedAt: now, startedBy: agent.id, progress: undefined,
      ...(reviewerId ? (task.reviewerAgentId ? {} : { reviewerAgentId: reviewerId }) : { personOk: true })
    } satisfies Partial<Task>
  }))
  const before = tasks.map((t) => db.task(t.id)!)
  for (const t of ordered) if (!started.has(t.id)) db.saveTask(t)
  try {
    const text = together.length > 1 ? startBatchText(db, together, owner.name) : startText(lead, owner.name)
    launch(deps, agent, lead, items[0]!.patch, text, 'start', items.slice(1), 'person')
  } catch (e) {
    for (const t of before) db.saveTask(t)
    emit({ type: 'tasks', for: owner.id })
    throw e
  }
  emit({ type: 'tasks', for: owner.id })
  return together.length
}
