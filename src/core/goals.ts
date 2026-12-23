// The board's goals (Quadro): what a person wants to reach, the epics that lead there, the readings that say how
// far we are, and the briefing an agent reads when it works on an epic's task. Rules only: the handlers in index.ts
// and the agents' tools (goal-tools.ts, delivery-tools.ts) call in here.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import type { CoreEvent } from '../shared/rpc'
import {
  MAX_BRIEF_NOTES,
  MAX_EPIC_NOTE,
  MAX_EPIC_TEXT,
  MAX_EPIC_TITLE,
  MAX_GOAL_TITLE,
  progressOf,
  targetReached,
  tasksOfGoal,
  type Epic,
  type EpicInput,
  type EpicNote,
  type Goal,
  type GoalInput,
  type GoalsState,
  type Guard,
  type Measure,
  type Reading
} from '../shared/goals'
import { checkPriority, setProjectPriority } from './cards'
import { isTeam, MAX_TASK_RESULT, type Agent, type Routine, type Task, type TaskInput, type TaskState } from '../shared/types'
import type { Db } from './db'
import { dmOwner } from './people'
import type { Routines } from './routines'
import { feedsOf } from './goal-feed'
import { cleanSchedule, cleanTaskText } from './task-tools'

export interface GoalDeps {
  db: Db
  emit: (e: CoreEvent) => void
  routines: Pick<Routines, 'save' | 'remove'>
}

const goalGone = (): UserError => new UserError(L('core.goals.thatGoalNoLongerExists'))
const epicGone = (): UserError => new UserError(L('core.goals.thatEpicNoLongerExists'))
const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const firstLine = (s: string): string => s.split('\n').find((l) => l.trim())?.trim() ?? ''
const text = (s: unknown, max: number): string => cleanTaskText(s, max)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function listGoals(db: Db, owner: string): GoalsState {
  return { goals: db.goals(owner), epics: db.epics(owner), notes: db.epicNotes(owner), readings: db.readings(owner), feeds: feedsOf(db, db.goals(owner)) }
}

const mineGoal = (db: Db, id: string, owner: string): Goal => {
  const g = db.goal(id)
  if (!g || g.owner !== owner) throw goalGone()
  return g
}
const mineEpic = (db: Db, id: string, owner: string): Epic => {
  const e = db.epic(id)
  if (!e || e.owner !== owner) throw epicGone()
  return e
}

// A team agent that is still around.
const teamAgent = (db: Db, id: string): Agent => {
  const a = db.agent(id)
  if (!a || a.archived || !isTeam(a)) throw new UserError(L('core.goals.pickOneOfTheTeamsAgents'))
  return a
}

// The DM an agent has with a person, when there is one.
export const dmOf = (db: Db, agentId: string, personId: string): string | undefined =>
  db.conversations().find((c) => c.kind === 'dm' && c.name === agentId && dmOwner(c, db.ownerId()) === personId)?.id

// The DM an agent has with a person, made when there isn't one yet (a measuring routine speaks there).
export function dmWith(deps: GoalDeps, agentId: string, personId: string): string {
  const { db, emit } = deps
  const had = dmOf(db, agentId, personId)
  if (had) return had
  const id = randomUUID()
  db.createConversation({ id, kind: 'dm', name: agentId, members: [agentId], owner: personId })
  emit({ type: 'conversation', conversation: db.conversation(id)! })
  return id
}

// ---------- goals ----------

function cleanMeasure(db: Db, input: Measure, prev: Measure | undefined): Measure {
  const how = input?.how
  if (how !== 'work' && how !== 'number' && how !== 'check') throw new UserError(L('core.goals.pickHowWeWillKnowWeGotThere'))
  if (how === 'work') return { how }
  const label = text(input.label, 200).replace(/\s+/g, ' ')
  const unit = text(input.unit, 40).replace(/\s+/g, ' ')
  if (how === 'number') {
    if (!finite(input.target)) throw new UserError(L('core.goals.sayTheNumberYouWantToReach'))
    if (input.start !== undefined && !finite(input.start)) throw new UserError(L('core.goals.startingNumberIsNotValid'))
  }
  if (input.agentId) teamAgent(db, input.agentId)
  if (input.agentId && input.schedule) cleanSchedule(input.schedule)
  return {
    how,
    ...(label ? { label } : {}),
    ...(how === 'number' && unit ? { unit } : {}),
    ...(how === 'number' && finite(input.start) ? { start: input.start } : {}),
    ...(how === 'number' ? { target: input.target } : {}),
    ...(how === 'number' && (prev ? prev.source === 'feed' : input.source === 'feed') ? { source: 'feed' as const } : {}), // the dialog never sends it: a fed goal keeps it
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.agentId && input.schedule ? { schedule: cleanSchedule(input.schedule) } : {}),
    ...(prev?.routineId ? { routineId: prev.routineId } : {}) // only this module sets it: never taken from outside
  }
}

