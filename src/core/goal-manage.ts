// What a team agent with "Cria e organiza direto no Quadro" on does without a card: `gravar_objetivo` and `gravar_epico`
// write a goal or an epic straight on the board (built as `propor_objetivo` / `propor_epico` build theirs, and the person
// sees a card with Desfazer), `editar_tarefa` changes a task, `apagar_do_quadro` deletes an empty goal or epic.
// With the switch off the agent has the card tools instead (src/core/goal-proposals.ts).
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import { MAX_TASK_NOTES, type Agent, type Person, type Task } from '../shared/types'
import { PRIORITY_WORDS, priorityFrom } from './board-card-tools'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { findTask, notFound } from './board-sight'
import { removeEpic, removeGoal, type GoalDeps } from './goals'
import { PROPOR_EPICO, PROPOR_OBJETIVO, same, started } from './goal-proposals'
import { cleanTaskText, cleanTaskTitle } from './task-tools'

type Outcome = { reply: string; error?: boolean; task?: Task; label?: string; detail?: string }

const writes = (): string => L('core.goalManage.writesStraightOnTheBoard')

export const GRAVAR_OBJETIVO: ToolDef = {
  name: 'gravar_objetivo',
  get description() {
    return L('core.goalManage.createsAGoalOnTheBoardOr', { writes: writes() })
  },
  get inputSchema() {
    return PROPOR_OBJETIVO.inputSchema
  }
}

export const GRAVAR_EPICO: ToolDef = {
  name: 'gravar_epico',
  get description() {
    return L('core.goalManage.createsAnEpicInAGoalWith', { writes: writes() })
  },
  get inputSchema() {
    return PROPOR_EPICO.inputSchema
  }
}

export const EDITAR_TAREFA: ToolDef = {
  name: 'editar_tarefa',
  get description() {
    return L('core.goalManage.changesATaskOnTheBoardOf')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('core.goalManage.taskReferenceAsVerQuadro') },
        titulo: { type: 'string', description: L('core.goalManage.newTitle') },
        detalhes: { type: 'string', description: L('core.goalManage.newDetailsInPlaceOfTodays') },
        para: { type: 'string', description: L('core.goalManage.whoTakesItOverTheHandleOr') },
        epico: { type: 'string', description: L('core.goalManage.titleOfAnOpenEpicToPutThe') },
        prioridade: { type: 'string', enum: PRIORITY_WORDS, description: L('core.batch.argPriority') }
      },
      required: ['tarefa']
    }
  }
}

export const APAGAR_DO_QUADRO: ToolDef = {
  name: 'apagar_do_quadro',
  get description() {
    return L('core.goalManage.deletesFromTheBoardAGoal')
  },
  inputSchema: {
    type: 'object' as const,
    properties: {
      tipo: { type: 'string', enum: ['objetivo', 'epico'] },
      titulo: { type: 'string', description: L('core.goalManage.titleOfTheGoalOrTheEpic') },
      motivo: { type: 'string', description: L('core.goalManage.whyInOneSentence') }
    },
    required: ['tipo', 'titulo']
  }
}

export const GOAL_MANAGE_TOOL_NAMES = [GRAVAR_OBJETIVO.name, GRAVAR_EPICO.name, EDITAR_TAREFA.name, APAGAR_DO_QUADRO.name]

const quoted = (titles: string[]): string => titles.map((t) => `"${t}"`).join(', ') || L('core.goalManage.none')
const refuse = (reply: string): Outcome => ({ reply, error: true })

