// A board task given to a person (Task.personId), by the board's owner, by another person who passes it on, or by an
// agent that needs something only a human does (depende_de: pessoa in andamento_tarefa). The task stays on its owner's
// board and shows on the assignee's "Comigo" through `forAssignee`; the agent waiting on it (blockedBy) wakes when they
// mark it done. A person's task never has an agent, a reviewer or a routine. One with a blockedBy (only a step of its
// owner's own card) has not reached them yet: no assignedAt, no notice, and it can't be done before its turn
// (reachPerson, when the wait ends). An agent's request may go to the board's owner too (the task keeps `createdBy`);
// an epic's task never goes to a person.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { restricted } from '../shared/access'
import { seesAgent } from './access-policy'
import { cameBack, carriedBack, MAX_PROGRESS_TEXT, MAX_WAITING_ON } from '../shared/board-work'
import type { NoticeInput } from '../shared/attention'
import type { CoreEvent } from '../shared/rpc'
import { parseGuide, type GuideFinished, type GuideSource, type PersonGuide } from '../shared/person-guide'
import { MAX_AGENT_TASKS, MAX_TASK_NOTES, MAX_TASK_RESULT, type Agent, type Person, type Routine, type Task } from '../shared/types'
import { seesConversation } from './ask-context'
import type { Db } from './db'
import { releaseDependents, tellAuthor, type DeliveryDeps } from './delivery'
import { assertFree, isBlocked } from './goals'
import { dmOwner } from './people'
import { isAdmin } from './policy-people'
import { cardArg, findCard, likeCard, openCards, priorityFrom, putOnCard } from './board-card-tools'
import { cleanTaskText, cleanTaskTitle, madeInToDo, topPosition } from './task-tools'

// What assigning needs from the app: the board's events and the notices.
export interface AssignDeps {
  db: Db
  emit: (e: CoreEvent) => void
  notice?: ((n: NoticeInput) => void) | undefined
}

const HOUR = 3_600_000
const MAX_OPEN_PER_PERSON = 3 // open requests one agent may have with the same person
const MAX_OPEN_PER_AGENT = 6 // …and with all people together
const MAX_REASON = 300
const MAX_ABOUT = 60

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const gone = (): UserError => new UserError(L('core.humanTasks.thatTaskNoLongerExists'))
const fence = (s: string): string => oneLine(s, MAX_REASON).replace(/[<>]{3,}/g, ' ')
// When a task reached its person (tasks made before the field existed fall back to when they were made).
export const assignedWhen = (t: Task): number => t.assignedAt ?? t.createdAt

// Whether an agent is out of what this person may see.
const hiddenFrom = (db: Db, person: Person, agentId: string): boolean => restricted(person) && !seesAgent(db, person, agentId)

const emitBoard = (deps: AssignDeps, task: Task, ...also: (string | undefined)[]): void => {
  deps.emit({ type: 'tasks', for: task.owner })
  // Who had it before no longer hears of that board: their own list is told directly.
  for (const id of new Set(also)) if (id && id !== task.owner) deps.emit({ type: 'tasks', for: id })
}

// ---------- who sees what ----------

// What the assignee sees of a task: what to do, why and where, and who asked. Never the agent's conversation, its
// delivery, reviewer or routine. The progress line stays only because on a person's task it is a pass-on note.
export function forAssignee(db: Db, t: Task, viewer: Person): Task {
  // Of its card only the name: never the description, the notes, the documents or the card's id.
  const card = t.cardId ? db.board.card(t.cardId) : undefined
  return {
    id: t.id,
    owner: t.owner,
    title: t.title,
    ...(t.notes ? { notes: t.notes } : {}),
    ...(t.dueAt ? { dueAt: t.dueAt } : {}),
    position: t.position,
    createdAt: t.createdAt,
    ...(t.state ? { state: t.state } : {}),
    ...(t.doneAt ? { doneAt: t.doneAt } : {}),
    ...(t.result ? { result: t.result } : {}),
    ...(t.personId ? { personId: t.personId } : {}),
    ...(t.assignedAt ? { assignedAt: t.assignedAt } : {}),
    ...(t.createdBy && !hiddenFrom(db, viewer, t.createdBy) ? { createdBy: t.createdBy } : askedBy(db, t, viewer)),
    ...(t.progress?.text ? { progress: { text: t.progress.text, at: t.progress.at } } : {}),
    ...(t.priority !== undefined ? { priority: t.priority } : {}),
    ...(card && card.owner === t.owner ? { cardTitle: card.title } : {}),
    ...(t.guide ? { guide: t.guide } : {}),
    ...(agentWaitsOn(db, t) ? { agentWaits: true } : {})
  }
}

