// The release train (the board's "Preparado" column). Work that is merged but not yet in production waits there
// (andamento_tarefa with depende_de 'trem': src/shared/board-work.ts onTrain). When the train reaches production,
// the one who runs it says so: an agent with `trem_saiu`, or the person with the board's "O trem subiu" button
// (the `trainLeft` RPC). Every prepared task's agent is then called right away, in the task's own thread, to check
// the work in production and hand it in; the wait ends, so the card goes back to "Fazendo" as that agent's work.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { onTrain } from '../shared/board-work'
import type { Task } from '../shared/types'
import type { ToolDef } from './gateway'
import { findTask, notFound, taskRef } from './board-sight'
import { wakeClock, type DeliveryDeps } from './delivery'

const MAX_WHAT = 200 // what went up in the train, as the agents read it

export const TREM_SAIU: ToolDef = {
  name: 'trem_saiu',
  get description() {
    return L('core.boardTrain.theReleaseTrainReachedProduction')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        subiu: { type: 'string', maxLength: MAX_WHAT, description: L('core.boardTrain.whatWentUpInTheTrain') },
        tarefas: { type: 'array', items: { type: 'string' }, description: L('core.boardTrain.optionalReferencesOfTheTasksThatWent') }
      },
      required: ['subiu']
    }
  }
}

export const BOARD_TRAIN_TOOL_NAMES = new Set([TREM_SAIU.name])

// The tasks in "Preparado" that can be called: the agent that holds one has the work thread to be told in.
function callable(deps: DeliveryDeps, t: Task): boolean {
  return !!t.agentId && !!t.workMessageId && !!deps.db.agent(t.agentId) && !!deps.db.messageConversation(t.workMessageId)
}

// The train left. `only`: the tasks it carried (ids), or none for every prepared task of the board's owner. Each one's
// agent is called to check it in production. Returns how many were called and how many prepared tasks could not be.
export function trainLeft(deps: DeliveryDeps, ownerId: string, what: string | undefined, only: string[] | undefined, by: 'board' | 'person', now = Date.now()): { called: Task[]; failed: number } {
  const ready = deps.db.tasks(ownerId).filter((t) => onTrain(t) && (!only || only.includes(t.id)))
  const called: Task[] = []
  let failed = 0
  for (const t of ready) {
    if (!callable(deps, t)) {
      failed++
      continue
    }
    try {
      wakeClock(deps, t, 'train', now, { what, by })
      called.push(t)
    } catch (e) {
      failed++
      console.error('[train]', t.id, e)
    }
  }
  return { called, failed }
}

// `trem_saiu` (an agent): the tasks the train carried come by reference; without them, every prepared task is called.
export function trainLeftByAgent(deps: DeliveryDeps, ownerId: string, args: Record<string, unknown>, now = Date.now()): { reply: string; error?: boolean } {
  const what = typeof args['subiu'] === 'string' ? args['subiu'].replace(/\s+/g, ' ').trim().slice(0, MAX_WHAT) : ''
  if (!what) return { reply: L('core.boardTrain.sayInSubiuWhatWentUp'), error: true }
  const all = deps.db.tasks(ownerId)
  const prepared = all.filter(onTrain)
  if (!prepared.length) return { reply: L('core.boardTrain.noTaskIsWaitingForTheTrain'), error: true }
  let only: string[] | undefined
  if (Array.isArray(args['tarefas']) && args['tarefas'].length) {
    only = []
    const problems: string[] = []
    for (const ref of args['tarefas']) {
      const t = findTask(all, ref)
      if (!t) problems.push(`"${String(ref)}": ${notFound(all, ref)}`)
      else if (!onTrain(t)) problems.push(L('core.boardTrain.titleIsNotWaitingForTheTrain', { title: t.title }))
      else only.push(t.id)
    }
    if (problems.length) return { reply: problems.join('\n'), error: true }
  }
  const { called, failed } = trainLeft(deps, ownerId, what, only, 'board', now)
  const names = called.slice(0, 40).map((t) => `[${taskRef(t)}] ${t.title}`).join('; ')
  return { reply: L('core.boardTrain.calledCountAgentsToCheck', { count: called.length, names, hasFailed: failed > 0, failed }), error: !called.length }
}

// `trainLeft` (the person): the "O trem subiu" button. `taskIds`: only these; none: every prepared task.
export function trainLeftByPerson(deps: DeliveryDeps, ownerId: string, p: { taskIds?: string[]; note?: string }, now = Date.now()): { called: number; failed: number } {
  const note = typeof p.note === 'string' ? p.note.replace(/\s+/g, ' ').trim().slice(0, MAX_WHAT) : ''
  if (!deps.db.tasks(ownerId).some((t) => onTrain(t) && (!p.taskIds || p.taskIds.includes(t.id)))) throw new UserError(L('core.boardTrain.noTaskIsWaitingForTheTrain'))
  const { called, failed } = trainLeft(deps, ownerId, note || undefined, p.taskIds, 'person', now)
  return { called: called.length, failed }
}
