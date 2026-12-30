// The roadmap: projects with dates, milestones, what comes after what, and their notes. Whoever edits the board edits
// them. Moving a project's end pushes the ones that come after it.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_NOTE, MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../shared/cards'
import { UserError } from '../../shared/errors'
import { leadsTo } from '../../shared/flow/rules'
import type { FlowMilestone, FlowProject } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { assertWorker, need, oneLine, pick, runOp, text, type Op, type OpResult } from './ops-base'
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
export interface ProjectDates { start?: string | null; end?: string | null } // yyyy-mm-dd

const projectGone = (): UserError => new UserError(L('core.flow.project.gone'))

// ---------- days, in UTC so no clock change moves them ----------

const DAY = 86_400_000
const dayMs = (d: string): number => Date.parse(`${d}T00:00:00Z`)
const daysTo = (a: string, b: string): number => Math.round((dayMs(b) - dayMs(a)) / DAY)
const addDays = (d: string, n: number): string => new Date(dayMs(d) + n * DAY).toISOString().slice(0, 10)
function dayOf(v: unknown): string | undefined {
  if (v === null || v === undefined || v === '') return undefined
  const s = typeof v === 'string' ? v.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(dayMs(s)) || addDays(s, 0) !== s) throw new UserError(L('core.flow.project.badDay'))
  return s
}

const moveMilestones = (p: FlowProject, by: number): FlowMilestone[] => p.milestones.map((m) => (!m.done && by ? { ...m, date: addDays(m.date, by) } : m))

// Who comes after can't start before the one before ends: each is pushed by what is missing, and so on down the line.
// `all` is changed in place; returns who moved. Finished projects stay where they were.
function push(all: FlowProject[], from: string): FlowProject[] {
  const moved = new Map<string, FlowProject>()
  const queue = [from]
  while (queue.length) {
    const a = all.find((p) => p.id === queue[0])
    queue.shift()
    if (!a?.end) continue
    for (const q of all) {
      if (!q.after.includes(a.id) || q.doneAt || !q.start || !q.end || q.id === from || q.start > a.end) continue
      const by = daysTo(q.start, a.end) + 1
      Object.assign(q, { start: addDays(q.start, by), end: addDays(q.end, by), milestones: moveMilestones(q, by) })
      moved.set(q.id, q)
      queue.push(q.id)
    }
  }
  return [...moved.values()]
}

// ---------- the one way a project changes ----------

interface Change { project: FlowProject; all: FlowProject[]; pushed: FlowProject[] }

function onProject(deps: FlowDeps, actor: Actor, projectId: string, now: number, what: string, fn: (op: Op, c: Change) => void): ProjectResult {
  const boardId = deps.db.flow.project(projectId)?.boardId
  if (!boardId) throw projectGone()
  let change: Change | undefined
  const out = runOp(deps, actor, { boardId }, now, (op) => {
    const all = deps.db.flow.projects(boardId)
    const project = all.find((p) => p.id === projectId)
    if (!project) throw projectGone()
    const before = JSON.stringify(project)
    change = { project, all, pushed: [] }
    fn(op, change)
    if (JSON.stringify(project) === before && !change.pushed.length) return
    for (const p of [project, ...change.pushed]) deps.db.flow.saveProject(p)
    op.event = { what, projectId, ...(change.pushed.length ? { data: { pushed: change.pushed.map((p) => p.id) } } : {}) }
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
    for (const x of new Set([p, ...moved])) deps.db.flow.saveProject(x)
    made = p
    late = p.start !== asked
    moved = [...new Set(moved)].filter((x) => x.id !== p.id)
    op.event = { what: 'project_created', projectId: p.id }
  })
  return { ...out, project: made, ...(moved.length ? { pushed: moved } : {}), ...(late ? { moved: true } : {}) }
}

export function editProject(deps: FlowDeps, actor: Actor, input: { projectId: string } & ProjectFields & ProjectDates, now = Date.now()): ProjectResult {
  return onProject(deps, actor, input.projectId, now, 'project_edited', (op, c) => {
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
    c.project.milestones = [...c.project.milestones.filter((m) => m.id !== had?.id), milestone(input, had)].sort(byDate)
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
    deps.db.flow.saveNote({ projectId: p.id, id: randomUUID(), at: now, by: actor.id, text: said })
    op.event = { what: 'project_note', projectId: p.id }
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