// The agent that asked (who wrote the message the request came from): a person passing it on drops `createdBy`.
export function guideAgent(db: Db, t: Task): Agent | undefined {
  const author = t.guideFrom?.messageId ? db.message(t.guideFrom.messageId)?.author : undefined
  const id = (author?.kind === 'agent' ? author.id : undefined) ?? t.createdBy ?? db.waitingOn(t.id).find((x) => x.agentId)?.agentId
  return id ? db.agent(id) : undefined
}
// What a guided request's screen says of who asked and gets it back: that agent, still.
const askedBy = (db: Db, t: Task, viewer: Person | undefined): Pick<Task, 'createdBy'> => {
  const agent = t.guide && !t.createdBy ? guideAgent(db, t) : undefined
  return agent && viewer && !hiddenFrom(db, viewer, agent.id) ? { createdBy: agent.id } : {}
}

// Whether an agent's work on the board waits on this task.
export const agentWaitsOn = (db: Db, t: Task): boolean => t.state !== 'done' && db.waitingOn(t.id).some((x) => x.agentId)

// A task of the person's own board as their screen reads it: a request made to them too, without where it came from.
export function ownView(db: Db, t: Task, viewerId: string): Task {
  const { guideFrom: _f, ...rest } = t
  if (t.personId !== viewerId) return rest
  return { ...rest, ...askedBy(db, t, db.person(viewerId)), ...(agentWaitsOn(db, t) ? { agentWaits: true } : {}) }
}

// The notes of a request, written out for whoever reads only them (the phone apps): why, where and the steps.
function requestNotes(guide: PersonGuide, where: string, more = ''): string {
  const spot = [guide.label, guide.url, where].filter(Boolean).join(' · ')
  const steps = guide.steps.map((x, i) => `${i + 1}. ${x}`).join('\n')
  return cleanTaskText(`${L('core.humanTasks.why')}: ${guide.why}\n${L('core.humanTasks.where')}: ${spot}\n${steps}${more ? `\n\n${more}` : ''}`, MAX_TASK_NOTES)
}

// How the assignee reads who asked: the agent (if they may see it) or the person who handed it over. `byAgentId` null:
// a person handed it over (or the owner reassigned it), so it is never the agent that first made the task.
function askerName(db: Db, t: Task, viewer: Person, byName: string, byAgentId?: string | null): { name: string; agent: boolean } {
  const agentId = byAgentId === null ? undefined : (byAgentId ?? t.createdBy)
  const a = agentId ? db.agent(agentId) : undefined
  return a && !hiddenFrom(db, viewer, a.id) ? { name: a.name, agent: true } : { name: byName, agent: false }
}

// The title and body of the notice (and of the item in "Precisa de você") for a task that is theirs.
export function assignmentWords(db: Db, t: Task, viewer: Person): { title: string; body: string } {
  const owner = db.person(t.owner)?.name ?? L('core.humanTasks.someone')
  const who = askerName(db, t, viewer, owner)
  return { title: assignmentTitle(t, who), body: oneLine(t.title, 140) }
}
// A step of one's own card that no agent asked for says it is their turn, not that they gave themself a task.
const assignmentTitle = (t: Task, who: { name: string; agent: boolean }): string =>
  who.agent ? L('core.humanTasks.nameAskedYou', { name: who.name }) : t.personId === t.owner ? L('core.humanTasks.yourTurn') : L('core.humanTasks.nameGaveYouATask', { name: who.name })

// The notice that a task is theirs. No conversation and no agent on it: this is for them alone and passes the notice rules
// for what is theirs.
function tellAssigned(deps: AssignDeps, saved: Task, person: Person, by: { name: string; agentId?: string | null | undefined }, now: number): void {
  const asker = askerName(deps.db, saved, person, by.name, by.agentId)
  deps.notice?.({
    type: 'task_for_me',
    origin: asker.agent ? 'agent' : person.id === saved.owner ? 'board' : 'person',
    title: assignmentTitle(saved, asker),
    body: oneLine(saved.title, 140),
    to: [person.id],
    key: `task_for_me:${saved.id}:${now}`,
    meta: { taskId: saved.id }
  })
}

