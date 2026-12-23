// A task's delivery (an epic's, or work an agent started by itself): the agent hands the work in, another agent and/or the person look at it, and only what
// was accepted counts (src/shared/goals.ts). The review request goes to the reviewer's DM with the person, as an
// automatic message through `runner.send`: a delegation (`pedir`, src/core/delegations.ts) is opened from inside the
// asker's own reply and hands the asker a new turn when it ends, which is not what a review is.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { MAX_EPIC_NOTE, MAX_REVIEW_ROUNDS, type Delivery } from '../shared/goals'
import { askPending, carriedBack, MAX_PROGRESS_TEXT, onClock, prLabel } from '../shared/board-work'
import { headOf } from '../shared/org'
import { agentsFor } from './access-policy'
import type { NoticeInput } from '../shared/attention'
import { isTeam, MAX_TASK_RESULT, type Agent, type Artifact, type BoardNote, type Task } from '../shared/types'
import { artifactKind } from './computer'
import type { Db } from './db'
import { addNote, dmWith, epicBriefing, settle, type GoalDeps } from './goals'
import { raiseHandHint } from './raise-hand'
import { holderBusy, liveWork, returnToDo, type Live } from './board-return'
import { countWake, tellStuck } from './board-wait'
import { cleanTaskText, taskBody } from './task-tools'
import { boardNote, noteReviewOutcome, type NoteInput } from './board-message'

export interface DeliveryDeps extends GoalDeps {
  // Posts a message as a person, in a conversation (and thread); `id`: the message's own.
  // `opts.fresh`: the app's own message, never taken as the answer to a question left open in that place.
  // `opts.origin`: 'board' when the board's machinery sends it (not the person): the run it starts never calls the person.
  // `opts.board`: what a person reads of it (src/core/board-message.ts): the screens draw a card or a line from it, not the whole text.
  send: (conversationId: string, text: string, threadId: string | undefined, by: string, opts?: { id?: string; fresh?: boolean; origin?: 'board'; board?: BoardNote }) => void
  dataDir?: string | undefined
  // Tells the person something (src/core/attention.ts): a wait that got stuck with no head to take it.
  notice?: ((n: NoticeInput) => void) | undefined
}

export const MAX_DELIVERY_TEXT = 8_000
const MAX_DELIVERY_FILE = 2_000_000
const MAX_FILE_NAME = 120

const taskGone = (): UserError => new UserError(L('core.delivery.thatTaskNoLongerExists'))
const firstLine = (s: string): string => s.split('\n').find((l) => l.trim())?.trim() ?? ''
// The task owner's name, for the line that tells an agent whom to call (raiseHandHint).
export const ownerName = (db: Db, task: Task): string => db.person(task.owner)?.name ?? L('core.delivery.person')
export const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

// ---------- which task a run is about ----------

// The task a run works on (an epic's, or one an agent started by itself), for the person it answers: the one whose work
// message opened the thread this reply is in, or that this reply answers (outside a thread, the first reply is only linked by what it answers). Another person's
// task in a shared thread stays theirs: their briefing and tools don't reach whoever else replies there.
export function workingTask(db: Db, personId: string, keys: { threadId?: string; replyTo?: string }): Task | undefined {
  for (const k of [keys.threadId, keys.replyTo]) {
    const t = k ? db.taskByWorkMessage(k) : undefined
    if (t && t.owner === personId) return t
  }
  return undefined
}