function cleanGuard(g: GoalInput['guard']): Guard | undefined {
  if (!g) return undefined
  const label = text(g.label, 200).replace(/\s+/g, ' ')
  if (!label) throw new UserError(L('core.goals.sayWhatMustNotGetWorse'))
  if (!finite(g.limit)) throw new UserError(L('core.goals.sayHowFarThatMayGo'))
  if (g.direction !== 'below' && g.direction !== 'above') throw new UserError(L('core.goals.sayWhetherTheLimitIsACeiling'))
  return { label, limit: g.limit, direction: g.direction }
}

// What the measuring routine tells the agent each time it runs.
const measuringPrompt = (goal: Goal): string => {
  const m = goal.measure
  const what = m.label || goal.title
  const unit = m.unit ? ` ${m.unit}` : ''
  const guard = goal.guard
  return L('core.goals.measureTheGoalTitleCheck', { title: goal.title, how: m.how, what, unit, target: (m.how === 'number') ? m.target : undefined, hasGuard: !!guard, label: guard ? guard.label : undefined, direction: guard ? guard.direction : undefined, limit: guard ? guard.limit : undefined })
}

// The routine that takes the readings follows the goal: made, changed or removed with it.
// Returns the id to keep (undefined: none).
function syncRoutine(deps: GoalDeps, goal: Goal, prev: Goal | undefined): string | undefined {
  const m = goal.measure
  const wanted = goal.state === 'active' && m.how !== 'work' && m.source !== 'feed' && !!m.agentId && !!m.schedule
  const had = prev?.measure.routineId
  if (!wanted) {
    if (had) deps.routines.remove(had)
    return undefined
  }
  try {
    const routine: Routine = deps.routines.save(
      { id: had, name: L('core.goals.measureTitle', { title: goal.title }), agentId: m.agentId!, conversationId: dmWith(deps, m.agentId!, goal.owner), prompt: measuringPrompt(goal), schedule: m.schedule!, enabled: true },
      goal.owner
    )
    return routine.id
  } catch (e) {
    throw new UserError(e instanceof Error ? e.message : String(e))
  }
}

export function saveGoal(deps: GoalDeps, input: GoalInput, owner: string): Goal {
  const { db, emit } = deps
  const prev = input.id ? mineGoal(db, input.id, owner) : undefined
  const title = text(input.title, MAX_GOAL_TITLE).replace(/\s+/g, ' ')
  if (!title) throw new UserError(L('core.goals.writeWhatYouWantToReach'))
  const measure = cleanMeasure(db, input.measure, prev?.measure)
  const guard = input.guard === undefined ? prev?.guard : cleanGuard(input.guard)
  // A work goal's readings come from its tasks, so nothing could ever feed a guard on it.
  if (guard && measure.how === 'work') throw new UserError(L('core.goals.goalMeasuredByItsTasksCannot'))
  const mine = db.goals(owner)
  // Reached is only ever set by the board itself; a person reopens a goal or archives it.
  const asked = input.state === 'active' || input.state === 'archived' ? input.state : prev?.state
  const state = asked ?? 'active'
  const now = Date.now()
  const base: Goal = {
    id: prev?.id ?? randomUUID(),
    owner,
    title,
    measure,
    ...(guard ? { guard } : {}),
    position: prev?.position ?? (mine.length ? Math.max(...mine.map((g) => g.position)) + 1 : 0),
    state,
    createdAt: prev?.createdAt ?? now,
    ...(state === 'reached' && prev?.reachedAt ? { reachedAt: prev.reachedAt } : {})
  }
  const routineId = syncRoutine(deps, base, prev)
  const { routineId: _old, ...bare } = base.measure
  const saved: Goal = { ...base, measure: routineId ? { ...bare, routineId } : bare }
  db.saveGoal(saved)
  // Reopened by hand: it may already be at its target, so look again.
  if (saved.state === 'active') settle(deps, saved.id)
  emit({ type: 'goals', for: owner })
  return db.goal(saved.id) ?? saved
}

