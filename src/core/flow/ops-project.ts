// The roadmap: projects with dates, milestones, what comes after what, and their notes. Whoever edits the board edits
// them. Moving a project's end pushes the ones that come after it.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_NOTE, MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../shared/cards'
import { UserError } from '../../shared/errors'
import { addDays, dayMs, daysTo, moveMilestones, push } from '../../shared/flow/progress'
import { leadsTo } from '../../shared/flow/rules'
import type { FlowMilestone, FlowProject } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { assertBase, assertWorker, assertYear, need, oneLine, pick, runOp, text, type Op, type OpResult } from './ops-base'
import type { Actor, FlowDeps } from './world'

export interface ProjectResult extends OpResult {
  project?: FlowProject
  pushed?: FlowProject[] // the others whose dates moved with it
  moved?: true // its own dates aren't the ones asked: it starts after what comes before it
}

export interface ProjectFields {
  name?: string
  categoryId?: string | null
  lead?: string | null
  why?: string | null
  doneWhen?: string | null
  outOfScope?: string | null
}
// Each text as it was when its edit began.
export type ProjectBase = Partial<Record<'why' | 'doneWhen' | 'outOfScope', string>>
export interface ProjectDates { start?: string | null; end?: string | null } // yyyy-mm-dd

const projectGone = (): UserError => new UserError(L('core.flow.project.gone'))

function dayOf(v: unknown): string | undefined {
  if (v === null || v === undefined || v === '') return undefined
  const s = typeof v === 'string' ? v.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(dayMs(s)) || addDays(s, 0) !== s) throw new UserError(L('core.flow.project.badDay'))
  assertYear(Number(s.slice(0, 4)))
  return s
}

// Moved along with another, one could end up past the years a date may have.
function assertDays(all: FlowProject[]): void {
  for (const p of all) for (const d of [p.start, p.end, ...p.milestones.map((m) => m.date)]) if (d) assertYear(Number.parseInt(d, 10))
}

// ---------- the one way a project changes ----------

interface Change { project: FlowProject; all: FlowProject[]; pushed: FlowProject[] }

function onProject(deps: FlowDeps, actor: Actor, projectId: string, now: number, what: string, fn: (op: Op, c: Change) => Record<string, unknown> | void): ProjectResult {
  const boardId = deps.db.flow.project(projectId)?.boardId
  if (!boardId) throw projectGone()
  let change: Change | undefined
  const out = runOp(deps, actor, { boardId }, now, (op) => {
    const all = deps.db.flow.projects(boardId)
    const project = all.find((p) => p.id === projectId)
    if (!project) throw projectGone()
    const before = JSON.stringify(project)
    change = { project, all, pushed: [] }
    const more = fn(op, change)
    if (JSON.stringify(project) === before && !change.pushed.length) return
    assertDays(change.pushed)
    for (const p of [project, ...change.pushed]) deps.db.flow.saveProject(p)
    const data = { ...more, ...(change.pushed.length ? { pushed: change.pushed.map((p) => p.id) } : {}) }
    op.event = { what, projectId, ...(Object.keys(data).length ? { data } : {}) }
  })
  return { ...out, project: change!.project, ...(change!.pushed.length ? { pushed: change!.pushed } : {}) }
}

function apply(op: Op, p: FlowProject, input: ProjectFields): void {
  if (input.name !== undefined) p.name = need(oneLine(input.name, MAX_CARD_TITLE), L('core.flow.project.needName'))
  if (input.categoryId !== undefined) p.categoryId = input.categoryId ? pick(op.board.categories, input.categoryId, (valid) => L('core.flow.ops.noSuchCategory', { valid })).id : undefined
  if (input.lead !== undefined) p.lead = input.lead ? (input.lead === p.lead ? p.lead : assertWorker(op, input.lead)) : undefined
  if (input.why !== undefined) p.why = text(input.why, MAX_CARD_TEXT) || undefined
  if (input.doneWhen !== undefined) p.doneWhen = text(input.doneWhen, MAX_CARD_TEXT) || undefined
  if (input.outOfScope !== undefined) p.outOfScope = text(input.outOfScope, MAX_CARD_TEXT) || undefined
}