// The wait of a person's task is over: it reaches them now.
export function reachPerson(deps: AssignDeps, task: Task, now = Date.now()): void {
  const { db } = deps
  const { blockedBy: _b, autoStart: _a, ...rest } = task
  const saved: Task = { ...rest, assignedAt: task.assignedAt ?? now }
  db.saveTask(saved)
  emitBoard(deps, saved, saved.personId)
  const person = db.people().find((p) => p.id === saved.personId)
  if (person && !task.assignedAt) tellAssigned(deps, saved, person, { name: ownerNameOf(db, saved) }, now)
}

// ---------- finding a person ----------

// A person of the team by what the agent or person typed: full name, first name or @handle; case and accents are ignored.
export function findTeamPerson(db: Db, said: unknown): { person?: Person; error?: string } {
  const people = db.people()
  const want = typeof said === 'string' ? plain(said.replace(/^@/, '')) : ''
  const list = people.map((p) => p.name).join(', ') || L('core.humanTasks.noOne')
  if (!want) return { error: L('core.humanTasks.sayWhoPeopleOnTheTeamList', { list }) }
  const exact = people.filter((p) => plain(p.name) === want)
  const found = exact.length ? exact : people.filter((p) => plain(p.name).split(' ')[0] === want)
  if (found.length === 1) return { person: found[0]! }
  return { error: found.length ? L('core.humanTasks.moreThanOnePersonIsCalled', { said, list }) : L('core.humanTasks.iCouldntFindSaidAmongThe', { said, list }) }
}

// ---------- giving a task to a person ----------

// What a person's task does not have: another one's work. Used when a task becomes theirs.
function withoutAgentWork(t: Task): Task {
  const { agentId: _a, conversationId: _c, routineId: _r, blockedBy: _b, reviewerAgentId: _v, personOk: _p, workMessageId: _w, startedAt: _s, startedBy: _sb, askedAt: _k, delivery: _d, reviewStage: _rs, reviewRound: _rr, reviewNote: _rn, suggestedBy: _sg, fromRoutine: _fr, ...rest } = t
  return rest
}

// The task becomes `personId`'s (the board's owner: it goes back to being a task with no one yet) and they are told.
// `by`: who hands it over. `agentId` is the agent that asked (an agent's request, the owner included); null: a person
// did it (their name is shown, and the task loses the agent that first made it); undefined: not by an agent, so the
// owner is no one's person and the task goes back to having no one.
// `note`: why it changed hands ("passada por…"), which the assignee reads.
export function assignTo(deps: AssignDeps, task: Task, personId: string, by: { name: string; agentId?: string | null }, note?: string, now = Date.now()): Task {
  const { db } = deps
  const before = task.personId
  if (task.epicId) throw new UserError(L('core.humanTasks.epicsTaskDoesNotGoToAPerson'))
  if (personId === task.owner && by.agentId === undefined) {
    const { personId: _p, assignedAt: _a, ...rest } = task
    db.saveTask(rest)
    emitBoard(deps, task, before)
    return rest
  }
  const person = db.people().find((p) => p.id === personId)
  if (!person) throw new UserError(L('core.humanTasks.thatPersonIsNoLongerHere'))
  const { progress: _g, state: _st, ...clean } = withoutAgentWork(task) // whoever gets it starts it themself
  const waits = isBlocked(db, task) // a step still waiting keeps waiting: it reaches them later, and nothing is said now
  // A person hands it on: the agent that first made it is no longer who asked, so the assignee is not told it was.
  const { createdBy: _c, ...unasked } = clean
  const base: Task = by.agentId === null ? unasked : clean
  const saved: Task = { ...base, personId, ...(waits ? { blockedBy: task.blockedBy } : { assignedAt: now }), ...(note ? { progress: { text: note, at: now } } : {}) }
  db.saveTask(saved)
  emitBoard(deps, saved, before, personId)
  if (!waits) tellAssigned(deps, saved, person, by, now)
  return saved
}

