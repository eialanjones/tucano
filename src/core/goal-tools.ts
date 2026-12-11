// The goals seen from the agents' side: `registrar_medida` (in the run of a goal's measuring routine) and
// `anotar_no_epico` (in a run that works on an epic's task). Same shape as task-tools.ts.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { MAX_EPIC_NOTE, type Goal } from '../shared/goals'
import type { Agent, Task } from '../shared/types'
import { addNote, addReading, type GoalDeps } from './goals'
import type { ToolDef } from './gateway'
import { cleanTaskText } from './task-tools'

export const REGISTRAR_MEDIDA: ToolDef = {
  name: 'registrar_medida',
  get description() {
    return L('core.goalTools.recordsTodaysReadingOfThe')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        valor: { type: 'number', description: L('core.goalTools.todaysNumberForACondition') },
        prova: { type: 'string', description: L('core.goalTools.whereTheNumberCameFromThe') },
        protecao: { type: 'number', description: L('core.goalTools.optionalTodaysValueOfWhat') }
      },
      required: ['valor']
    }
  }
}

export const ANOTAR_NO_EPICO: ToolDef = {
  name: 'anotar_no_epico',
  get description() {
    return L('core.goalTools.savesToTheMemoryOfThisTasks', { maxEpicNote: MAX_EPIC_NOTE })
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: { nota: { type: 'string', maxLength: MAX_EPIC_NOTE, description: L('core.goalTools.decisionOrWhatWasLearned') } },
      required: ['nota']
    }
  }
}

export const GOAL_TOOL_NAMES = new Set([REGISTRAR_MEDIDA.name, ANOTAR_NO_EPICO.name])

type Outcome = { reply: string; error?: boolean; detail?: string }

// `registrar_medida`: from a run of the goal's measuring routine.
export function recordMeasure(deps: GoalDeps, goal: Goal | undefined, agent: Agent, args: Record<string, unknown>): Outcome {
  if (!goal || goal.state !== 'active') return { reply: L('core.goalTools.thisRoutineNoLongerMeasures'), error: true }
  const value = typeof args['valor'] === 'number' ? args['valor'] : Number.NaN
  if (!Number.isFinite(value)) return { reply: L('core.goalTools.valueValorIsMissingANumber'), error: true }
  const guard = args['protecao']
  if (guard !== undefined && !(typeof guard === 'number' && Number.isFinite(guard))) return { reply: L('core.goalTools.guardProtecaoHasToBeANumber'), error: true }
  try {
    const r = addReading(deps, { goalId: goal.id, value, note: cleanTaskText(args['prova'], 600) || undefined, ...(typeof guard === 'number' ? { guardValue: guard } : {}) }, goal.owner, agent.id)
    const reached = deps.db.goal(goal.id)?.state === 'reached'
    return {
      detail: `${goal.title}: ${r.value}`,
      reply: reached
        ? L('core.goalTools.readingRecordedValueTheGoal', { value: r.value, title: goal.title })
        : L('core.goalTools.readingRecordedValueNothing', { value: r.value })
    }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}

// `anotar_no_epico`: from a run working on an epic's task.
export function noteToEpic(deps: GoalDeps, task: Task | undefined, agent: Agent, args: Record<string, unknown>): Outcome {
  const epic = task?.epicId ? deps.db.epic(task.epicId) : undefined
  if (!task || !epic) return { reply: L('core.goalTools.thisTaskIsNoLongerInAnEpic'), error: true }
  const note = cleanTaskText(args['nota'], MAX_EPIC_NOTE)
  if (!note) return { reply: L('core.goalTools.noteNotaIsMissing'), error: true }
  addNote(deps, epic.id, note, agent.id, task.id)
  return { detail: epic.title, reply: L('core.goalTools.savedToTheEpicsMemoryIts') }
}
