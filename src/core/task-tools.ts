// The board's tasks seen from the agents' side (`sugerir_tarefa`, `criar_tarefa`, `concluir_tarefa`), and the small pieces
// of task logic the handlers in index.ts share: its text, its state moves, a schedule read defensively.
import { randomUUID } from 'node:crypto'
import { L, locale } from '../shared/lang'
import { UserError } from '../shared/errors'
import { guideArgs } from '../shared/person-guide'
import { clockWords, onClock, parseClock, returnedWork } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import { MAX_AGENT_SUGGESTIONS, MAX_AGENT_TASKS, MAX_TASK_NOTES, MAX_TASK_RESULT, MAX_TASK_TITLE, type Agent, type Person, type Routine, type Schedule, type Task, type TaskState } from '../shared/types'
import { cardArg, createOnCard, findCard, likeCard, openCards, PRIORITY_WORDS, priorityFrom, putOnCard, similarRefusal } from './board-card-tools'
import { findTask, notFound } from './board-sight'
import { MAX_ABOUT } from './board-wait'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import type { Routines } from './routines'

export const SUGERIR_TAREFA: ToolDef = {
  name: 'sugerir_tarefa',
  get description() {
    return L('core.taskTools.suggestsATaskToThePerson')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        titulo: { type: 'string', description: L('core.taskTools.whatIsToBeDoneInOneShort') },
        detalhes: { type: 'string', description: L('core.taskTools.whatWhoeverDoesItNeedsTo') },
        para: { type: 'string', description: L('core.taskTools.whoWouldDoItTheHandleOrName') },
        epico: { type: 'string', description: L('core.taskTools.optionalTheTitleOfAnOpen') },
        cartao: { type: 'string', description: L('core.batch.argCard') }
      },
      required: ['titulo']
    }
  }
}

export const CRIAR_TAREFA: ToolDef = {
  name: 'criar_tarefa',
  get description() {
    return L('core.taskTools.createsATaskStraightOnThe')
  },
  get inputSchema() {
    const base = SUGERIR_TAREFA.inputSchema
    return {
      ...base,
      properties: {
        ...base.properties,
        para: { type: 'string', description: L('core.taskTools.whoDoesItTheHandleOrName') },
        // Only when `para` is a person: how they do it (src/core/human-tasks.ts).
        ...guideArgs(),
        tarefa_antes: { type: 'string', description: L('core.taskTools.optionalTheTaskThatComesFirst') },
        comeca_em: { type: 'string', description: L('core.taskTools.optionalIfTheTaskCanOnly') },
        comecar_agora: { type: 'boolean', description: L('core.taskTools.optionalTrueOnlyWhenTheTask') },
        subtarefas: {
          type: 'array',
          description: L('core.batch.argSubtasks'),
          items: { type: 'object', properties: { titulo: { type: 'string' }, detalhes: { type: 'string' }, para: { type: 'string' } }, required: ['titulo'] }
        },
        cartao_novo: { type: 'boolean', description: L('core.batch.argNewCard') },
        prioridade: { type: 'string', enum: PRIORITY_WORDS, description: L('core.batch.argPriority') }
      }
    }
  }
}

export const CONCLUIR_TAREFA: ToolDef = {
  name: 'concluir_tarefa',
  get description() {
    return L('core.taskTools.endsTheBoardTaskThisRoutine')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: { resultado: { type: 'string', description: L('core.taskTools.whatGotDoneInAFewLinesIt') } },
      required: ['resultado']
    }
  }
}

export const TASK_TOOL_NAMES = new Set([SUGERIR_TAREFA.name, CRIAR_TAREFA.name, CONCLUIR_TAREFA.name])

// A task's text as kept: no control characters but newlines, no longer than `max`.
export const cleanTaskText = (s: unknown, max: number): string => (typeof s === 'string' ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '')
export const cleanTaskTitle = (s: unknown): string => cleanTaskText(s, MAX_TASK_TITLE).replace(/\s+/g, ' ')