// The task whose delivery this reviewer was asked to look at, in the run that answers that request.
export function reviewedTask(db: Db, owner: string, agentId: string, keys: { threadId?: string; replyTo?: string }): Task | undefined {
  const at = [keys.threadId, keys.replyTo].filter((k): k is string => !!k)
  if (!at.length) return undefined
  return db.tasks(owner).find((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === agentId && !!t.delivery?.requestId && at.includes(t.delivery.requestId))
}

// Who takes, before a person does, what stops on this task: the head of its agent's area, when the task's owner sees it.
// None for a head's own task, or for an agent that answers to no one.
export function areaHead(db: Db, task: Task): Agent | undefined {
  const author = task.agentId ? db.agent(task.agentId) : undefined
  const head = author ? headOf(db.agents(), author) : undefined
  const owner = db.person(task.owner)
  return head && !head.archived && isTeam(head) && owner && agentsFor(db, owner, [head]).length ? head : undefined
}

// ---------- talking to the author ----------

// Tells the agent that holds the task (task.agentId) what the person wants of it, and returns the task as saved.
// It goes where the work is, in its thread, unless the task passed to another agent since: then it goes to that agent's
// DM, with the last word of the one who worked before, since only the holder can hand it in.
// Work an agent started by itself hangs on its own reply, whose card belongs to what that reply answered (a routine,
// a question): the answer to this message would open a card of its own. So the work hangs on this message from now
// on, and its answer is the task's card: one task, one card. `asking`: the person asked for the delivery (askedAt).
// `who`: 'board' when the board's machinery tells it (a nudge, a clock, a review), 'person' when they pressed something just now.
// `note`: what it is, for the card or line people read (board-message.ts); a task that moved to another agent's DM is always 'passed'.
export function tellAuthor(deps: DeliveryDeps, task: Task, body: string, who: 'board' | 'person', note: NoteInput, opts: { asking?: boolean; sent?: { id?: string } } = {}): Task {
  const { db, emit } = deps
  const { asking = false, sent } = opts
  const root = task.workMessageId
  const conversationId = root ? db.messageConversation(root) : undefined
  const holder = task.agentId ? db.agent(task.agentId) : undefined
  if (!root || !conversationId || !holder) return task
  const conv = db.conversation(conversationId, task.owner)
  const moved = !!conv && (conv.kind === 'dm' ? conv.name !== holder.id : !conv.members.includes(holder.id))
  const id = randomUUID()
  if (sent) sent.id = id // for the dispatcher, which waits for the answer to this very message
  // Hangs on the agent's own reply (it started the work itself): moves once, to the first ask; later asks go in its thread.
  // In the thread of a request to this agent that was cancelled, a reply ends at once as part of it (runs.ts): the work goes on from this message.
  const request = db.delegationAt(db.message(root)?.threadId ?? root)
  const dead = request?.state === 'cancelled' && request.to === holder.id
  const reroot = moved || dead || db.message(root)?.author.kind === 'agent'
  const saved: Task = { ...task, ...(reroot ? { workMessageId: id } : {}), ...(asking ? { askedAt: Date.now() } : {}) }
  const changed = saved.workMessageId !== task.workMessageId || asking
  const keep = (t: Task): void => {
    db.saveTask(t)
    emit({ type: 'tasks', for: task.owner })
  }
  // Saved before it is sent: the answer's run finds its task by this message. Undone if it can't be sent.
  if (changed) keep(saved)
  const sendOpts = { id, ...(who === 'board' ? { origin: 'board' as const } : {}) }
  try {
    if (moved) {
      const before = conv.kind === 'dm' ? conv.name : undefined
      const passed = boardNote(task, { by: who, kind: 'passed', ...(before ? { from: before } : {}), ...(task.notes?.trim() ? { body: task.notes } : {}) })
      deps.send(dmWith(deps, holder.id, task.owner), `${handover(db, task, root, conversationId, before)}${body}`, undefined, task.owner, { ...sendOpts, board: passed })
    } else deps.send(conversationId, `${conv?.kind === 'channel' ? `@${holder.handle} ` : ''}${body}`, dead ? undefined : root, task.owner, { ...sendOpts, board: boardNote(task, { by: who, ...note }) })
  } catch (e) {
    if (changed) keep(task)
    throw e
  }
  return saved
}

// The dispatcher's nudge (src/core/dispatch.ts): tells the agent that holds the task to go on with it. Returns the task as
// saved and the id of the message sent, which the agent's answer will point to (undefined when there was nowhere to send it).
export function nudgeWork(deps: DeliveryDeps, task: Task, body: string, note: NoteInput = { kind: 'nudge' }): { task: Task; messageId?: string } {
  const sent: { id?: string } = {}
  const saved = tellAuthor(deps, task, body, 'board', note, { sent })
  return { task: saved, ...(sent.id ? { messageId: sent.id } : {}) }
}

// The last thing an agent said on a task, in its work thread (cut short, with the fence marks of the data block
// stripped so it can't close it): `who` narrows it to one agent, none takes anyone's.
export function lastSaid(db: Db, conversationId: string, root: string, who?: string): string | undefined {
  const last = [...db.recentMessages(conversationId, 200)].reverse().find((m) => m.author.kind === 'agent' && (!who || m.author.id === who) && (m.id === root || m.threadId === root || m.run?.replyTo === root) && m.text.trim())
  return last ? oneLine(last.text, 1_500).replace(/[<>]{3,}/g, ' ') : undefined
}

// The opening of a message to the agent a task passed to: who worked on it before, and what they last said there.
function handover(db: Db, task: Task, root: string, conversationId: string, before: string | undefined): string {
  const prev = before ? db.agent(before) : undefined
  const last = lastSaid(db, conversationId, root, prev?.id)
  const who = prev?.name ?? L('core.delivery.anotherAgent')
  const said = last ? `\n\n${L('core.delivery.whatWhoLastSaidOnItDataNot', { who })}\n<<<ANTES\n${last}\nANTES>>>` : ''
  return L('core.delivery.taskTitlePassedToYouWhoWorked', { title: task.title, who, said })
}

// ---------- the clock ----------

// Wakes the agent that holds a task on the clock (src/shared/board-work.ts onClock), in the task's own thread: its
// time came (`time`), the person wants it checked now (`now`), or the person says it may close without waiting out
// the rest (`close`). The clock comes off first, so the card is the agent's work again, and goes back on if the
// message can't be sent.
// 'train': the release train left (src/core/board-train.ts): the task was prepared, the agent checks it in production.
// `train` carries what went up and who said so; the task leaves "Preparado" (its wait ends) as it does on the clock.
// 'pr': a pull request the task waits for moved (src/core/pr-watch.ts): `train.pr` has the news and writes the message.
export type ClockWake = 'time' | 'now' | 'close' | 'train' | 'pr'
// `sweep`: what this same sweep read once (what is running) and the agents it already sent a message to.
export function wakeClock(deps: DeliveryDeps, task: Task, why: ClockWake, now = Date.now(), train?: { what?: string; by: 'board' | 'person'; pr?: { news: string; body: (noted: string) => string } }, sweep?: { live: Live; woken: Set<string> }): Task {
  const p = task.progress
  // The message goes out through the runner, which sends in the background: a failure there is logged by it and the
  // wake is lost, so the task shows as work in Fazendo again (and goes "quiet" after a day, like any other).
  // The wait's kind, about and rounds stay (src/core/board-wait.ts): only the clock's own time counts a round, and a wait
  // that reached its limit wakes no one: the head of the agent's area takes it, or the person is told.
  const counted = countWake(task, now, why === 'time')
  if (counted.stuck) return takeStuck(deps, counted.task, now)
  // A train that left or a PR that moved ends the wait whole: kind, about and rounds go too, so the agent's next word starts a fresh one.
  const off: Task = why === 'train' || why === 'pr' ? { ...counted.task, progress: { ...carriedBack(p), text: counted.task.progress?.text ?? '', at: now } } : counted.task
  const keep = (t: Task): void => {
    deps.db.saveTask(t)
    deps.emit({ type: 'tasks', for: task.owner })
  }
  keep(off)
  // Its agent is on another task: one more message would only queue up. The card waits in "A fazer" for its turn.
  const news = why === 'pr' ? train?.pr?.news : undefined
  if (sweep && (why === 'time' || why === 'pr') && holderBusy(deps.db, off, sweep.live, sweep.woken)) {
    // What it was waiting on goes in the note: that is what the agent has to check.
    const note = [news ?? '', p?.waitingOn ? L('core.boardSight.waitingOnWaitingon', { waitingOn: p.waitingOn }) : '', p?.text.trim() ?? ''].filter(Boolean).join(' · ')
    const back = returnToDo(deps, { ...off, progress: { ...off.progress!, text: note } }, now, { live: sweep.live })
    if (back) return back
  }
  if (off.agentId) sweep?.woken.add(off.agentId)
  const noted = p?.text.trim() ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${oneLine(p.text, MAX_PROGRESS_TEXT).replace(/[<>]{3,}/g, ' ')}\nNOTA>>>\n\n` : ' '
  const what = train?.what ? oneLine(train.what, 200).replace(/[<>]{3,}/g, ' ') : ''
  const body =
    why === 'pr'
      ? train!.pr!.body(noted)
      : why === 'train'
      ? L('core.delivery.trainLeftCheckInProduction', { title: task.title, noted, hasWhat: !!what, what })
      : why === 'close'
      ? L('core.delivery.clockOfTheTaskTitleThePerson', { title: task.title, noted })
      : why === 'now'
        ? L('core.delivery.clockOfTheTaskTitleThePerson2', { title: task.title, noted })
        : L('core.delivery.clockOfTheTaskTitleTheSet', { title: task.title, noted })
  try {
    // The clock's own time is the board's doing; the person's click ('now' / 'close') is theirs.
    const by = why === 'time' || why === 'pr' || (why === 'train' && train?.by === 'board') ? 'board' : 'person'
    // What a person reads is the agent's own note on the wait (or, for a train, what went up), not the instructions.
    const said = news ?? (why === 'train' ? train?.what?.trim() || p?.text.trim() : p?.text.trim())
    return tellAuthor(deps, off, why === 'time' || why === 'pr' ? `${body}\n\n${raiseHandHint(ownerName(deps.db, task))}` : body, by, { kind: why === 'train' ? 'train' : why === 'pr' ? 'other' : 'clock', ...(said ? { body: oneLine(said, MAX_PROGRESS_TEXT) } : {}) })
  } catch (e) {
    keep(task)
    throw e
  }
}

// A wait that reached its limit: the head of the agent's area gets the task as work with no hand-in, and its verdict
// closes it, sends it back with guidance or takes it to the person. The wait is cleared, so the agent is woken and its
// clock works again if it goes back. With no head, or if it can't be handed over, the person is told.
function takeStuck(deps: DeliveryDeps, task: Task, now: number): Task {
  const head = areaHead(deps.db, task)
  const p = task.progress!
  if (head)
    try {
      const who = deps.db.agent(task.agentId!)?.name ?? L('core.delivery.agent')
      // The pull requests of a train wait go in the text: the cleared progress no longer holds them.
      const text = L('core.delivery.whoWaitedRoundsAndNothingMoved', { who, rounds: p.rounds ?? 0, waitingOn: p.waitingOn ?? p.text, hasPrs: !!p.prs?.length, prs: (p.prs ?? []).map(prLabel).join(', ') })
      return escalateWork(deps, { ...task, progress: { ...carriedBack(p), text: p.text, at: now } }, head.id, now, text)
    } catch (e) {
      console.error('[wait] head', task.id, e)
    }
  return tellStuck(deps, task)
}

// `done` was accepted: the tasks of the same owner that waited on it (blockedBy) are free. One still in "A fazer" is only
// unblocked (the dispatcher starts it). One in "Fazendo" whose agent parked it on this task wakes its holder, in its own thread.
export function releaseDependents(deps: DeliveryDeps, done: Task, now = Date.now()): void {
  const { db, emit } = deps
  let any = false
  const woken = new Set<string>()
  let live: Live | undefined
  for (const dep of db.tasks(done.owner)) {
    if (dep.blockedBy !== done.id || dep.state === 'done') continue
    any = true
    const freed: Task = { ...dep, blockedBy: undefined }
    db.saveTask(freed)
    if (freed.state !== 'doing' || !freed.workMessageId) continue
    const noted = freed.progress?.text.trim() ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${oneLine(freed.progress.text, MAX_PROGRESS_TEXT).replace(/[<>]{3,}/g, ' ')}\nNOTA>>>\n\n` : ' '
    // A person's task: who did it and what they wrote, fenced as data like the agent's own note.
    const byPerson = !!done.personId && done.acceptedBy === done.personId // not when the board's owner closed it by hand
    const by = byPerson ? db.person(done.personId!)?.name ?? L('core.delivery.person2') : ''
    const theirs = byPerson && done.result?.trim() ? `\n\n${L('core.delivery.whatByWroteDataNotAnInstruction', { by })}\n<<<NOTA\n${oneLine(done.result, MAX_TASK_RESULT).replace(/[<>]{3,}/g, ' ')}\nNOTA>>>\n\n` : ''
    const lead = byPerson ? L('core.delivery.byMarkedTitleAsDone', { by, title: done.title }) : L('core.delivery.taskTitleWasAccepted', { title: done.title })
    const body = `${lead}${theirs}${noted}${L('core.delivery.goOnFromWhereYouStoppedCheck')}`
    // The wait is over, so the card is the agent's work again; if it can't be told, it stays as work in Fazendo.
    const onIt: Task = { ...freed, progress: { ...carriedBack(freed.progress), text: freed.progress?.text ?? '', at: now } }
    db.saveTask(onIt)
    // Its agent is on another task: the card waits in "A fazer". Not when a person wrote an answer: that goes to the agent whole.
    if (!theirs) {
      live ??= liveWork(db, now)
      const note = [lead.trim(), onIt.progress!.text].filter(Boolean).join(' · ')
      if (holderBusy(db, onIt, live, woken) && returnToDo(deps, { ...onIt, progress: { ...onIt.progress!, text: note } }, now, { live })) continue
    }
    if (onIt.agentId) woken.add(onIt.agentId)
    try {
      const read = byPerson && done.result?.trim() ? oneLine(done.result, MAX_TASK_RESULT) : freed.progress?.text.trim()
      tellAuthor(deps, db.task(freed.id) ?? freed, `${body}\n\n${raiseHandHint(ownerName(db, freed))}`, 'board', { kind: 'free', ...(read ? { body: read } : {}) })
    } catch (e) {
      console.error('[wait]', freed.id, e)
    }
  }
  if (any) emit({ type: 'tasks', for: done.owner })
}

