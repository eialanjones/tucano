// The methods that change a card, its subtasks, what is said on it and its documents.
import { UserError } from '../../shared/errors'
import type { FlowDocInput, FlowStepInput } from '../../shared/flow/view'
import { L } from '../../shared/lang'
import { acceptSuggestion, archiveCard, createCard, deleteCard, dismissSuggestion, dropLead, editCard, giveCard, linkCards, takeCard, unlinkCards } from './ops-card'
import { answerCard, moveCard, undoMove } from './ops-move'
import { addProjectNote, editProjectNote, removeProjectNote } from './ops-project'
import { startByHand, stopCard } from './ops-start'
import { addSteps, answerStep, doneSteps, editStep, removeSteps, reorderSteps, setStepWho, undoneSteps, unwaitSteps, waitSteps } from './ops-step'
import { addComment, editComment, hangDoc, hangProjectDoc, removeComment, unhangDoc, unhangProjectDoc } from './ops-talk'
import { checked, type Call, type FlowMethod, type Has } from './rpc'

const STEP = { title: 's', notes: 's?', who: 's?', stageId: 's?', dueAt: 'n?', ok: 'b?' }
const DOC = { docId: 's?', url: 's?', name: 's?' }
const WAIT = { kind: 's', about: 's?', until: 's?', text: 's?' }
const stepsGiven = (all: FlowStepInput[]): FlowStepInput[] => all.map((s) => checked(s, STEP))
const docsGiven = (all: FlowDocInput[]): FlowDocInput[] => all.map((d) => checked(d, DOC))

type CardMethod = Extract<FlowMethod, `flow${'CreateCard' | 'EditCard' | 'MoveCard' | 'UndoMove' | 'AnswerCard' | 'TakeCard' | 'DropLead' | 'GiveCard' | 'LinkCards' | 'ArchiveCard' | 'DeleteCard' | 'AnswerSuggestion' | 'Start' | 'Stop' | 'AddSteps' | 'EditStep' | 'OrderSteps' | 'RemoveSteps' | 'StepWho' | 'StepDone' | 'StepWait' | 'AnswerStep' | 'Comment' | 'EditComment' | 'RemoveComment' | 'HangDoc' | 'UnhangDoc'}`>

// On a card or on a project: one of them.
function place(p: { cardId?: string; projectId?: string; stepId?: string }): { cardId: string; stepId?: string } | { projectId: string } {
  if (p.cardId && !p.projectId) return { cardId: p.cardId, ...(p.stepId ? { stepId: p.stepId } : {}) }
  if (p.projectId && !p.cardId && !p.stepId) return { projectId: p.projectId }
  throw new UserError(L('shared.rpcShapes.invalidRequestField', { field: p.projectId ? 'cardId' : 'projectId' }))
}
const onProject = (x: Call, noteId: string): boolean => 'projectId' in (x.deps.db.flow.note(noteId) ?? {})

export const cardMethods: Has<CardMethod> = {
  // ---------- the card ----------
  flowCreateCard: ({ steps, docs, ...p }, x) => x.ran(createCard(x.deps, x.me, { ...p, ...(steps ? { steps: stepsGiven(steps) } : {}), ...(docs ? { docs: docsGiven(docs) } : {}) }, x.docs)),
  flowEditCard: (p, x) => x.ran(editCard(x.deps, x.me, p)),
  flowMoveCard: (p, x) => x.ran(moveCard(x.deps, x.me, p)),
  flowUndoMove: (p, x) => x.ran(undoMove(x.deps, x.me, p)),
  flowAnswerCard: (p, x) => x.ran(answerCard(x.deps, x.me, p)),
  flowTakeCard: (p, x) => x.ran(takeCard(x.deps, x.me, p)),
  flowDropLead: (p, x) => x.ran(dropLead(x.deps, x.me, p)),
  flowGiveCard: (p, x) => x.ran(giveCard(x.deps, x.me, p)),
  flowLinkCards: ({ linked, ...p }, x) => x.ran((linked ? linkCards : unlinkCards)(x.deps, x.me, p)),
  flowArchiveCard: (p, x) => x.ran(archiveCard(x.deps, x.me, p)),
  flowDeleteCard: (p, x) => x.ran(deleteCard(x.deps, x.me, p)),
  flowAnswerSuggestion: ({ cardId, yes }, x) => x.ran((yes ? acceptSuggestion : dismissSuggestion)(x.deps, x.me, { cardId })),
  flowStart: (p, x) => x.ran(startByHand(x.deps, x.me, p)),
  flowStop: (p, x) => x.ran(stopCard({ ...x.deps, halt: x.halt }, x.me, p)),

  // ---------- its subtasks ----------
  flowAddSteps: ({ cardId, steps }, x) => x.ran(addSteps(x.deps, x.me, { cardId, steps: stepsGiven(steps) }), 'steps'),
  flowEditStep: (p, x) => x.ran(editStep(x.deps, x.me, p)),
  flowOrderSteps: (p, x) => x.ran(reorderSteps(x.deps, x.me, p)),
  flowRemoveSteps: (p, x) => x.ran(removeSteps(x.deps, x.me, p)),
  flowStepWho: (p, x) => x.ran(setStepWho(x.deps, x.me, p)),
  flowStepDone: ({ stepIds, done, result }, x) => x.ran(done ? doneSteps(x.deps, x.me, { stepIds, ...(result ? { result } : {}) }) : undoneSteps(x.deps, x.me, { stepIds })),
  flowStepWait: ({ stepIds, wait }, x) => x.ran(wait ? waitSteps(x.deps, x.me, { stepIds, ...checked(wait, WAIT) }) : unwaitSteps(x.deps, x.me, { stepIds })),
  flowAnswerStep: (p, x) => x.ran(answerStep(x.deps, x.me, p)),

  // ---------- what is said and hangs there ----------
  flowComment: ({ text, ...p }, x) => {
    const at = place(p)
    return x.ran('cardId' in at ? addComment(x.deps, x.me, { ...at, text }) : addProjectNote(x.deps, x.me, { ...at, text }), 'noteId')
  },
  flowEditComment: (p, x) => x.ran((onProject(x, p.noteId) ? editProjectNote : editComment)(x.deps, x.me, p)),
  flowRemoveComment: (p, x) => x.ran((onProject(x, p.noteId) ? removeProjectNote : removeComment)(x.deps, x.me, p)),
  flowHangDoc: ({ docId, url, name, ...p }, x) => {
    const at = place(p)
    const what = { ...(docId ? { docId } : {}), ...(url ? { url } : {}), ...(name ? { name } : {}) }
    return x.ran('cardId' in at ? hangDoc(x.deps, x.me, { ...at, ...what }, x.docs) : hangProjectDoc(x.deps, x.me, { ...at, ...what }, x.docs), 'rowId')
  },
  flowUnhangDoc: (p, x) => x.ran(('projectId' in (x.deps.db.flow.doc(p.rowId) ?? {}) ? unhangProjectDoc : unhangDoc)(x.deps, x.me, p))
}