export function removeGoal(deps: GoalDeps, id: string, owner: string): void {
  const { db, emit } = deps
  const g = db.goal(id)
  if (!g || g.owner !== owner) return
  if (g.measure.routineId) deps.routines.remove(g.measure.routineId)
  db.removeGoal(id)
  emit({ type: 'goals', for: owner })
  emit({ type: 'tasks', for: owner }) // its tasks leave the epics
}

// The first goal is the one in focus.
export function focusGoal(deps: GoalDeps, id: string, owner: string): void {
  const { db, emit } = deps
  const g = mineGoal(db, id, owner)
  const first = db.goals(owner)[0]
  if (first && first.id !== g.id) db.saveGoal({ ...g, position: first.position - 1 })
  emit({ type: 'goals', for: owner })
}

// ---------- epics ----------

export function saveEpic(deps: GoalDeps, input: EpicInput, owner: string): Epic {
  const { db, emit } = deps
  const prev = input.id ? mineEpic(db, input.id, owner) : undefined
  // '' is a project with no goal; left out keeps the one it has.
  const goalId = input.goalId ?? prev?.goalId ?? ''
  if (goalId) mineGoal(db, goalId, owner)
  if (input.priority !== undefined) checkPriority(input.priority)
  const title = text(input.title, MAX_EPIC_TITLE).replace(/\s+/g, ' ')
  if (!title) throw new UserError(L('core.goals.giveTheEpicAName'))
  const pick = (given: string | undefined, before: string | undefined): string | undefined => (given === undefined ? before : text(given, MAX_EPIC_TEXT) || undefined)
  const why = pick(input.why, prev?.why)
  const doneWhen = pick(input.doneWhen, prev?.doneWhen)
  const outOfScope = pick(input.outOfScope, prev?.outOfScope)
  const agentId = input.agentId === undefined ? prev?.agentId : input.agentId || undefined
  if (agentId && agentId !== prev?.agentId) teamAgent(db, agentId)
  const bet = input.bet === undefined ? prev?.bet : input.bet === null ? undefined : finite(input.bet) ? input.bet : undefined
  if (input.bet !== undefined && input.bet !== null && !finite(input.bet)) throw new UserError(L('core.goals.betHasToBeANumber'))
  const state = input.state ?? prev?.state ?? 'open'
  if (state !== 'open' && state !== 'done') throw new UserError(L('core.goals.invalidEpicState'))
  const now = Date.now()
  const mine = db.epics(owner)
  const position = finite(input.position) ? input.position : (prev?.position ?? (mine.length ? Math.max(...mine.map((e) => e.position)) + 1 : 0))
  const doneAt = state === 'done' ? (prev?.state === 'done' && prev.doneAt ? prev.doneAt : now) : undefined
  const saved: Epic = {
    id: prev?.id ?? randomUUID(),
    goalId,
    owner,
    title,
    ...(why ? { why } : {}),
    ...(doneWhen ? { doneWhen } : {}),
    ...(outOfScope ? { outOfScope } : {}),
    ...(agentId ? { agentId } : {}),
    ...(bet !== undefined ? { bet } : {}),
    position,
    state,
    createdAt: prev?.createdAt ?? now,
    ...(doneAt ? { doneAt } : {})
  }
  db.saveEpic(saved)
  if (input.priority !== undefined && (input.priority ?? undefined) !== prev?.priority) {
    setProjectPriority(deps, saved.id, input.priority, owner)
    emit({ type: 'tasks', for: owner })
  }
  emit({ type: 'goals', for: owner })
  return db.epic(saved.id) ?? saved
}

