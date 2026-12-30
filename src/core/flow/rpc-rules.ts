// The methods that change a board's rules and its roadmap.
import type { FlowAccessInput } from '../../shared/flow/view'
import { addStage, archiveBoard, createBoard, editBoard, editStage, pauseStage, removeCategory, removeField, removeStage, removeType, reorderStages, restoreBoard, resumeStage, saveCategory, saveField, saveType, setAccess, setPace } from './ops-board'
import { createProject, deleteProject, editProject, finishProject, removeMilestone, saveMilestone, setProjectAfter } from './ops-project'
import { checked, type FlowMethod, type Has } from './rpc'

type RuleMethod = Extract<FlowMethod, `flow${'CreateBoard' | 'EditBoard' | 'ArchiveBoard' | 'AddStage' | 'EditStage' | 'RemoveStage' | 'OrderStages' | 'PauseStage' | 'SaveType' | 'RemoveType' | 'SaveCategory' | 'RemoveCategory' | 'SaveField' | 'RemoveField' | 'SetAccess' | 'SetPace' | 'CreateProject' | 'EditProject' | 'LinkProjects' | 'SaveMilestone' | 'RemoveMilestone' | 'FinishProject' | 'DeleteProject'}`>

const MILESTONE = { name: 's', date: 's' }
const BASE = { why: 's?', doneWhen: 's?', outOfScope: 's?' }
const accessGiven = (a: FlowAccessInput): FlowAccessInput => checked(a, { base: 's?', people: 'o?', agentBase: 's?', agents: 'o?' })
// Every value of a map is words.
function wordsOnly(all: Record<string, string>): Record<string, string> {
  return checked(all, Object.fromEntries(Object.keys(all).map((k) => [k, 's'])))
}

export const ruleMethods: Has<RuleMethod> = {
  // ---------- the board ----------
  flowCreateBoard: ({ access, ...p }, x) => x.ran(createBoard(x.deps, x.me, { ...p, ...(access ? { access: accessGiven(access) } : {}) })),
  flowEditBoard: (p, x) => x.ran(editBoard(x.deps, x.me, p)),
  flowArchiveBoard: ({ archived, ...p }, x) => x.ran(archived ? archiveBoard(x.deps, x.me, p) : restoreBoard(x.deps, x.me, p)),

  // ---------- its stages ----------
  flowAddStage: (p, x) => x.ran(addStage(x.deps, x.me, p), 'stageId'),
  flowEditStage: (p, x) => x.ran(editStage(x.deps, x.me, p), 'stageId'),
  flowRemoveStage: (p, x) => x.ran(removeStage(x.deps, x.me, p), 'stageId'),
  flowOrderStages: (p, x) => x.ran(reorderStages(x.deps, x.me, p)),
  flowPauseStage: ({ paused, until, ...p }, x) => x.ran(paused ? pauseStage(x.deps, x.me, { ...p, ...(until === undefined ? {} : { until }) }) : resumeStage(x.deps, x.me, p)),

  // ---------- types, categories, fields ----------
  flowSaveType: (p, x) => x.ran(saveType(x.deps, x.me, p), 'typeId'),
  flowRemoveType: (p, x) => x.ran(removeType(x.deps, x.me, p)),
  flowSaveCategory: (p, x) => x.ran(saveCategory(x.deps, x.me, p), 'categoryId'),
  flowRemoveCategory: (p, x) => x.ran(removeCategory(x.deps, x.me, p)),
  flowSaveField: ({ renamed, ...p }, x) => x.ran(saveField(x.deps, x.me, { ...p, ...(renamed ? { renamed: wordsOnly(renamed) } : {}) }), 'fieldId'),
  flowRemoveField: (p, x) => x.ran(removeField(x.deps, x.me, p)),

  // ---------- who gets in, hours and pace ----------
  flowSetAccess: (p, x) => x.ran(setAccess(x.deps, x.me, p)),
  flowSetPace: (p, x) => x.ran(setPace(x.deps, x.me, p)),

  // ---------- the roadmap ----------
  flowCreateProject: ({ milestones, ...p }, x) => x.ran(createProject(x.deps, x.me, { ...p, ...(milestones ? { milestones: milestones.map((m) => checked(m, MILESTONE)) } : {}) })),
  flowEditProject: ({ base, ...p }, x) => x.ran(editProject(x.deps, x.me, { ...p, ...(base ? { base: checked(base, BASE) } : {}) })),
  flowLinkProjects: (p, x) => x.ran(setProjectAfter(x.deps, x.me, p)),
  flowSaveMilestone: (p, x) => x.ran(saveMilestone(x.deps, x.me, p), 'milestoneId'),
  flowRemoveMilestone: (p, x) => x.ran(removeMilestone(x.deps, x.me, p)),
  flowFinishProject: (p, x) => x.ran(finishProject(x.deps, x.me, p)),
  flowDeleteProject: (p, x) => x.ran(deleteProject(x.deps, x.me, p))
}