// Open milestones go along when the project only changes place, not length.
function dates(p: FlowProject, input: ProjectDates): boolean {
  const start = input.start === undefined ? p.start : dayOf(input.start)
  const end = input.end === undefined ? p.end : dayOf(input.end)
  // Which of the two is wrong is not ours to guess.
  if (start && end && end < start) throw new UserError(L('core.flow.project.endBeforeStart', { start, end }))
  if (start === p.start && end === p.end) return false
  if (start && end && p.start && p.end && daysTo(p.start, p.end) === daysTo(start, end)) p.milestones = moveMilestones(p, daysTo(p.start, start))
  p.start = start
  p.end = end
  assertDays([p])
  return true
}

function comeAfter(all: FlowProject[], p: FlowProject, beforeId: string): void {
  const before = all.find((x) => x.id === beforeId)
  if (!before) throw projectGone()
  if (before.id === p.id || leadsTo(all, before.id, p.id)) throw new UserError(L('core.flow.project.circle'))
  if (!p.after.includes(before.id)) p.after = [...p.after, before.id]
}

export function createProject(deps: FlowDeps, actor: Actor, input: { boardId: string; name: string; after?: string[]; milestones?: { name: string; date: string }[] } & ProjectFields & ProjectDates, now = Date.now()): ProjectResult {
  let made: FlowProject | undefined
  let moved: FlowProject[] = []
  let late = false
  const out = runOp(deps, actor, { boardId: input.boardId }, now, (op) => {
    const all = deps.db.flow.projects(op.board.id)
    const p: FlowProject = { id: randomUUID(), boardId: op.board.id, name: '', milestones: [], after: [], position: Math.max(0, ...all.map((x) => x.position)) + 1, createdAt: now }
    apply(op, p, { ...input, name: input.name ?? '' })
    dates(p, { start: input.start, end: input.end })
    const asked = p.start
    p.milestones = (input.milestones ?? []).map((m) => milestone(m)).sort(byDate)
    all.push(p)
    for (const id of input.after ?? []) comeAfter(all, p, id)
    for (const id of p.after) moved.push(...push(all, id))
    assertDays([p, ...moved])
    for (const x of new Set([p, ...moved])) deps.db.flow.saveProject(x)
    made = p
    late = p.start !== asked
    moved = [...new Set(moved)].filter((x) => x.id !== p.id)
    op.event = { what: 'project_created', projectId: p.id }
  })
  return { ...out, project: made, ...(moved.length ? { pushed: moved } : {}), ...(late ? { moved: true } : {}) }
}

export function editProject(deps: FlowDeps, actor: Actor, input: { projectId: string; base?: ProjectBase } & ProjectFields & ProjectDates, now = Date.now()): ProjectResult {
  return onProject(deps, actor, input.projectId, now, 'project_edited', (op, c) => {
    for (const k of ['why', 'doneWhen', 'outOfScope'] as const) {
      const next = input[k]
      if (next !== undefined) assertBase(input.base?.[k], c.project[k], next)
    }
    apply(op, c.project, input)
    if (dates(c.project, input)) c.pushed = push(c.all, c.project.id)
  })
}
export const setProjectDates = (deps: FlowDeps, actor: Actor, input: { projectId: string } & ProjectDates, now = Date.now()): ProjectResult => editProject(deps, actor, input, now)

export function setProjectAfter(deps: FlowDeps, actor: Actor, input: { projectId: string; afterId: string; linked: boolean }, now = Date.now()): ProjectResult {
  let late = false
  const out = onProject(deps, actor, input.projectId, now, input.linked ? 'project_linked' : 'project_unlinked', (_op, c) => {
    if (!input.linked) {
      c.project.after = c.project.after.filter((id) => id !== input.afterId)
      return
    }
    comeAfter(c.all, c.project, input.afterId)
    const was = c.project.start
    c.pushed = push(c.all, input.afterId).filter((p) => p.id !== c.project.id)
    late = c.project.start !== was
  })
  return late ? { ...out, moved: true } : out
}

// ---------- milestones ----------

const byDate = (a: FlowMilestone, b: FlowMilestone): number => a.date.localeCompare(b.date)
function milestone(input: { name?: string; date?: string; done?: boolean }, had?: FlowMilestone): FlowMilestone {
  const name = input.name === undefined && had ? had.name : need(oneLine(input.name, MAX_CARD_TITLE), L('core.flow.project.needMilestoneName'))
  const date = input.date === undefined && had ? had.date : dayOf(input.date)
  if (!date) throw new UserError(L('core.flow.project.badDay'))
  const done = input.done ?? had?.done
  return { id: had?.id ?? randomUUID(), name, date, ...(done ? { done: true as const } : {}) }
}
const milestoneIn = (p: FlowProject, id: string): FlowMilestone => {
  const m = p.milestones.find((x) => x.id === id)
  if (!m) throw new UserError(L('core.flow.project.noMilestone'))
  return m
}