export function removeEpic(deps: GoalDeps, id: string, owner: string): void {
  const { db, emit } = deps
  const e = db.epic(id)
  if (!e || e.owner !== owner) return
  db.removeEpic(id)
  emit({ type: 'goals', for: owner })
  emit({ type: 'tasks', for: owner })
}

// An epic's memory: what the team decided or learned while working on it.
export function addNote(deps: GoalDeps, epicId: string, noteText: string, by: string, taskId?: string): EpicNote {
  const note: EpicNote = { id: randomUUID(), epicId, at: Date.now(), text: noteText, by, ...(taskId ? { taskId } : {}) }
  deps.db.addEpicNote(note)
  const owner = deps.db.epic(epicId)?.owner
  if (owner) deps.emit({ type: 'goals', for: owner })
  return note
}

// ---------- readings and "reached" ----------

// Marks the goal reached once its target holds (and the guard does): never the other way around by itself.
export function settle(deps: GoalDeps, goalId: string): void {
  const { db, emit } = deps
  const goal = db.goal(goalId)
  if (!goal || goal.state !== 'active') return
  if (goal.measure.source === 'feed') return // the number can be 0 one day and 30 the next: a source's goal is never reached by itself
  const tasks = tasksOfGoal(db.tasks(goal.owner), db.epics(goal.owner), goalId)
  if (!targetReached(goal, db.readingsOf(goalId), tasks)) return
  // It stops measuring: the routine is removed even if this runs inside one of its own runs.
  if (goal.measure.routineId) deps.routines.remove(goal.measure.routineId)
  const { routineId: _gone, ...measure } = goal.measure
  db.saveGoal({ ...goal, measure, state: 'reached', reachedAt: Date.now() })
  emit({ type: 'goals', for: goal.owner })
}

// `by`: the person's id or the agent's.
export function addReading(deps: GoalDeps, p: { goalId: string; value: number; note?: string; guardValue?: number }, owner: string, by: string): Reading {
  const { db, emit } = deps
  const goal = mineGoal(db, p.goalId, owner)
  if (goal.state === 'archived') throw new UserError(L('core.goals.thatGoalIsArchived'))
  if (goal.measure.source === 'feed') throw new UserError(L('core.goals.thisGoalIsMeasuredByASource'))
  if (goal.measure.how === 'work') throw new UserError(L('core.goals.thisGoalCountsAcceptedTasks'))
  if (!finite(p.value)) throw new UserError(L('core.goals.valueHasToBeANumber'))
  if (p.guardValue !== undefined && !finite(p.guardValue)) throw new UserError(L('core.goals.guardValueHasToBeANumber'))
  const note = text(p.note, 600)
  const reading: Reading = {
    id: randomUUID(),
    goalId: goal.id,
    at: Date.now(),
    value: goal.measure.how === 'check' ? (p.value !== 0 ? 1 : 0) : p.value,
    ...(note ? { note } : {}),
    by,
    ...(p.guardValue !== undefined ? { guardValue: p.guardValue } : {})
  }
  db.addReading(reading)
  settle(deps, goal.id)
  emit({ type: 'goals', for: owner })
  return reading
}

// The goal a routine takes readings for (undefined: it measures nothing).
export function goalOfRoutine(db: Db, routine: Pick<Routine, 'id' | 'owner'> | undefined): Goal | undefined {
  if (!routine?.owner) return undefined
  return db.goals(routine.owner).find((g) => g.state === 'active' && g.measure.routineId === routine.id)
}

// ---------- epic work ----------

// The task that has to be accepted first, while it isn't.
export function blockerOf(db: Db, task: Pick<Task, 'blockedBy'>): Task | undefined {
  const b = task.blockedBy ? db.task(task.blockedBy) : undefined
  return b && b.state !== 'done' ? b : undefined
}
export const isBlocked = (db: Db, task: Pick<Task, 'blockedBy'>): boolean => !!blockerOf(db, task)
// Refuses to move a task that still waits for another: the lock holds in every way of starting or finishing it.
export function assertFree(db: Db, task: Pick<Task, 'blockedBy'>): void {
  const blocker = blockerOf(db, task)
  if (blocker) throw new UserError(L('core.goals.thisTaskWaitsForTitleWhich', { title: blocker.title }))
}