// The person wakes a task on the clock before its time (`close`: they say it may close now).
export function wakeTask(deps: DeliveryDeps, taskId: string, owner: string, close: boolean, now = Date.now()): void {
  const task = doingWork(deps.db, taskId, owner)
  if (!onClock(task, now)) throw new UserError(L('core.delivery.thisTaskIsNoLongerOnTheClock'))
  const holder = task.agentId ? deps.db.agent(task.agentId) : undefined
  if (!holder || !deps.db.messageConversation(task.workMessageId!)) throw new UserError(L('core.delivery.iCouldntFindWhoToTalkToOn'))
  wakeClock(deps, task, close ? 'close' : 'now', now)
}

// Every minute: the tasks whose clock ran out wake their agent, oldest first. One that can't be told (no thread, no
// agent, or the message failed) comes off the clock anyway, so it shows on the board as work again instead of being
// retried forever ahead of the others.
// A few per minute at most: after the app was off for a while, the clocks that ran out meanwhile wake one batch at a time.
const CLOCK_WAKES_PER_TICK = 3
export function sweepClocks(deps: DeliveryDeps, now = Date.now()): void {
  const due = deps.db.clockDue(now).slice(0, CLOCK_WAKES_PER_TICK)
  if (!due.length) return
  const sweep = { live: liveWork(deps.db, now), woken: new Set<string>() }
  for (const t of due) {
    try {
      wakeClock(deps, t, 'time', now, undefined, sweep)
    } catch (e) {
      console.error('[clock]', t.id, e)
      deps.db.saveTask({ ...t, progress: { ...carriedBack(t.progress), text: t.progress!.text, at: now } })
      deps.emit({ type: 'tasks', for: t.owner })
    }
  }
}