// What the agent is told to do: the title, the notes, the due date. Starting a task posts it, and a task a
// routine repeats is that routine's request.
export const taskBody = (t: Pick<Task, 'title' | 'notes' | 'dueAt'>): string =>
  `${t.title}${t.notes ? `\n\n${t.notes}` : ''}${t.dueAt ? `\n\n${L('core.taskTools.due')}: ${new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' })}` : ''}`

// The line a routine's run reads when the routine works on a board task.
export const routineTaskLine = (title: string): string =>
  L('core.taskTools.thisRoutineWorksOnTheBoard', { title })

// "Revisar o Contrato" and "revisar o contrato" are the same task.
const same = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

// Where a task goes when a person moves it by hand. `wanted` arrives from outside: only the three states
// are valid, and a suggestion that was not accepted, or a task a routine works on, can't be moved around.
// A task not moved keeps its state; "to do" is stored as no state.
export function taskState(prev: Task | undefined, wanted: unknown, now: number): Pick<Task, 'state' | 'doneAt' | 'result'> {
  if (wanted === undefined) return { ...(prev?.state ? { state: prev.state } : {}), ...(prev?.doneAt ? { doneAt: prev.doneAt } : {}), ...(prev?.result ? { result: prev.result } : {}) }
  const was: TaskState = prev?.state ?? 'todo'
  // 'review' is set by a delivery, never by hand: it only passes through when the task is already there.
  if (wanted === 'review' && was === 'review') return { state: 'review' }
  if (wanted !== 'todo' && wanted !== 'doing' && wanted !== 'done') throw new UserError(L('core.taskTools.invalidTaskState'))
  if (prev?.suggestedBy && wanted !== was) throw new UserError(L('core.taskTools.acceptThisSuggestionBefore'))
  if (prev?.routineId && wanted !== 'done' && wanted !== was) throw new UserError(L('core.taskTools.routineWorksOnThisTaskStop'))
  if (wanted === 'done') return { state: 'done', doneAt: was === 'done' && prev?.doneAt ? prev.doneAt : now, ...(was === 'done' && prev?.result ? { result: prev.result } : {}) }
  return wanted === 'doing' ? { state: 'doing' } : {}
}

// A schedule arrives from outside as any object: this keeps what has the right type, and routines.save judges
// the values (a clear message for each). Not an object at all: refused here.
export function cleanSchedule(s: unknown): Schedule {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new UserError(L('core.taskTools.pickWhenToRepeat'))
  const o = s as Record<string, unknown>
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  return {
    days: list(o['days']).filter((d): d is number => typeof d === 'number'),
    time: typeof o['time'] === 'string' ? o['time'] : '',
    ...(Array.isArray(o['times']) ? { times: o['times'].filter((t): t is string => typeof t === 'string') } : {}),
    // No `once` or `date`: a task's routine repeats until the task is done, so it is never a one-off.
    ...(typeof o['monthDay'] === 'number' ? { monthDay: o['monthDay'] } : {})
  }
}

// What a person's own to-do list needs from a task being added at its top.
export const topPosition = (tasks: Task[]): number => (tasks.length ? Math.min(...tasks.map((t) => t.position)) - 1 : 0)

type ToolOutcome = { reply: string; error?: boolean; task?: Task }

// What `sugerir_tarefa` and `criar_tarefa` share: a title, who would do it, and no twin already on the board.
// Returns the outcome to give back instead (an error, or "already there"), or what the task is made of.
function checkNewTask(db: Db, agent: Agent, owner: Person, args: Record<string, unknown>, pickable: Agent[]): ToolOutcome | { title: string; doer: Agent; mine: Task[]; epicId?: string } {
  const title = cleanTaskTitle(args['titulo'])
  if (!title) return { reply: L('core.taskTools.taskTitleTituloIsMissing'), error: true }
  const para = typeof args['para'] === 'string' ? args['para'].trim().replace(/^@/, '').toLowerCase() : ''
  const doer = para ? pickable.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : agent
  if (!doer) return { reply: L('core.taskTools.iCouldntFindParaOnTheTeam', { para, pickable: pickable.map((a) => `@${a.handle} (${a.name})`).join(', '), hasPickable: !!pickable.map((a) => `@${a.handle} (${a.name})`).join(', ') }), error: true }
  // An epic by its title, among the owner's open ones.
  const wanted = typeof args['epico'] === 'string' ? args['epico'].trim() : ''
  const open = db.epics(owner.id).filter((e) => e.state === 'open')
  const epic = wanted ? open.find((e) => same(e.title) === same(wanted)) : undefined
  if (wanted && !epic) return { reply: L('core.taskTools.iCouldntFindTheEpicWanted', { wanted, open: open.map((e) => `"${e.title}"`).join(', '), hasOpen: !!open.map((e) => `"${e.title}"`).join(', ') }), error: true }
  const mine = db.tasks(owner.id)
  if (mine.some((t) => t.state !== 'done' && same(t.title) === same(title)))
    return { reply: L('core.taskTools.thatTaskIsAlreadyThereOn', { title }) }
  return { title, doer, mine, ...(epic ? { epicId: epic.id } : {}) }
}

// `sugerir_tarefa`: an agent leaves a task for the person it works for. `pickable`: the team agents that person sees.
export function suggestTask(db: Db, emit: (e: CoreEvent) => void, agent: Agent, owner: Person, args: Record<string, unknown>, pickable: Agent[], routine?: Routine): ToolOutcome {
  const checked = checkNewTask(db, agent, owner, args, pickable)
  if ('reply' in checked) return checked
  const { title, doer, mine, epicId } = checked
  const wanted = cardArg(args)
  const card = wanted ? findCard(openCards(db, owner.id), wanted) : undefined
  if (wanted && !card) return { reply: L('core.batch.noOpenCardWithThatCode', { code: wanted }), error: true }
  if (mine.filter((t) => t.suggestedBy === agent.id).length >= MAX_AGENT_SUGGESTIONS)
    return { reply: L('core.taskTools.youAlreadyHaveMaxagentsuggestions', { maxAgentSuggestions: MAX_AGENT_SUGGESTIONS, name: owner.name }), error: true }
  const notes = cleanTaskText(args['detalhes'], MAX_TASK_NOTES)
  const task: Task = { id: randomUUID(), owner: owner.id, title, position: topPosition(mine), createdAt: Date.now(), agentId: doer.id, suggestedBy: agent.id, ...(epicId ? { epicId } : {}), ...(notes ? { notes } : {}), ...(routine ? { fromRoutine: routine.name } : {}) }
  db.saveTask(task)
  if (card) putOnCard(db, [task.id], card.id, owner.id)
  emit({ type: 'tasks', for: owner.id })
  return {
    task,
    reply: L('core.taskTools.iSuggestedTheTaskTitleFor', { title, id: doer.id === agent.id, handle: !(doer.id === agent.id) ? doer.handle : undefined, name: owner.name })
  }
}

// How many tasks an agent made crowd the owner's To do. One someone already works on no longer does; one that can't start
// yet (it waits on another task or on a date) counts a third, so a planned sequence fits and a runaway still stops.
export function madeInToDo(mine: Task[], agentId: string, now = Date.now()): number {
  const made = mine.filter((t) => t.createdBy === agentId && !t.state && !returnedWork(t))
  const waits = (t: Task): boolean => !!t.blockedBy || onClock(t, now)
  // The tasks of one card count as one; it can start later only when all of them can.
  const units = new Map<string, boolean>()
  for (const t of made) units.set(t.cardId ?? t.id, (units.get(t.cardId ?? t.id) ?? true) && waits(t))
  const later = [...units.values()].filter(Boolean).length
  return units.size - later + Math.floor(later / 3)
}

// `criar_tarefa`: an agent puts a task straight in "to do" on the board of the person it works for, for them to start when they like.
export function createTask(db: Db, emit: (e: CoreEvent) => void, agent: Agent, owner: Person, args: Record<string, unknown>, pickable: Agent[], routine?: Routine): ToolOutcome {
  if (cardArg(args) || (Array.isArray(args['subtarefas']) && args['subtarefas'].length)) return createOnCard(db, emit, agent, owner, args, pickable, routine)
  const checked = checkNewTask(db, agent, owner, args, pickable)
  if ('reply' in checked) return checked
  const { title, doer, mine, epicId } = checked
  const made = madeInToDo(mine, agent.id)
  if (made >= MAX_AGENT_TASKS)
    return { reply: L('core.taskTools.youAlreadyHaveMadeTasksYou', { made, name: owner.name }), error: true }
  // A card about the same is already open: the task goes on it, unless the agent insists.
  const like = args['cartao_novo'] === true ? undefined : likeCard(db, owner.id, title)
  if (like) return { reply: similarRefusal(db, like), error: true }
  const notes = cleanTaskText(args['detalhes'], MAX_TASK_NOTES)
  const now = Date.now()
  const clock = parseClock(args['comeca_em'], now)
  if (clock.error) return { reply: clock.error, error: true }
  // The task that has to be accepted first (tarefa_antes): this one is born waiting on it, so the dispatcher never hands it out before.
  const before = typeof args['tarefa_antes'] === 'string' && args['tarefa_antes'].trim() ? args['tarefa_antes'] : undefined
  const blocker = before ? findTask(mine, before) : undefined
  if (before && !blocker) return { reply: L('core.taskTools.iDidNotFindTheTaskThatComesFirst', { notFound: notFound(mine, before) }), error: true }
  if (blocker?.state === 'done') return { reply: L('core.taskTools.taskThatComesFirstIsDone', { title: blocker.title }), error: true }
  if (blocker && args['comecar_agora'] === true) return { reply: L('core.taskTools.startNowOrWaitNotBoth'), error: true }
  const until = clock.until
  const progress = blocker ? { text: '', at: now, kind: 'task' as const, about: blocker.title.slice(0, MAX_ABOUT), rounds: 0, ...(until !== undefined ? { until } : {}) } : until !== undefined ? { text: '', until, at: now } : undefined
  const task: Task = { id: randomUUID(), owner: owner.id, title, position: topPosition(mine), createdAt: now, agentId: doer.id, createdBy: agent.id, ...(epicId ? { epicId } : {}), ...(notes ? { notes } : {}), ...(routine ? { fromRoutine: routine.name } : {}), ...(blocker ? { blockedBy: blocker.id } : {}), ...(progress ? { progress } : {}) }
  db.saveTask(task)
  const priority = priorityFrom(args['prioridade'])
  if (priority !== undefined) db.setTaskPriority(task.id, priority)
  emit({ type: 'tasks', for: owner.id })
  return {
    task,
    reply: blocker ? L('core.taskTools.iCreatedTheTaskWaitingOn', { title, handle: doer.handle, before: blocker.title }) : L('core.taskTools.iCreatedTheTaskTitleInAFazer', { title, id: doer.id === agent.id, handle: !(doer.id === agent.id) ? doer.handle : undefined, until: clock.until !== undefined, clockWords: (clock.until !== undefined) ? clockWords(clock.until) : undefined, name: owner.name })
  }
}

// `concluir_tarefa`: from a run of the routine that works on a task, which ends it. `routine`: as it is now (gone: undefined).
// The routine is removed while its own run is still going; Routines never writes back to one that's gone.
// An epic's task is accepted at once by the routine's agent, so `onAccept` (the delivery's after-accept) runs for it.
export function concludeTask(db: Db, emit: (e: CoreEvent) => void, routines: Pick<Routines, 'remove'>, routine: Routine | undefined, args: Record<string, unknown>, now = Date.now(), onAccept?: (task: Task, by: string) => void): ToolOutcome {
  const task = routine?.taskId ? db.task(routine.taskId) : undefined
  if (!routine || !task || task.routineId !== routine.id) return { reply: L('core.taskTools.thisRoutineNoLongerWorks'), error: true }
  const result = cleanTaskText(args['resultado'], MAX_TASK_RESULT)
  if (!result) return { reply: L('core.taskTools.resultResultadoIsMissing'), error: true }
  const epic = !!task.epicId
  const saved: Task = { ...task, routineId: undefined, state: 'done', doneAt: now, result, ...(epic ? { acceptedAt: now, acceptedBy: routine.agentId } : {}) }
  db.saveTask(saved) // first: removing the routine puts back any task still pointing at it
  routines.remove(routine.id)
  emit({ type: 'tasks', for: task.owner })
  if (epic) onAccept?.(saved, routine.agentId)
  return { task: saved, reply: L('core.taskTools.taskTitleMarkedDoneAndThe', { title: task.title }) }
}
