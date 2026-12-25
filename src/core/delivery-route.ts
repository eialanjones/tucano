// Where a delivery goes: accepted, to the person, or to a reviewer agent. Tasks handed in together that go to the same
// reviewer are asked about in one message (one Delivery.requestId), each still its own delivery and verdict.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import type { Delivery } from '../shared/goals'
import { carriedBack } from '../shared/board-work'
import { isTeam, type Agent, type Task } from '../shared/types'
import { batchNote, saveWithBatch, waitsAlone } from './board-batch'
import { boardNote } from './board-message'
import { hoursLet, taskRef, waitsForHours } from './board-sight'
import type { Db } from './db'
import { accept, areaHead, lastSaid, tellAuthor, type DeliveryDeps } from './delivery'
import { dmWith, epicBriefing } from './goals'
import { splitReviews } from './review-split'
import { taskBody } from './task-tools'

// `split: false`: to the reviewer the task names. `hold: false`: sent whatever the board's hours.
export interface RouteOpts {
  split?: false
  hold?: false
  now?: number
}

// Where a delivery goes next. Neither a reviewer nor the person's ok: accepted at once. Otherwise it waits in "review".
export const route = (deps: DeliveryDeps, handed: Task, again = false): Task => routeAll(deps, [handed], again)[0]!

export function routeAll(deps: DeliveryDeps, all: Task[], again = false, opts: RouteOpts = {}): Task[] {
  const { db, emit } = deps
  const out: Task[] = []
  const asked = new Map<string, { at: number; task: Task }[]>() // by owner and reviewer
  const split = opts.split === false ? all : splitReviews(deps, all, again)
  split.forEach((given, at) => {
    // Accepting an earlier one may have freed this one meanwhile.
    const fresh = at ? db.task(given.id) : undefined
    const handed = fresh && fresh.blockedBy !== given.blockedBy ? { ...given, blockedBy: fresh.blockedBy, progress: fresh.progress } : given
    // Handed in, the wait is over: a clock left on it would come back if the work is sent back for an adjustment.
    const task: Task = handed.progress?.until !== undefined ? { ...handed, progress: { ...carriedBack(handed.progress), text: handed.progress.text, at: handed.progress.at } } : handed
    const reviewer = task.reviewerAgentId ? db.agent(task.reviewerAgentId) : undefined
    const asks = !!reviewer && !reviewer.archived && isTeam(reviewer)
    // A reviewer configured but gone (deleted, archived, no longer on the team) can't look: the person decides instead.
    const gone = !asks && !!task.reviewerAgentId
    if (asks) {
      const key = `${task.owner}|${reviewer!.id}`
      asked.set(key, [...(asked.get(key) ?? []), { at, task }])
      return
    }
    if (!task.personOk && !gone) {
      out[at] = accept(deps, task, task.agentId ?? task.owner)
      return
    }
    const saved: Task = {
      ...task,
      state: 'review',
      reviewStage: 'person',
      ...(gone ? { reviewNote: L('core.delivery.reviewerOfThisDeliveryIs') } : {})
    }
    db.saveTask(saved)
    emit({ type: 'tasks', for: task.owner })
    out[at] = saved
  })
  for (const members of asked.values()) {
    // Outside the hours, with checking off then: it waits in review, unsent, for the dispatcher to send (releaseHeld).
    const settings = opts.hold === false ? undefined : deps.settings?.()
    const group = members.filter(({ at, task }) => {
      if (!settings || !waitsForHours(settings, db, task, opts.now ?? Date.now())) return true
      const { requestId: _r, ...delivery } = task.delivery!
      const held: Task = { ...task, state: 'review', reviewStage: 'agent', delivery: { ...delivery, held: true } }
      db.saveTask(held)
      emit({ type: 'tasks', for: task.owner })
      out[at] = held
      return false
    })
    if (!group.length) continue
    const requestId = randomUUID()
    const saved: Task[] = group.map(({ task }) => {
      const { held: _h, ...delivery } = task.delivery!
      return { ...task, state: 'review', reviewStage: 'agent', delivery: { ...delivery, requestId } }
    })
    db.tx(() => saved.forEach((t) => db.saveTask(t)))
    const first = saved[0]!
    emit({ type: 'tasks', for: first.owner })
    group.forEach((g, i) => (out[g.at] = saved[i]!))
    const reviewer = db.agent(first.reviewerAgentId!)!
    const conversationId = dmWith(deps, reviewer.id, first.owner)
    // Fresh: the board's own request, never the answer to a question the reviewer left open in that DM.
    const lead = again ? L('core.delivery.secondRequestTheOneBefore') : ''
    // What a person reads of it: the task's notes and the delivery, not the instructions to the reviewer.
    const read = (t: Task): string => [t.notes?.trim() ? `${L('core.delivery.task')}\n${t.notes.trim()}` : '', t.delivery?.text ? `${L('core.delivery.delivery')}\n${t.delivery.text}` : ''].filter(Boolean).join('\n\n')
    const body = saved.length > 1 ? saved.map((t) => `${t.title}\n${read(t)}`).join('\n\n') : read(first)
    const board = boardNote(first, { kind: 'review', ...(first.agentId ? { from: first.agentId } : {}), ...(body ? { body } : {}), ...(saved.length > 1 ? { more: batchNote(saved).more! } : {}) })
    const text = saved.length > 1 ? batchReviewRequest(db, saved, reviewer) : reviewRequest(db, first, reviewer)
    deps.send(conversationId, lead + text, undefined, first.owner, { id: requestId, fresh: true, origin: 'board', board })
  }
  return out
}