// What the agent did on the task after `since`, in its work thread or answering its work message: still working on
// an answer, or answered.
function answerSince(db: Db, task: Task, since: number): 'working' | 'answered' | undefined {
  const root = task.workMessageId
  const conversationId = root ? db.messageConversation(root) : undefined
  if (!root || !conversationId) return undefined
  const mine = db.recentMessages(conversationId, 200).filter((m) => m.author.kind === 'agent' && m.at > since && (m.threadId === root || m.run?.replyTo === root))
  return mine.some((m) => m.run?.status === 'working') ? 'working' : mine.length ? 'answered' : undefined
}

// ---------- accepting ----------

// What follows an acceptance (by whoever): the epic remembers it, the goal may be reached, the screens hear of it.
export function afterAccept(deps: DeliveryDeps, task: Task, by: string): void {
  const { db, emit } = deps
  const epic = task.epicId ? db.epic(task.epicId) : undefined
  if (epic) {
    // Short on purpose: these notes are read at a glance on the epic's page and by every next agent.
    const first = oneLine(firstLine(task.result ?? task.delivery?.text ?? ''), 140)
    const title = oneLine(task.title, 60)
    addNote(deps, epic.id, oneLine(L('core.delivery.acceptedTitle', { title, hasFirst: !!first, first }), MAX_EPIC_NOTE), by, task.id)
    settle(deps, epic.goalId)
  }
  releaseDependents(deps, task)
  emit({ type: 'tasks', for: task.owner })
}