// `editar_tarefa`. `pickable`: the team agents the person sees.
export function editTask(db: Db, emit: (e: CoreEvent) => void, owner: Person, args: Record<string, unknown>, pickable: Agent[]): Outcome {
  const mine = db.tasks(owner.id)
  const task = findTask(mine, args['tarefa'])
  if (!task) return refuse(L('core.goalManage.nothingChangedNotfound', { notFound: notFound(mine, args['tarefa']) }))
  if (task.state === 'done') return refuse(L('core.goalManage.taskTitleIsAlreadyDoneNothing', { title: task.title }))
  if (task.state === 'review') return refuse(L('core.goalManage.taskTitleIsInReviewNameDecides', { title: task.title, name: owner.name }))
  if (task.suggestedBy) return refuse(L('core.goalManage.titleIsASuggestionWaiting', { title: task.title, name: owner.name }))

  const changes: string[] = []
  let { title, notes, agentId, epicId } = task
  const newTitle = cleanTaskTitle(args['titulo'])
  if (newTitle && newTitle !== task.title) {
    if (mine.some((t) => t.id !== task.id && t.state !== 'done' && same(t.title) === same(newTitle))) return refuse(L('core.goalManage.anotherTaskNewtitleAlready', { newTitle }))
    title = newTitle
    changes.push(L('core.goalManage.titleNewtitle', { newTitle }))
  }
  if (args['detalhes'] !== undefined) {
    const text = cleanTaskText(args['detalhes'], MAX_TASK_NOTES)
    if (text !== (task.notes ?? '')) {
      notes = text || undefined
      changes.push(text ? L('core.goalManage.details') : L('core.goalManage.detailsCleared'))
    }
  }
  const para = typeof args['para'] === 'string' ? args['para'].trim().replace(/^@/, '').toLowerCase() : ''
  if (para) {
    const doer = pickable.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para)
    if (!doer) return refuse(L('core.goalManage.iCouldntFindParaOnTheTeam', { para, pickable: pickable.map((a) => `@${a.handle} (${a.name})`).join(', '), hasPickable: !!pickable.map((a) => `@${a.handle} (${a.name})`).join(', ') }))
    if (doer.id !== task.agentId) {
      // Work already started stays with who started it.
      if (started(task)) return refuse(L('core.goalManage.titleWasAlreadyStartedIt', { title: task.title }))
      if (task.routineId) return refuse(L('core.goalManage.routineWorksOnTitleStopRepeating', { title: task.title }))
      const channel = task.conversationId ? db.conversation(task.conversationId) : undefined
      if (channel && !channel.members.includes(doer.id)) return refuse(L('core.goalManage.handleIsntInThatTasksChannel', { handle: doer.handle }))
      agentId = doer.id
      changes.push(L('core.goalManage.nowWithHandle', { handle: doer.handle }))
    }
  }
  const wanted = typeof args['epico'] === 'string' ? args['epico'].trim() : ''
  if (wanted) {
    if (['nenhum', 'none', 'ninguem'].includes(same(wanted))) {
      if (epicId) {
        epicId = undefined
        changes.push(L('core.goalManage.outOfItsEpic'))
      }
    } else {
      const open = db.epics(owner.id).filter((e) => e.state === 'open')
      const epic = open.find((e) => same(e.title) === same(wanted))
      if (!epic) return refuse(L('core.goalManage.iCouldntFindTheEpicWanted', { wanted, quoted: quoted(open.map((e) => e.title)) }))
      if (epic.id !== task.epicId) {
        epicId = epic.id
        changes.push(L('core.goalManage.inTheEpicTitle', { title: epic.title }))
      }
    }
  }
  const priority = priorityFrom(args['prioridade'])
  if (priority !== undefined && priority !== task.priority) changes.push(L('core.batch.priorityIsNow', { priority: String(args['prioridade']).trim().toLowerCase() }))
  if (!changes.length) return refuse(L('core.goalManage.nothingChangesInTitleWith', { title: task.title }))

  const saved: Task = { ...task, title, notes, agentId, epicId, ...(priority !== undefined ? { priority } : {}) }
  db.saveTask(saved)
  if (priority !== undefined && priority !== task.priority) db.setTaskPriority(task.id, priority)
  emit({ type: 'tasks', for: owner.id })
  if (epicId !== task.epicId) emit({ type: 'goals', for: owner.id })
  return { task: saved, reply: L('core.goalManage.iChangedTheTaskTitleChanges', { title: task.title, changes: changes.join(', ') }) }
}

// `apagar_do_quadro`: only what is empty, the rule of undoing a card (checkGoalUndo).
export function removeFromBoard(deps: GoalDeps, ownerId: string, args: Record<string, unknown>): Outcome {
  const { db } = deps
  const kind = same(String(args['tipo'] ?? ''))
  const wanted = typeof args['titulo'] === 'string' ? args['titulo'] : ''
  if (!wanted.trim()) return refuse(L('core.goalManage.titleTituloIsMissing'))
  if (kind === 'objetivo' || kind === 'goal') {
    const goals = db.goals(ownerId)
    const g = goals.find((x) => same(x.title) === same(wanted))
    if (!g) return refuse(L('core.goalManage.iCouldntFindTheGoalWanted', { wanted, quoted: quoted(goals.map((x) => x.title)) }))
    if (goals.filter((x) => same(x.title) === same(wanted)).length > 1) return refuse(L('core.goalManage.thereIsMoreThanOneGoalNamed', { wanted }))
    if (db.epics(ownerId).some((e) => e.goalId === g.id) || db.readingsOf(g.id).length || g.measure.routineId)
      return refuse(L('core.goalManage.goalTitleAlreadyHasEpics', { title: g.title }))
    removeGoal(deps, g.id, ownerId)
    return { label: L('core.goalManage.deletedAGoal'), detail: g.title, reply: L('core.goalManage.iDeletedTheGoalTitleWhich', { title: g.title }) }
  }
  if (kind === 'epico' || kind === 'epic') {
    const epics = db.epics(ownerId)
    const e = epics.find((x) => same(x.title) === same(wanted))
    if (!e) return refuse(L('core.goalManage.iCouldntFindTheEpicWanted2', { wanted, quoted: quoted(epics.map((x) => x.title)) }))
    if (epics.filter((x) => same(x.title) === same(wanted)).length > 1) return refuse(L('core.goalManage.thereIsMoreThanOneEpicNamed', { wanted }))
    if (db.notesOf(e.id).length) return refuse(L('core.goalManage.epicTitleAlreadyHasWorkNotes', { title: e.title }))
    const tasks = db.tasks(ownerId).filter((t) => t.epicId === e.id)
    const work = tasks.filter(started)
    if (work.length) return refuse(L('core.goalManage.epicTitleAlreadyHasWorkQuoted', { title: e.title, quoted: quoted(work.slice(0, 3).map((t) => t.title)) }))
    removeEpic(deps, e.id, ownerId)
    const left = tasks.length === 1
      ? L('core.goalManage.itsTaskNotStartedStaysOn')
      : tasks.length ? L('core.goalManage.itsTaskscountTasksNoneStarted', { tasksCount: tasks.length }) : ''
    return { label: L('core.goalManage.deletedAnEpic'), detail: e.title, reply: L('core.goalManage.iDeletedTheEpicTitleLeft', { title: e.title, left }) }
  }
  return refuse(L('core.goalManage.tipoGoesAsObjetivoOrEpico'))
}