// The open requests an agent has made to people, on this board.
// A task that came back to the owner no longer counts against the agent's cap.
const openRequests = (db: Db, ownerId: string, agentId: string): Task[] => db.tasks(ownerId).filter((t) => !!t.personId && t.createdBy === agentId && t.state !== 'done' && !cameBack(t))

// Why this person could never open the place asked for, or undefined: said to the agent now, not to them later.
function outOfReach(db: Db, agent: Agent, person: Person, guide: PersonGuide, from: GuideSource | undefined): string | undefined {
  if (guide.place === 'agent_browser') {
    if (!agent.browser) return L('core.personGuide.youHaveNoBrowser')
    if (!db.teamMode()) return undefined
    // The same as taking it over from the panel: one person's own profile is theirs alone, the team's is the admins'.
    if (from?.profile ? from.profile !== person.id : !isAdmin(person)) return L('core.personGuide.cannotUseBrowser', { name: person.name })
  }
  if (guide.place === 'conversation' && from && !seesConversation(db, person, from.conversationId)) return L('core.personGuide.cannotSeeConversation', { name: person.name })
  return undefined
}

// The browser they use has to be the one the work goes on with: the profile of the conversation it wakes in.
function wakesIn(db: Db, agentTask: Task, guide: PersonGuide, from: GuideSource | undefined): GuideSource | undefined {
  const id = guide.place === 'agent_browser' && agentTask.workMessageId ? db.messageConversation(agentTask.workMessageId) : undefined
  const conv = id && id !== from?.conversationId ? db.conversation(id) : undefined
  if (!from || !conv) return from
  const profile = db.teamMode() ? dmOwner(conv, db.ownerId()) : undefined
  return { conversationId: conv.id, ...(from.messageId ? { messageId: from.messageId } : {}), ...(profile ? { profile } : {}) }
}

// `andamento_tarefa` with depende_de: pessoa. The agent hands the human part to a team person and waits, with no clock:
// the task it holds is blocked by the new one and wakes (releaseDependents) when the person marks it done. Asked again of
// the same person while it waits, their open request is rewritten. `from`: where the request comes from.
export function handToPerson(deps: AssignDeps, agent: Agent, ownerId: string, agentTask: Task, args: Record<string, unknown>, now = Date.now(), from?: GuideSource): { reply: string; error?: boolean; task?: Task } {
  const { db } = deps
  const fail = (reply: string): { reply: string; error: true } => ({ reply, error: true })
  const found = findTeamPerson(db, args['pessoa'])
  if (!found.person) return fail(found.error!)
  const person = found.person
  const owner = db.person(ownerId)
  const what = cleanTaskTitle(args['o_que'])
  if (!what) return fail(L('core.personGuide.needTitle'))
  const parsed = parseGuide(args)
  if (parsed.error !== undefined) return fail(parsed.error)
  const { guide } = parsed
  const source = wakesIn(db, agentTask, guide, from)
  const blocked = outOfReach(db, agent, person, guide, source)
  if (blocked) return fail(blocked)
  const notes = requestNotes(guide, cleanTaskText(args['onde'], 400).replace(/\s+/g, ' '))
  const asked = { title: what, notes, guide, ...(source ? { guideFrom: source } : {}) }
  const open = openRequests(db, ownerId, agent.id)
  const waiting = agentTask.blockedBy ? db.task(agentTask.blockedBy) : undefined
  const holds = waiting?.personId && waiting.state !== 'done' ? waiting : undefined
  // Passed on by a person, it no longer says who made it; where it came from does.
  if (holds && ((holds.createdBy !== agent.id && (holds.createdBy || !holds.guideFrom)) || holds.personId !== person.id)) return fail(L('core.humanTasks.thisTaskAlreadyWaitsOnAPerson', { name: db.person(holds.personId!)?.name, hasName: db.person(holds.personId!)?.name != null, title: holds.title }))
  let task: Task
  if (holds) {
    // Their request as it is (when it reached them, whether they started it), saying it anew: no second notice.
    task = { ...holds, ...asked }
    db.saveTask(task)
    reopenTaskNotices(db, task) // new words: back on their list if they had said "OK"
    emitBoard(deps, task, person.id)
    deps.emit({ type: 'inbox' })
  } else {
    if (open.filter((t) => t.personId === person.id).length >= MAX_OPEN_PER_PERSON) return fail(L('core.humanTasks.youAlreadyHaveMaxopenperperson', { maxOpenPerPerson: MAX_OPEN_PER_PERSON, name: person.name }))
    if (open.length >= MAX_OPEN_PER_AGENT) return fail(L('core.humanTasks.youAlreadyHaveOpencountOpen', { openCount: open.length }))
    task = { id: randomUUID(), owner: ownerId, position: topPosition(db.tasks(ownerId)), createdAt: now, createdBy: agent.id, ...asked }
    assignTo(deps, task, person.id, { name: owner?.name ?? L('core.humanTasks.person'), agentId: agent.id }, undefined, now)
  }
  const text = cleanTaskText(args['onde_parou'], MAX_PROGRESS_TEXT).replace(/\s+/g, ' ') || what
  // Waiting on another task: no clock, so the progress carries no `until`.
  db.saveTask({ ...agentTask, blockedBy: task.id, askedAt: undefined, progress: { ...carriedBack(agentTask.progress), text, waitingOn: `${person.name}: ${what}`.slice(0, MAX_WAITING_ON), kind: 'task', about: person.name.slice(0, MAX_ABOUT), at: now } })
  deps.emit({ type: 'tasks', for: ownerId })
  return {
    task: agentTask,
    reply: holds ? L('core.humanTasks.requestUpdated', { name: person.name, what }) : L('core.humanTasks.iAskedNameWhatNameOnlyReads', { name: person.name, what, title: agentTask.title })
  }
}