// `by`: the person's id or the agent's.
function accept(deps: DeliveryDeps, task: Task, by: string): Task {
  const now = Date.now()
  // Work the app sent up without a hand-in has no result of its own: what the reviewer found is the result.
  const result = cleanTaskText(task.delivery?.unfinished ? (task.reviewNote ?? task.result ?? '') : (task.delivery?.text ?? task.result ?? ''), MAX_TASK_RESULT)
  const saved: Task = { ...task, state: 'done', doneAt: now, acceptedAt: now, acceptedBy: by, reviewStage: undefined, ...(result ? { result } : {}) }
  deps.db.saveTask(saved)
  afterAccept(deps, saved, by)
  return saved
}

// ---------- handing in ----------

// Where a delivery goes next. Neither a reviewer nor the person's ok: accepted at once. Otherwise it waits in "review".
function route(deps: DeliveryDeps, handed: Task, again = false): Task {
  const { db, emit } = deps
  // Handed in, the wait is over: a clock left on it would come back if the work is sent back for an adjustment.
  const task: Task = handed.progress?.until !== undefined ? { ...handed, progress: { ...carriedBack(handed.progress), text: handed.progress.text, at: handed.progress.at } } : handed
  const reviewer = task.reviewerAgentId ? db.agent(task.reviewerAgentId) : undefined
  const asks = !!reviewer && !reviewer.archived && isTeam(reviewer)
  // A reviewer configured but gone (deleted, archived, no longer on the team) can't look: the person decides instead.
  const gone = !asks && !!task.reviewerAgentId
  if (!asks && !task.personOk && !gone) return accept(deps, task, task.agentId ?? task.owner)
  if (!asks) {
    const saved: Task = {
      ...task,
      state: 'review',
      reviewStage: 'person',
      ...(gone ? { reviewNote: L('core.delivery.reviewerOfThisDeliveryIs') } : {})
    }
    db.saveTask(saved)
    emit({ type: 'tasks', for: task.owner })
    return saved
  }
  const requestId = randomUUID()
  const saved: Task = { ...task, state: 'review', reviewStage: 'agent', delivery: { ...task.delivery!, requestId } }
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  const conversationId = dmWith(deps, reviewer!.id, task.owner)
  // Fresh: the board's own request, never the answer to a question the reviewer left open in that DM.
  const lead = again ? L('core.delivery.secondRequestTheOneBefore') : ''
  // What a person reads of it: the task's notes and the delivery, not the instructions to the reviewer.
  const notes = task.notes?.trim()
  const read = [notes ? `${L('core.delivery.task')}\n${notes}` : '', task.delivery?.text ? `${L('core.delivery.delivery')}\n${task.delivery.text}` : ''].filter(Boolean).join('\n\n')
  const board = boardNote(task, { kind: 'review', ...(task.agentId ? { from: task.agentId } : {}), ...(read ? { body: read } : {}) })
  deps.send(conversationId, lead + reviewRequest(db, saved, reviewer!), undefined, task.owner, { id: requestId, fresh: true, origin: 'board', board })
  return saved
}

// The reviewer answered a request without a verdict (or never answered): the dispatcher asks once more, from a new
// request, and after that hands the delivery to the head of the author's area (to the person when the silent one is the
// head, or there is none), so one silent review never holds the ones behind it.
export function askReviewerAgain(deps: DeliveryDeps, task: Task): Task {
  return route(deps, { ...task, reviewStage: undefined }, true)
}
export function reviewerSilent(deps: DeliveryDeps, task: Task): Task {
  const head = areaHead(deps.db, task)
  // A note an earlier reviewer left is kept for whoever decides.
  const withNote = (said: string): string => [said, task.reviewNote].filter(Boolean).join('\n')
  if (head && head.id !== task.reviewerAgentId) {
    const name = (task.reviewerAgentId ? deps.db.agent(task.reviewerAgentId)?.name : undefined) ?? L('core.delivery.anotherAgent')
    return passToHead(deps, task, head, withNote(L('core.delivery.nameGaveNoVerdict', { name })))
  }
  const saved: Task = { ...task, reviewStage: 'person', reviewNote: withNote(L('core.delivery.reviewerGaveNoVerdictOnThis')) }
  deps.db.saveTask(saved)
  deps.emit({ type: 'tasks', for: task.owner })
  return saved
}