// What `saveTask` takes from outside about epics, links and who looks at the work, checked. Left out keeps
// what the task had; null clears.
export function taskLinks(db: Db, owner: string, prev: Task | undefined, input: TaskInput): Pick<Task, 'epicId' | 'blockedBy' | 'reviewerAgentId' | 'personOk'> {
  const epicId = input.epicId === undefined ? prev?.epicId : input.epicId || undefined
  if (epicId && epicId !== prev?.epicId) mineEpic(db, epicId, owner)
  const blockedBy = input.blockedBy === undefined ? prev?.blockedBy : input.blockedBy || undefined
  if (blockedBy && blockedBy !== prev?.blockedBy) {
    // A task that already left "to do" can't be put on hold: its work has begun or ended.
    if (prev?.state === 'doing' || prev?.state === 'review' || prev?.state === 'done') throw new UserError(L('core.goals.thisTaskHasAlreadyStarted'))
    const b = db.task(blockedBy)
    if (!b || b.owner !== owner) throw new UserError(L('core.goals.thatTaskNoLongerExists'))
    // Neither itself nor a loop of tasks waiting on each other.
    for (let at: Task | undefined = b, hops = 0; at && hops < 50; at = at.blockedBy ? db.task(at.blockedBy) : undefined, hops++)
      if (prev && at.id === prev.id) throw new UserError(L('core.goals.taskCannotWaitForItselfOr'))
  }
  const reviewerAgentId = input.reviewerAgentId === undefined ? prev?.reviewerAgentId : input.reviewerAgentId || undefined
  if (reviewerAgentId && reviewerAgentId !== prev?.reviewerAgentId) teamAgent(db, reviewerAgentId)
  const personOk = input.personOk === undefined ? prev?.personOk : input.personOk || undefined
  return { ...(epicId ? { epicId } : {}), ...(blockedBy ? { blockedBy } : {}), ...(reviewerAgentId ? { reviewerAgentId } : {}), ...(personOk ? { personOk: true } : {}) }
}

// What a task keeps through a hand edit: where its work stands. Leaving review by hand ends the wait.
export function carriedWork(prev: Task | undefined, state: TaskState | undefined): Partial<Task> {
  if (!prev) return {}
  return {
    ...(prev.workMessageId ? { workMessageId: prev.workMessageId } : {}),
    ...(prev.startedAt ? { startedAt: prev.startedAt } : {}),
    ...(prev.startedBy ? { startedBy: prev.startedBy } : {}),
    // Done, or reopened after it: it starts over, not where it came back from.
    ...(prev.progress ? { progress: prev.state === 'done' || state === 'done' ? { ...prev.progress, back: undefined } : prev.progress } : {}),
    ...(prev.delivery ? { delivery: prev.delivery } : {}),
    ...(prev.reviewRound ? { reviewRound: prev.reviewRound } : {}),
    ...(prev.reviewNote ? { reviewNote: prev.reviewNote } : {}),
    ...(prev.acceptedAt ? { acceptedAt: prev.acceptedAt } : {}),
    ...(prev.acceptedBy ? { acceptedBy: prev.acceptedBy } : {}),
    // Kept by their own setters; here so the copy built from this has them too (card and priority: the caller's).
    ...(prev.batchId ? { batchId: prev.batchId } : {}),
    ...(prev.closedAs && state === 'done' ? { closedAs: prev.closedAs } : {}),
    ...(state === 'review' && prev.reviewStage ? { reviewStage: prev.reviewStage } : {})
  }
}

// Starting an epic's task keeps its row (the work's dates draw the burndown): it goes to "doing" with the id of the
// message that opens the work. Returns that id, for `runner.send` to use.
export function beginEpicWork(db: Db, task: Task): string {
  assertFree(db, task)
  if (task.state === 'done') throw new UserError(L('core.goals.thisTaskWasAlreadyAccepted'))
  if (task.state === 'review') throw new UserError(L('core.goals.thisTaskWasAlreadyHanded'))
  // Started already: a second start would open another conversation for the same work, with the first still going.
  if (task.state === 'doing' && task.workMessageId) throw new UserError(L('core.goals.thisTaskHasAlreadyStarted2'))
  const id = randomUUID()
  // A to-do on the clock the person starts anyway starts now: its clock goes, or it would wake the agent later.
  db.saveTask({ ...task, state: 'doing', doneAt: undefined, result: undefined, workMessageId: id, startedAt: Date.now(), progress: undefined })
  return id
}