// `criar_tarefa` with `para` naming a person: the task goes on the board's owner's list and straight to them.
// Undefined when `para` is not a person (an agent or nothing: the usual path goes on).
export function createForPerson(deps: AssignDeps, agent: Agent, owner: Person, args: Record<string, unknown>, pickable: Agent[], routine?: Routine, now = Date.now(), from?: GuideSource): { reply: string; error?: boolean; task?: Task } | undefined {
  const { db } = deps
  const para = typeof args['para'] === 'string' ? args['para'].trim().replace(/^@/, '').toLowerCase() : ''
  if (!para || pickable.some((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para)) return undefined
  const found = findTeamPerson(db, para)
  if (!found.person) return undefined // not a person either: the usual path says who can be picked
  const person = found.person
  const title = cleanTaskTitle(args['titulo'])
  if (!title) return { reply: L('core.humanTasks.taskTitleTituloIsMissing'), error: true }
  if (typeof args['tarefa_antes'] === 'string' && args['tarefa_antes'].trim()) return { reply: L('core.index.personsTaskDoesNotWaitOn'), error: true }
  const mine = db.tasks(owner.id)
  const twin = mine.find((t) => t.state !== 'done' && plain(t.title) === plain(title))
  const theirs = twin?.personId === person.id && twin.createdBy === agent.id ? twin : undefined // asked again: said anew below
  if (twin && !theirs) return { reply: L('core.humanTasks.thatTaskIsAlreadyThereTitle', { title }) }
  const made = madeInToDo(mine, agent.id, now)
  if (!theirs && made >= MAX_AGENT_TASKS) return { reply: L('core.humanTasks.youAlreadyHaveMadeTasksYou', { made, name: owner.name }), error: true }
  // The same caps as handToPerson: open requests to this person, and to all people, per agent.
  const open = openRequests(db, owner.id, agent.id)
  if (!theirs && open.filter((t) => t.personId === person.id).length >= MAX_OPEN_PER_PERSON) return { reply: L('core.humanTasks.youAlreadyHaveMaxopenperperson', { maxOpenPerPerson: MAX_OPEN_PER_PERSON, name: person.name }), error: true }
  if (!theirs && open.length >= MAX_OPEN_PER_AGENT) return { reply: L('core.humanTasks.youAlreadyHaveOpencountOpen', { openCount: open.length }), error: true }
  const parsed = parseGuide(args)
  if (parsed.error !== undefined) return { reply: parsed.error, error: true }
  const { guide } = parsed
  const blocked = outOfReach(db, agent, person, guide, from)
  if (blocked) return { reply: blocked, error: true }
  const notes = requestNotes(guide, cleanTaskText(args['onde'], 400).replace(/\s+/g, ' '), cleanTaskText(args['detalhes'], MAX_TASK_NOTES))
  if (theirs) {
    const again: Task = { ...theirs, notes, guide, ...(from ? { guideFrom: from } : {}) }
    db.saveTask(again)
    reopenTaskNotices(db, again) // new words: back on their list if they had said "OK"
    emitBoard(deps, again, person.id)
    deps.emit({ type: 'inbox' })
    return { task: again, reply: L('core.humanTasks.requestUpdated', { name: person.name, what: title }) }
  }
  const task: Task = { id: randomUUID(), owner: owner.id, title, position: topPosition(mine), createdAt: now, createdBy: agent.id, notes, guide, ...(from ? { guideFrom: from } : {}), ...(routine ? { fromRoutine: routine.name } : {}) }
  if (Array.isArray(args['subtarefas']) && args['subtarefas'].length) return { reply: L('core.batch.subtasksAreForAgents'), error: true }
  // On the card asked for, or on the open one about the same: a request is never refused for that.
  const wanted = cardArg(args)
  const card = wanted ? findCard(openCards(db, owner.id), wanted) : args['cartao_novo'] === true ? undefined : likeCard(db, owner.id, title)
  if (wanted && !card) return { reply: L('core.batch.noOpenCardWithThatCode', { code: wanted }), error: true }
  const saved = assignTo(deps, task, person.id, { name: owner.name, agentId: agent.id }, undefined, now)
  const priority = priorityFrom(args['prioridade'])
  if (priority !== undefined) db.setTaskPriority(saved.id, priority)
  if (card) {
    putOnCard(db, [saved.id], card.id, owner.id)
    deps.emit({ type: 'tasks', for: owner.id })
  }
  return { task: saved, reply: L('core.humanTasks.iCreatedTheTaskTitleAndIt', { title, name: person.name }) + (card ? ` ${L('core.batch.itIsOnTheCard', { title: card.title })}` : '') }
}

// ---------- what the person does with it ----------

// The task this person holds right now, or the error they read. A step not yet theirs is only its board owner's to see,
// and only to pass on (`passing`) before its turn.
export function mineOpen(db: Db, taskId: string, personId: string, passing = false): Task {
  const t = db.task(taskId)
  if (!t || t.personId !== personId || t.state === 'done') throw gone()
  notBeforeItsTurn(db, t, personId, passing)
  return t
}
function notBeforeItsTurn(db: Db, t: Task, personId: string, passing = false): void {
  if (!isBlocked(db, t)) return
  if (personId !== t.owner) throw gone()
  if (!passing) assertFree(db, t)
}

// The notices a task leaves behind close with it: its assignee's (the request and the 24 h reminder), the owner's 72 h
// one, and the owner's "could not" and "left" rows about it. `assignee`: who held it (none: no one did).
export function closeTaskNotices(db: Db, t: Task, now: number, assignee: string | undefined = t.personId): void {
  const key = `task_for_me:${t.id}:${assignedWhen(t)}`
  try {
    if (assignee) for (const k of [key, `${key}:24h`]) db.noticeActed(assignee, k, now)
    db.noticeActed(t.owner, `${key}:72h`, now)
    for (const prefix of [`cant:${t.id}:`, `left:${t.id}:`]) for (const n of db.openKeyedWith(t.owner, prefix)) if (n.key) db.noticeActed(t.owner, n.key, now)
  } catch (e) {
    console.error('[human-tasks]', e instanceof Error ? e.message : 'failed')
  }
}

// Open again: what closeTaskNotices closed waits on its person again (a row that already left the log is told anew).
export function reopenTaskNotices(db: Db, t: Task): void {
  if (t.personId) db.noticeUnacted(t.personId, `task_for_me:${t.id}:${assignedWhen(t)}`)
}

// A person leaves the company: what was given to them (`held`, read before they go) is no longer theirs, so their notices
// close (the owners hear of it from notifyReleased).
export function closeLeaverNotices(db: Db, personId: string, held: Task[], now = Date.now()): void {
  for (const t of held) closeTaskNotices(db, t, now, personId)
}

// "Feito": the task closes with no reviewer, their note is its result, and what waited on it is free.
export function myTaskDone(deps: DeliveryDeps, taskId: string, personId: string, note?: string, now = Date.now()): GuideFinished['told'] {
  const { db } = deps
  const t = mineOpen(db, taskId, personId)
  const result = cleanTaskText(note, MAX_TASK_RESULT)
  const saved: Task = { ...t, state: 'done', doneAt: now, acceptedAt: now, acceptedBy: personId, ...(result ? { result } : {}) }
  db.saveTask(saved)
  closeTaskNotices(db, t, now, personId)
  const told = releaseDependents(deps, saved, now)
  emitBoard(deps, saved, personId)
  return told
}

// A fazer and Fazendo, moved by the person who holds it; from Feito it opens again (what waited on it was already told).
export function myTaskMove(deps: DeliveryDeps, taskId: string, personId: string, state: unknown): void {
  const { db } = deps
  const t = db.task(taskId)
  if (!t || t.personId !== personId || (state !== 'todo' && state !== 'doing')) throw gone()
  notBeforeItsTurn(db, t, personId)
  const { state: _s, doneAt: _d, acceptedAt: _a, acceptedBy: _b, result, ...rest } = t
  // `assignedAt` stays: a new one is a new notice key, and whoever reopened it would be told of their own click.
  db.saveTask({ ...rest, ...(result && t.state !== 'done' ? { result } : {}), ...(state === 'doing' ? { state } : {}) })
  db.setTaskClosedAs(taskId, null) // open again: no longer closed as a repeat
  if (t.state === 'done') reopenTaskNotices(db, t)
  emitBoard(deps, t, personId)
}

// "Pegar de volta": the board's owner takes a task another person holds (and has not finished). It is theirs again, in A fazer,
// with no notice (they asked for it) and none of the old holder's pass-on or came-back note.
export function takeTask(deps: DeliveryDeps, taskId: string, ownerId: string, now = Date.now()): void {
  const { db } = deps
  const t = db.task(taskId)
  if (!t || t.owner !== ownerId || !t.personId || t.personId === ownerId || t.state === 'done') throw gone()
  const { progress: _g, state: _st, ...clean } = withoutAgentWork(t)
  db.saveTask({ ...clean, personId: ownerId, ...(isBlocked(db, t) ? { blockedBy: t.blockedBy } : { assignedAt: now }) })
  closeTaskNotices(db, t, now)
  showWaitOnOwner(db, t, now) // silent: the owner took it themself, so no agent is told
  emitBoard(deps, t, t.personId)
}

// The agents waiting on this task (blocked by it, started) now read that the wait is with its owner. Returns them saved.
function showWaitOnOwner(db: Db, t: Task, now: number): Task[] {
  const owner = ownerNameOf(db, t)
  const waitingOn = L('core.humanTasks.ownerDecideWhoDoesTitle', { owner, title: t.title }).slice(0, MAX_WAITING_ON)
  return db.tasks(t.owner).filter((dep) => dep.blockedBy === t.id && dep.state === 'doing' && !!dep.workMessageId).map((dep) => {
    const next: Task = { ...dep, progress: { ...dep.progress, text: dep.progress?.text ?? '', waitingOn, about: owner.slice(0, MAX_ABOUT), at: now } }
    db.saveTask(next)
    return next
  })
}

// "Não consigo agora": it goes back to the board's owner (in A fazer, with the reason on its card) and the owner is told once.
// The owner giving up their own task leaves it with no one. An agent waiting on it is told why and keeps waiting: the owner decides who does it next.
export function myTaskCant(deps: DeliveryDeps, taskId: string, personId: string, reason: unknown, now = Date.now()): void {
  const { db } = deps
  const t = mineOpen(db, taskId, personId)
  const why = cleanTaskText(reason, MAX_REASON).replace(/\s+/g, ' ')
  if (!why) throw new UserError(L('core.humanTasks.sayWhySoWhoeverAskedKnows'))
  const name = db.person(personId)?.name ?? L('core.humanTasks.person')
  const toOwner = t.owner !== personId
  const { personId: _p, assignedAt: _a, state: _s, ...rest } = t
  // `about` marks it as came-back (cameBack) and keeps who gave up, for the owner's row.
  db.saveTask({ ...rest, ...(toOwner ? { personId: t.owner, assignedAt: now } : {}), progress: { text: L('core.humanTasks.nameCouldNotWhy', { name, why }), at: now, ...(toOwner ? { about: name.slice(0, MAX_ABOUT) } : {}) } })
  closeTaskNotices(db, t, now, personId)
  // One row and one push: the task is the owner's now, so this is the row attention-items lists for it (same key as its new assignedAt).
  if (toOwner) deps.notice?.({ type: 'task_for_me', origin: 'person', title: L('core.humanTasks.nameCouldNotOneline', { name, oneLine: oneLine(t.title, 80) }), body: why, to: [t.owner], key: `task_for_me:${t.id}:${now}`, meta: { taskId: t.id } })
  const owner = ownerNameOf(db, t)
  // The agents' cards now show the wait is with the owner, not with the person who could not.
  for (const next of showWaitOnOwner(db, t, now)) {
    const body = L('core.humanTasks.nameCouldNotDoTitleNowAnd', { name, title: t.title, fence: fence(why), owner })
    try {
      tellAuthor(deps, next, body, 'board', { kind: 'other', body: why })
    } catch (e) {
      console.error('[human-tasks]', next.id, e)
    }
  }
  emitBoard(deps, t, personId)
}
const ownerNameOf = (db: Db, t: Task): string => db.person(t.owner)?.name ?? L('core.humanTasks.person2')

// "Passar para outra pessoa": the new person is told, and reads that it came from them.
export function myTaskPass(deps: DeliveryDeps, taskId: string, personId: string, toPersonId: string, now = Date.now()): void {
  const { db } = deps
  const t = mineOpen(db, taskId, personId, true)
  if (toPersonId === personId) throw new UserError(L('core.humanTasks.pickAnotherPerson'))
  if (toPersonId === t.owner) throw new UserError(L('core.humanTasks.toGiveItBackToWhoeverAsked'))
  const name = db.person(personId)?.name ?? L('core.humanTasks.someone')
  closeTaskNotices(db, t, now, personId)
  assignTo(deps, t, toPersonId, { name, agentId: null }, L('core.humanTasks.passedOnByName', { name }), now)
}

// What the owner reads when the person who held tasks for them left: back on their board, told once.
export function notifyReleased(deps: AssignDeps, released: Task[], now = Date.now()): void {
  for (const t of released) {
    deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.humanTasks.taskWithNoOneOnItOneline', { oneLine: oneLine(t.title, 80) }), body: t.progress?.text ?? '', to: [t.owner], key: `left:${t.id}:${now}`, meta: { taskId: t.id } })
    deps.emit({ type: 'tasks', for: t.owner })
  }
}

// ---------- the reminders ----------

const told = new Set<string>() // only a cache: the log's unique key is what keeps a notice from going out twice
// Every minute: one reminder to the person after 24 h without a move, and after 72 h the board's owner is told.
export function sweepHumanTasks(deps: AssignDeps, now = Date.now()): void {
  const { db } = deps
  // A wait that ended some other way (the task before it gone): it reaches its person here. Pausing doesn't hold this.
  for (const t of db.doneWaiting()) reachPerson(deps, t, now)
  for (const t of db.openPersonTasks()) {
    if (!t.personId || t.blockedBy) continue // waiting: not theirs yet
    const at = assignedWhen(t)
    const key = `task_for_me:${t.id}:${at}`
    if (t.personId === t.owner && !db.noticeByKey(t.owner, key)) continue // the owner took it or made it for themself: no one asked, so no reminder
    const person = db.people().find((p) => p.id === t.personId)
    if (!person) continue
    // Dismissed with "OK" while still open: they know, so no reminder.
    if (now - at >= 24 * HOUR && !told.has(`${key}:24h`) && !db.noticeByKey(person.id, key)?.actedAt) {
      told.add(`${key}:24h`)
      deps.notice?.({ type: 'task_for_me', origin: 'board', title: L('core.humanTasks.stillWaitingForYouOneline', { oneLine: oneLine(t.title, 80) }), body: L('core.humanTasks.itWasAskedADayAgoMarkItDone'), to: [person.id], key: `${key}:24h`, meta: { taskId: t.id } })
    }
    if (person.id !== t.owner && now - at >= 72 * HOUR && !told.has(`${key}:72h`)) {
      told.add(`${key}:72h`)
      deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.humanTasks.nameHasNotDoneOneline', { name: person.name, oneLine: oneLine(t.title, 80) }), body: L('core.humanTasks.itWasAskedThreeDaysAgoWorth'), to: [t.owner], key: `${key}:72h`, meta: { taskId: t.id } })
    }
  }
}