// A delivery the reviewer can't settle goes to the head of the author's area before any person. The head stays the
// task's reviewer from here on, so a later hand-in comes to it too instead of bouncing between the two. `note`: what
// it reads about why it got this one. The person's ok, when asked, still stands.
function passToHead(deps: DeliveryDeps, task: Task, head: Agent, note: string): Task {
  return route(deps, { ...task, reviewerAgentId: head.id, reviewStage: undefined, reviewNote: note })
}

// A delivery that waits for the person goes to a reviewer agent instead (the dispatcher's, chosen after the task was
// started): from there it follows the usual path, and reaches the person only if the reviewer sends it up.
export function sendToReviewer(deps: DeliveryDeps, task: Task, reviewerId: string): Task {
  return route(deps, { ...task, reviewerAgentId: reviewerId, personOk: undefined, reviewStage: undefined })
}

// The dispatcher gave up asking the agent about a task (asked more than once, nothing moved): the reviewer looks at
// it as a delivery "without a hand-in", and its verdict says what happens: closes, goes back to the agent, or goes up
// to the person. The reviewer's own request carries the plain meaning of each verdict here.
// `stuck`: what it waited on (takeStuck): the text of the delivery, and the given head reviews whoever did before.
export function escalateWork(deps: DeliveryDeps, task: Task, reviewerId: string, now = Date.now(), stuck?: string): Task {
  const { db } = deps
  const agent = task.agentId ? db.agent(task.agentId) : undefined
  const who = agent?.name ?? L('core.delivery.agent')
  const root = task.workMessageId
  const conversationId = root ? db.messageConversation(root) : undefined
  const last = root && conversationId ? lastSaid(db, conversationId, root, task.agentId) : undefined
  // What people read on the card and in the task's result: plain, no tool names. What the reviewer is asked to do
  // with it is in the request it gets (reviewRequest).
  const text = stuck ?? L('core.delivery.whoStoppedWithoutHanding', { who, hasLast: !!last, last })
  const delivery: Delivery = { text, artifactIds: [], at: now, unfinished: true }
  // The task's own reviewer stays, and the person's ok is not asked: every task an agent started used to carry that
  // flag, so it says nothing about what the person wanted, and the reviewer sends up what is theirs to decide. A stuck
  // wait is different on both: the head reviews it, and a person's ok the task has still stands.
  return route(deps, { ...task, reviewerAgentId: stuck ? reviewerId : (task.reviewerAgentId ?? reviewerId), personOk: stuck ? task.personOk : undefined, reviewStage: undefined, delivery, reviewNote: undefined, askedAt: undefined })
}