// The reviewer answered a request without a verdict (or never answered): the dispatcher asks once more, from a new
// request, and after that hands the delivery to the head of the author's area (to the person when the silent one is the
// head, or there is none), so one silent review never holds the ones behind it. `tasks`: what still waits on that request.
export function askReviewerAgain(deps: DeliveryDeps, tasks: Task[], now?: number): Task[] {
  return routeAll(deps, tasks.map((t) => ({ ...t, reviewStage: undefined })), true, { ...(now !== undefined ? { now } : {}) })
}
export function reviewerSilent(deps: DeliveryDeps, tasks: Task[], now?: number): void {
  const up: Task[] = []
  for (const task of tasks) {
    const head = areaHead(deps.db, task)
    // A note an earlier reviewer left is kept for whoever decides.
    const withNote = (said: string): string => [said, task.reviewNote].filter(Boolean).join('\n')
    if (head && head.id !== task.reviewerAgentId) {
      const name = (task.reviewerAgentId ? deps.db.agent(task.reviewerAgentId)?.name : undefined) ?? L('core.delivery.anotherAgent')
      up.push(passedToHead(task, head, withNote(L('core.delivery.nameGaveNoVerdict', { name }))))
      continue
    }
    deps.db.saveTask({ ...task, reviewStage: 'person', reviewNote: withNote(L('core.delivery.reviewerGaveNoVerdictOnThis')) })
    deps.emit({ type: 'tasks', for: task.owner })
  }
  if (up.length) routeAll(deps, up, false, { split: false, ...(now !== undefined ? { now } : {}) }) // the head, on purpose: not split
}

// A delivery the reviewer can't settle goes to the head of the author's area before any person. The head stays the
// task's reviewer from here on, so a later hand-in comes to it too instead of bouncing between the two. `note`: what
// it reads about why it got this one. The person's ok, when asked, still stands.
export const passedToHead = (task: Task, head: Agent, note: string): Task => ({ ...task, reviewerAgentId: head.id, reviewStage: undefined, reviewNote: note })

// A delivery that waits for the person goes to a reviewer agent instead (the dispatcher's, chosen after the task was
// started): from there it follows the usual path, and reaches the person only if the reviewer sends it up.
export function sendToReviewer(deps: DeliveryDeps, task: Task, reviewerId: string, now?: number): Task {
  return routeAll(deps, [{ ...task, reviewerAgentId: reviewerId, personOk: undefined, reviewStage: undefined }], false, { split: false, ...(now !== undefined ? { now } : {}) })[0]! // the one asked for
}

// The dispatcher gave up asking the agent about a task (asked more than once, nothing moved): the reviewer looks at
// it as a delivery "without a hand-in", and its verdict says what happens: closes, goes back to the agent, or goes up
// to the person. The reviewer's own request carries the plain meaning of each verdict here.
// `stuck`: what it waited on (takeStuck): the text of the delivery, and the given head reviews whoever did before.
export const escalateWork = (deps: DeliveryDeps, task: Task, reviewerId: string, now = Date.now(), stuck?: string): Task => escalateAll(deps, [task], reviewerId, now, stuck)[0]!