export function saveMilestone(deps: FlowDeps, actor: Actor, input: { projectId: string; milestoneId?: string; name?: string; date?: string; done?: boolean }, now = Date.now()): ProjectResult {
  return onProject(deps, actor, input.projectId, now, 'milestone_saved', (_op, c) => {
    const had = input.milestoneId ? milestoneIn(c.project, input.milestoneId) : undefined
    const saved = milestone(input, had)
    c.project.milestones = [...c.project.milestones.filter((m) => m.id !== had?.id), saved].sort(byDate)
    return { milestoneId: saved.id }
  })
}
export function removeMilestone(deps: FlowDeps, actor: Actor, input: { projectId: string; milestoneId: string }, now = Date.now()): ProjectResult {
  return onProject(deps, actor, input.projectId, now, 'milestone_removed', (_op, c) => {
    const m = milestoneIn(c.project, input.milestoneId)
    c.project.milestones = c.project.milestones.filter((x) => x.id !== m.id)
  })
}

// ---------- the end ----------

export function finishProject(deps: FlowDeps, actor: Actor, input: { projectId: string; done: boolean }, now = Date.now()): ProjectResult {
  return onProject(deps, actor, input.projectId, now, input.done ? 'project_done' : 'project_reopened', (_op, c) => {
    if (input.done) c.project.doneAt ??= now
    else delete c.project.doneAt
  })
}

// Only who runs the board, and a person, like deleting a card. Its cards go on without a project.
export function deleteProject(deps: FlowDeps, actor: Actor, input: { projectId: string }, now = Date.now()): ProjectResult {
  const p = deps.db.flow.project(input.projectId)
  if (!p) throw projectGone()
  return runOp(deps, actor, { boardId: p.boardId }, now, (op) => {
    if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
    for (const c of deps.db.flow.cardsOfProject(p.id)) op.saveCard({ ...c, projectId: undefined })
    for (const x of deps.db.flow.projects(p.boardId)) if (x.after.includes(p.id)) deps.db.flow.saveProject({ ...x, after: x.after.filter((id) => id !== p.id) })
    deps.db.flow.dropProject(p.id)
    op.touch()
    // No projectId: its history went with it.
    op.event = { what: 'project_deleted', data: { name: p.name, ref: p.id } }
  }, { role: 'admin' })
}

// ---------- notes: news and what was learned ----------

export function addProjectNote(deps: FlowDeps, actor: Actor, input: { projectId: string; text: string }, now = Date.now()): ProjectResult {
  const p = deps.db.flow.project(input.projectId)
  if (!p) throw projectGone()
  return runOp(deps, actor, { boardId: p.boardId }, now, (op) => {
    const said = need(text(input.text, MAX_CARD_NOTE), L('core.flow.ops.writeSomething'))
    const noteId = randomUUID()
    deps.db.flow.saveNote({ projectId: p.id, id: noteId, at: now, by: actor.id, text: said })
    op.event = { what: 'project_note', projectId: p.id, data: { noteId } }
  })
}

// Only one's own.
function onNote(deps: FlowDeps, actor: Actor, noteId: string, now: number, what: string, fn: (note: Parameters<FlowDeps['db']['flow']['saveNote']>[0]) => void): ProjectResult {
  const note = deps.db.flow.note(noteId)
  const p = note && 'projectId' in note ? deps.db.flow.project(note.projectId) : undefined
  if (!note || !p) throw new UserError(L('core.flow.ops.commentGone'))
  if (note.by !== actor.id) throw new UserError(L('core.flow.ops.commentNotYours'))
  return runOp(deps, actor, { boardId: p.boardId }, now, (op) => {
    fn(note)
    op.event = { what, projectId: p.id }
  })
}
export function editProjectNote(deps: FlowDeps, actor: Actor, input: { noteId: string; text: string }, now = Date.now()): ProjectResult {
  return onNote(deps, actor, input.noteId, now, 'project_note_edited', (note) => deps.db.flow.saveNote({ ...note, text: need(text(input.text, MAX_CARD_NOTE), L('core.flow.ops.writeSomething')) }))
}
export function removeProjectNote(deps: FlowDeps, actor: Actor, input: { noteId: string }, now = Date.now()): ProjectResult {
  return onNote(deps, actor, input.noteId, now, 'project_note_removed', (note) => deps.db.flow.dropNote(note.id))
}