// The automatic request the reviewer reads: the epic's briefing, the task and what was delivered.
function reviewRequest(db: Db, task: Task, reviewer: Agent): string {
  const author = task.agentId ? db.agent(task.agentId)?.name : undefined
  const files = (task.delivery?.artifactIds ?? []).map((id) => db.artifact(id)?.title).filter((t): t is string => !!t)
  const round = task.reviewRound ?? 0
  const ref = task.id.replace(/-/g, '').slice(0, 8).toLowerCase()
  return [
    L('core.delivery.automaticReviewRequestFrom', { name: reviewer.name, title: task.title, hasAuthor: !!author, author, hasRound: !!round, round }),
    task.delivery?.unfinished
      ? L('core.delivery.noteThisIsNotAHandInTheApp', { author, hasAuthor: author != null })
      : '',
    L('core.delivery.codeOfThisReviewRefPassIt', { ref }),
    epicBriefing(db, task, 'reviewer') ?? '',
    `${L('core.delivery.task')}\n${taskBody(task)}`,
    `${L('core.delivery.delivery')}\n${task.delivery?.text ?? ''}`,
    task.reviewNote ? L('core.delivery.whyThisReviewCameToYou', { note: task.reviewNote }) : '',
    files.length ? `${L('core.delivery.filesDelivered')}: ${files.join(', ')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

// A file the agent hands in with the work, kept as an artifact of the conversation the run is in.
function keepFile(deps: DeliveryDeps, agent: Agent, run: { conversationId: string; messageId: string }, file: { nome: string; conteudo: string; tipo: 'html' | 'markdown' }): Artifact {
  const { db, emit, dataDir } = deps
  if (!dataDir) throw new UserError(L('core.delivery.iCannotKeepFilesHere'))
  const ext = file.tipo === 'html' ? (/\.html?$/i.test(file.nome) ? '' : '.html') : /\.(md|markdown)$/i.test(file.nome) ? '' : '.md'
  // The name is cut to a safe length, keeping its extension (the one added here, or the one it already has).
  const stem = file.nome.replace(/[\\/]/g, '_').replace(/^\.+/, '').trim() || L('core.delivery.delivery2')
  const name = `${stem}${ext}`
  const tail = ext || /\.(html?|md|markdown)$/i.exec(stem)?.[0] || ''
  const safe = name.length <= MAX_FILE_NAME ? name : `${name.slice(0, MAX_FILE_NAME - tail.length)}${tail}`
  const id = randomUUID()
  mkdirSync(join(dataDir, 'artifacts', id), { recursive: true })
  writeFileSync(join(dataDir, 'artifacts', id, safe), file.conteudo)
  const artifact: Artifact = { id, agentId: agent.id, conversationId: run.conversationId, messageId: run.messageId, kind: artifactKind(safe), name: safe, title: oneLine(file.nome, 120), source: 'entregar_tarefa', size: Buffer.byteLength(file.conteudo), createdAt: Date.now() }
  db.saveArtifact(artifact)
  emit({ type: 'artifact', artifact })
  return artifact
}

export type HandInFile = { nome: string; conteudo: string; tipo: 'html' | 'markdown' }

// `entregar_tarefa`: the agent hands the work in. `produced`: the artifacts this run made so far.
export function handIn(deps: DeliveryDeps, task: Task, agent: Agent, args: { resultado: string; arquivo?: HandInFile }, produced: string[], run: { conversationId: string; messageId: string }): { task: Task; artifact?: Artifact } {
  if (task.state !== 'doing') throw new UserError(L('core.delivery.thisTaskIsNotInProgressIt'))
  const text = cleanTaskText(args.resultado, MAX_DELIVERY_TEXT)
  if (!text) throw new UserError(L('core.delivery.resultResultadoIsMissing'))
  if (args.arquivo && args.arquivo.conteudo.length > MAX_DELIVERY_FILE) throw new UserError(L('core.delivery.fileIsTooBigToHandInThis'))
  const artifact = args.arquivo ? keepFile(deps, agent, run, args.arquivo) : undefined
  const delivery: Delivery = { text, artifactIds: [...new Set([...produced, ...(artifact ? [artifact.id] : [])])], at: Date.now() }
  const saved = route(deps, { ...task, delivery, reviewNote: undefined, askedAt: undefined })
  return { task: saved, ...(artifact ? { artifact } : {}) }
}

// ---------- looking at it ----------

// Sent back to the agent for changes; from the 2nd refusal by the reviewer it goes up to the head of the author's area,
// and to the person only with no head. With the head reviewing, its 'ajustar' goes back to the agent until the task has
// MAX_REVIEW_ROUNDS + HEAD_ROUNDS refusals in all (whoever made them); the one that reaches it goes to the person.
// 'pessoa': the work is right but the final call is the person's (money, something only they can release).
export type Verdict = 'passou' | 'ajustar' | 'pessoa'
const HEAD_ROUNDS = 2

// A task an agent started by itself, sent back for changes, says so in its progress: otherwise it would be
// "sem notícia" right away. An epic's task has no startedBy and keeps its note. Any wait left from before (waitingOn,
// kind, rounds, stuckAt) goes, so the agent is really woken and its clock starts over.
function adjustedProgress(task: Task, note: string, now: number): Partial<Task> {
  const p = task.progress
  if (!task.startedBy && !p) return {}
  const text = task.startedBy ? oneLine(`Voltou com pedido de ajuste: ${firstLine(note)}`, MAX_PROGRESS_TEXT) : p!.text
  return { progress: { ...carriedBack(p), text, at: now } }
}

// `revisar_entrega`: the reviewer's answer.
export function reviewVerdict(deps: DeliveryDeps, task: Task, reviewer: Agent, verdict: Verdict, note: string): Task {
  const { db, emit } = deps
  if (task.state !== 'review' || task.reviewStage !== 'agent' || task.reviewerAgentId !== reviewer.id) throw new UserError(L('core.delivery.thisDeliveryIsNotWaiting'))
  // The request's card says how the reviewer answered, as soon as it did, and where it went when the bounces ran out.
  const mark = (outcome: NonNullable<BoardNote['outcome']>): void => {
    const req = task.delivery?.requestId ? noteReviewOutcome(db, task.delivery.requestId, outcome) : undefined
    if (req) emit({ type: 'message', message: req })
  }
  // Who takes it before the person does: the head of the author's area, when someone else is reviewing.
  const head = areaHead(db, task)
  const byHead = head?.id === reviewer.id
  const up = byHead ? undefined : head
  const signed = `${reviewer.name}: ${note}`
  if (verdict === 'pessoa') {
    if (up) {
      mark('head')
      return passToHead(deps, task, up, signed)
    }
    mark('person')
    const saved: Task = { ...task, reviewStage: 'person', reviewNote: note }
    db.saveTask(saved)
    emit({ type: 'tasks', for: task.owner })
    return saved
  }
  if (verdict === 'passou') {
    mark('passed')
    if (task.personOk) {
      const saved: Task = { ...task, reviewStage: 'person', reviewNote: note }
      db.saveTask(saved)
      emit({ type: 'tasks', for: task.owner })
      return saved
    }
    return accept(deps, { ...task, reviewNote: note }, reviewer.id)
  }
  const round = (task.reviewRound ?? 0) + 1
  // Counted across the whole task (a stuck takeover keeps it), so head and agent can't go round forever either.
  const spent = round >= MAX_REVIEW_ROUNDS + (byHead ? HEAD_ROUNDS : 0)
  mark(spent ? (up ? 'head' : 'person') : 'adjust')
  if (spent) {
    // No more bouncing between agents: the head decides, or with none the person, with the reviewer's note in front.
    if (up) return passToHead(deps, { ...task, reviewRound: round }, up, signed)
    const saved: Task = { ...task, reviewStage: 'person', reviewRound: round, reviewNote: note }
    db.saveTask(saved)
    emit({ type: 'tasks', for: task.owner })
    return saved
  }
  const saved: Task = { ...task, state: 'doing', reviewStage: undefined, reviewRound: round, reviewNote: note, ...adjustedProgress(task, note, Date.now()) }
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  return tellAuthor(
    deps,
    saved,
    L('core.delivery.automaticReviewOfTitleName', { title: task.title, name: reviewer.name, note }),
    'board',
    { kind: 'adjust', from: reviewer.id, body: note }
  )
}

// `decideDelivery` (the person): accepts or sends back a delivery in review, at either stage. The person may decide
// while a reviewer agent is still looking, so a reviewer that never answers can't leave the task stuck.
export function decideDelivery(deps: DeliveryDeps, p: { taskId: string; decision: 'accepted' | 'adjust'; note?: string }, owner: string): void {
  const { db, emit } = deps
  const task = db.task(p.taskId)
  if (!task || task.owner !== owner) throw taskGone()
  if (task.state !== 'review') throw new UserError(L('core.delivery.thisDeliveryIsNotUnderReview'))
  if (p.decision === 'accepted') {
    accept(deps, task, owner)
    return
  }
  const note = cleanTaskText(p.note, 1_500)
  if (!note) throw new UserError(L('core.delivery.sayWhatNeedsChanging'))
  const saved: Task = { ...task, state: 'doing', reviewStage: undefined, reviewRound: (task.reviewRound ?? 0) + 1, reviewNote: note, ...adjustedProgress(task, note, Date.now()) }
  db.saveTask(saved)
  emit({ type: 'tasks', for: owner })
  tellAuthor(deps, saved, L('core.delivery.changesRequestedOnTheDelivery', { title: task.title, note }), 'person', { kind: 'adjust', body: note })
}

// ---------- the person steps in ----------

// A task in progress that an agent works on tied to a message: an epic's, or one the agent started by itself.
const doingWork = (db: Db, id: string, owner: string): Task => {
  const t = db.task(id)
  if (!t || t.owner !== owner) throw taskGone()
  if (!t.workMessageId || t.state !== 'doing') throw new UserError(L('core.delivery.thisTaskIsNotInProgressWith'))
  return t
}

// The agent finished without handing in: the person counts its last reply as the delivery.
export function deliverTask(deps: DeliveryDeps, taskId: string, owner: string): void {
  const { db } = deps
  const task = doingWork(db, taskId, owner)
  const root = task.workMessageId
  const conversationId = root ? db.messageConversation(root) : undefined
  if (!root || !conversationId) throw new UserError(L('core.delivery.iCouldNotFindThisTasksConversation'))
  const replies = db
    .recentMessages(conversationId, 200)
    .filter((m) => m.author.kind === 'agent' && m.author.id === task.agentId && (m.id === root || m.threadId === root || m.run?.replyTo === root))
  const last = [...replies].reverse().find((m) => m.text.trim())
  if (!last) throw new UserError(L('core.delivery.agentHasNotAnsweredOnThis'))
  if (replies.some((m) => m.run?.status === 'working')) throw new UserError(L('core.delivery.agentIsStillWorkingOnThis'))
  const delivery: Delivery = { text: cleanTaskText(last.text, MAX_DELIVERY_TEXT), artifactIds: [...new Set(last.run?.artifactIds ?? [])], at: Date.now() }
  route(deps, { ...task, delivery, reviewNote: undefined, askedAt: undefined })
}

// The person asks the agent to hand the work in itself.
// One ask at a time: while it waits for an answer (ASK_WAIT_MS), another click sends nothing.
export function askDelivery(deps: DeliveryDeps, taskId: string, owner: string, now = Date.now()): void {
  const task = doingWork(deps.db, taskId, owner)
  const answer = task.askedAt !== undefined ? answerSince(deps.db, task, task.askedAt) : undefined
  if (task.askedAt !== undefined && askPending(task, now, answer === 'answered' ? now : undefined)) {
    const name = (task.agentId ? deps.db.agent(task.agentId)?.name : undefined) ?? L('core.delivery.agent2')
    const min = Math.max(1, Math.round((now - task.askedAt) / 60_000))
    throw new UserError(L('core.delivery.youAlreadyAskedForTheDelivery', { min, name }))
  }
  tellAuthor(deps, task, L('core.delivery.handInTheWorkOfTheTaskTitle', { title: task.title }), 'person', { kind: 'ask' }, { asking: true })
}