export function escalateAll(deps: DeliveryDeps, tasks: Task[], reviewerId: string, now = Date.now(), stuck?: string): Task[] {
  const { db } = deps
  return routeAll(
    deps,
    tasks.map((task) => {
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
      return { ...task, reviewerAgentId: stuck ? reviewerId : (task.reviewerAgentId ?? reviewerId), personOk: stuck ? task.personOk : undefined, reviewStage: undefined, delivery, reviewNote: undefined, askedAt: undefined }
    }),
    false,
    { now, ...(stuck ? { split: false as const } : {}) } // a stuck wait goes to the head given
  )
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

// The same for several tasks handed in together: one request, a verdict for each.
function batchReviewRequest(db: Db, tasks: Task[], reviewer: Agent): string {
  const author = tasks[0]!.agentId ? db.agent(tasks[0]!.agentId)?.name : undefined
  const files = [...new Set(tasks.flatMap((t) => t.delivery?.artifactIds ?? []))].map((id) => db.artifact(id)?.title).filter((t): t is string => !!t)
  const items = tasks.map((task) =>
    [
      `## [${taskRef(task)}] ${task.title}`,
      task.reviewRound ? L('core.batch.alreadySentBack', { round: task.reviewRound }) : '',
      task.delivery?.unfinished ? L('core.delivery.noteThisIsNotAHandInTheApp', { author, hasAuthor: author != null }) : '',
      `${L('core.delivery.task')}\n${taskBody(task)}`,
      `${L('core.delivery.delivery')}\n${task.delivery?.text ?? ''}`,
      task.reviewNote ? L('core.delivery.whyThisReviewCameToYou', { note: task.reviewNote }) : ''
    ]
      .filter(Boolean)
      .join('\n\n')
  )
  return [
    L('core.batch.automaticReviewRequestFor', { name: reviewer.name, count: tasks.length, hasAuthor: !!author, author }),
    epicBriefing(db, tasks[0]!, 'reviewer') ?? '',
    ...items,
    files.length ? `${L('core.delivery.filesDelivered')}: ${files.join(', ')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

// What goes back to an agent from one batch goes in one message, and it holds them together again. Tasks that only
// happened to be handed in together were never one work: each goes back in its own thread.
// Outside the board's hours it isn't told yet: the task keeps the note, and the dispatcher sends it when they open (releaseHeld).
export function sendBack(deps: DeliveryDeps, all: { at: number; task: Task; note: string }[], reviewer: Agent, now = Date.now()): [number, Task][] {
  const { db } = deps
  const settings = deps.settings?.()
  const waits = (t: Task): boolean => !!settings && !hoursLet(settings, db, t, now)
  const late = all.filter((b) => waits(b.task) && b.task.delivery).map(({ at, task }): [number, Task] => [at, { ...task, delivery: { ...task.delivery!, held: true } }])
  for (const [, t] of late) db.saveTask(t)
  const back = all.filter((b) => !late.some(([at]) => at === b.at))
  const byAgent = new Map<string, typeof back>()
  for (const b of back) {
    const key = `${b.task.owner}|${b.task.agentId}|${b.task.batchId ? `${b.task.workMessageId}|${b.task.batchId}` : b.task.id}`
    byAgent.set(key, [...(byAgent.get(key) ?? []), b])
  }
  const out: [number, Task][] = [...late]
  let failed: unknown
  for (const group of byAgent.values()) {
    const lead = group[0]!.task
    const ids = new Set(group.map((g) => g.task.id))
    // A batch still being worked on in that thread takes them in.
    const going = lead.workMessageId ? db.tasksByWorkMessage(lead.workMessageId).find((t) => !ids.has(t.id) && t.agentId === lead.agentId && t.state === 'doing' && !!t.batchId && !waitsAlone(t)) : undefined
    const batchId = going?.batchId ?? lead.batchId
    let tasks = group.map((g) => g.task)
    if (batchId && (group.length > 1 || going)) {
      tasks = tasks.map((t) => ({ ...t, batchId, workMessageId: lead.workMessageId }))
      saveWithBatch(db, tasks)
    }
    const list = group.map((g) => `[${g.task.id.replace(/-/g, '').slice(0, 8)}] ${g.task.title}\n${g.note}`).join('\n\n')
    try {
      const told =
        group.length > 1
          ? tellAuthor(deps, tasks[0]!, L('core.batch.automaticReviewChangesRequested', { name: reviewer.name, list }), 'board', { kind: 'adjust', from: reviewer.id, body: list, more: tasks.slice(1).map((t) => t.title) }, { listed: true })
          : tellAuthor(deps, tasks[0]!, L('core.delivery.automaticReviewOfTitleName', { title: lead.title, name: reviewer.name, note: group[0]!.note }), 'board', { kind: 'adjust', from: reviewer.id, body: group[0]!.note })
      group.forEach((g, i) => out.push([g.at, i ? (db.task(g.task.id) ?? tasks[i]!) : told]))
    } catch (e) {
      // The others are still told; this one stays in "doing", where the dispatcher or the sweep finds it.
      failed = e
    }
  }
  if (failed) throw failed
  return out
}