// ---------- the briefing ----------

const describeMeasure = (g: Goal): string => {
  const m = g.measure
  if (m.how === 'work') return L('core.goals.countingTheAcceptedTasks')
  const what = m.label || g.title
  if (m.how === 'check') return L('core.goals.checkingWhetherThisHolds', { what })
  const unit = m.unit ? ` ${m.unit}` : ''
  return L('core.goals.whatToTargetUnit', { what, start: m.start !== undefined, start2: (m.start !== undefined) ? m.start : undefined, unit, target: m.target })
}

const standing = (db: Db, g: Goal): string => {
  if (g.measure.how === 'work') {
    const p = progressOf(tasksOfGoal(db.tasks(g.owner), db.epics(g.owner), g.id))
    return L('core.goals.acceptedOfTotalTasksAccepted', { accepted: p.accepted, total: p.total })
  }
  const latest = db.readingsOf(g.id).at(-1)
  if (!latest) return L('core.goals.noReadingYet')
  if (g.measure.how === 'check') return latest.value === 1 ? L('core.goals.holdsToday') : L('core.goals.doesNotHoldYet')
  const unit = g.measure.unit ? ` ${g.measure.unit}` : ''
  return L('core.goals.nowAtValueUnitTargetTarget', { value: latest.value, unit, target: g.measure.target })
}

// What an agent reads when it works on a task of an epic: where the work leads, what was already decided and
// delivered, what waits on it, and how to hand it in (a reviewer, or a routine's run, isn't told that). Undefined: the task has no epic.
export function epicBriefing(db: Db, task: Pick<Task, 'id' | 'epicId'>, reader: 'author' | 'reviewer' | 'routine' = 'author'): string | undefined {
  const epic = task.epicId ? db.epic(task.epicId) : undefined
  if (!epic) return undefined
  const goal = db.goal(epic.goalId)
  const all = db.tasksOfEpic(epic.id)
  const before = all
    .filter((t) => t.id !== task.id && t.state === 'done')
    .sort((a, b) => (b.acceptedAt ?? b.doneAt ?? 0) - (a.acceptedAt ?? a.doneAt ?? 0))
    .slice(0, 5)
  const next = all.filter((t) => t.blockedBy === task.id && t.state !== 'done')
  const notes = db.notesOf(epic.id).slice(0, MAX_BRIEF_NOTES).reverse() // newest first in the db; read oldest to newest
  const parts = [
    L('core.goals.thisTasksEpicTitle', { title: epic.title }),
    goal ? L('core.goals.itServesTheGoalTitleWhich', { title: goal.title, describeMeasure: describeMeasure(goal), standing: standing(db, goal) }) : '',
    epic.why ? L('core.goals.whyWhy', { why: epic.why }) : '',
    epic.doneWhen ? L('core.goals.doneWhenDonewhen', { doneWhen: epic.doneWhen }) : '',
    epic.outOfScope ? L('core.goals.outOfScopeOutofscope', { outOfScope: epic.outOfScope }) : '',
    before.length ? `${L('core.goals.alreadyAcceptedInThisEpic')}:\n${before.map((t) => `- ${t.title}${t.result ? `: ${oneLine(firstLine(t.result), 140)}` : ''}`).join('\n')}` : '',
    next.length ? `${L('core.goals.whatComesNextWaitsOnThis')}:\n${next.map((t) => `- ${t.title}`).join('\n')}` : '',
    reader !== 'author'
      ? ''
      : L('core.goals.thisTaskOnlyCountsAsDone'),
    notes.length ? `${L('core.goals.whatTheTeamAlreadyDecided')}:\n${notes.map((n) => `- ${oneLine(n.text, MAX_EPIC_NOTE)}`).join('\n')}` : ''
  ]
  return parts.filter(Boolean).join('\n')
}

// A task's result as kept when it is accepted.
export const resultOf = (s: string): string => cleanTaskText(s, MAX_TASK_RESULT)
