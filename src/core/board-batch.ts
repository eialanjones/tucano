// A batch: 2 or more tasks of one card that an agent holds together, on one work message (Task.batchId). Membership is
// read, never trusted: many paths change a task (a wait, a new agent, a person's drag) without knowing about batches, so
// mates are only those that still share the message, the agent and the same state. A task alone is a plain task, with
// the same messages as before batches existed. This module is a leaf: what it imports is only called inside functions.
import { randomUUID } from 'node:crypto'
import type { Requester } from '../shared/doc-access'
import { onClock, returnedWork, isPause } from '../shared/board-work'
import { inCard, MAX_BATCH } from '../shared/cards'
import { L } from '../shared/lang'
import type { Agent, BoardNote, Task } from '../shared/types'
import { fenced, taskRef } from './board-sight'
import { agentDocsFor } from './cards'
import type { Db } from './db'
import type { Docs } from './docs'
import { raiseHandHint } from './raise-hand'
import { taskBody } from './task-tools'

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

// ---------- who is in one ----------

// It waits on something of its own. A wait the app set for an open request (auto, board-asks.ts) belongs to the thread.
export const waitsAlone = (t: Task): boolean => !!t.blockedBy || t.progress?.stuckAt !== undefined || (!t.progress?.auto && (!!t.progress?.waitingOn || t.progress?.until !== undefined))

// Mates are all being worked on, or all back in "A fazer". Undefined: it can't have any right now.
function mode(t: Task): 'active' | 'returned' | undefined {
  if (!t.workMessageId || t.personId || t.routineId || t.suggestedBy) return undefined
  if (returnedWork(t)) return t.blockedBy || t.progress?.until !== undefined ? undefined : 'returned'
  return t.state === 'doing' && !waitsAlone(t) ? 'active' : undefined
}

// `t` and its mates among `tasks`, in the order of the card; [t] when it has none. `t` comes back as given.
export function matesIn(tasks: Task[], t: Task): Task[] {
  const m = t.batchId ? mode(t) : undefined
  if (!m) return [t]
  const others = tasks.filter((x) => x.id !== t.id && x.batchId === t.batchId && x.workMessageId === t.workMessageId && x.agentId === t.agentId && x.owner === t.owner && mode(x) === m)
  return [...others, t].sort(inCard)
}
export const batchOf = (db: Db, t: Task): Task[] => (t.batchId && t.workMessageId ? matesIn(db.tasksByWorkMessage(t.workMessageId), t) : [t])
// The same, with `t` first: the one a message is about.
export const batchWith = (db: Db, t: Task): Task[] => [t, ...batchOf(db, t).filter((x) => x.id !== t.id)]

// Another open task hangs on the same work message: a message about this one has to say which it is.
export const sharedRoot = (db: Db, t: Task): boolean => !!t.workMessageId && db.tasksByWorkMessage(t.workMessageId).some((x) => x.id !== t.id && x.state !== 'done')

// The task a run in this thread is about, among those on the message. `named`: the one its triggering message is about.
export function taskOnThread(tasks: Task[], agentId: string | undefined, named: string | undefined): Task | undefined {
  if (tasks.length < 2) return tasks[0]
  const mine = tasks.filter((t) => !agentId || t.agentId === agentId)
  const going = (t: Task): boolean => t.state === 'doing' || returnedWork(t)
  return (
    mine.find((t) => t.id === named && going(t)) ??
    mine.find((t) => t.state === 'doing' && matesIn(tasks, t).length > 1) ??
    mine.find((t) => t.state === 'doing' && !waitsAlone(t)) ??
    mine.find((t) => t.state === 'doing') ??
    tasks.find((t) => t.state !== 'done') ??
    tasks[0]
  )
}

// ---------- keeping them ----------

// A task that now waits on something, went to a person or is plain "A fazer" again is on its own.
const left = (t: Task): boolean => waitsAlone(t) || !!t.personId || (!returnedWork(t) && (!t.state || t.state === 'todo'))

export function leaveBatch(db: Db, id: string): void {
  const t = db.task(id)
  if (t?.batchId && left(t)) db.setTaskBatch(id, null)
}

// Clears the batch of whatever left one by a path that doesn't know about them, and of a batch with a single task left.
export function tidyBatches(db: Db): void {
  const open = db.batchedTasks()
  const key = (t: Task): string => `${t.owner}|${t.batchId}|${t.workMessageId}|${t.agentId}`
  const size = new Map<string, number>()
  for (const t of open) if (!left(t)) size.set(key(t), (size.get(key(t)) ?? 0) + 1)
  for (const t of open) if (left(t) || size.get(key(t))! < 2) db.setTaskBatch(t.id, null)
}

// Saved all or none: saveTask doesn't write the batch, so both go in one transaction.
export function saveWithBatch(db: Db, tasks: Task[]): void {
  db.tx(() => {
    for (const t of tasks) {
      db.saveTask(t)
      db.setTaskBatch(t.id, t.batchId ?? null)
    }
  })
}
export const newBatchId = (): string => randomUUID()

// Whether `t` may be held together with `lead` when work is handed out.
export const batchable = (t: Task, lead: Task, now: number): boolean =>
  !!t.cardId && t.cardId === lead.cardId && t.agentId === lead.agentId && t.owner === lead.owner && t.epicId === lead.epicId && !t.personOk && t.reviewerAgentId === lead.reviewerAgentId &&
  !returnedWork(t) && !t.delivery && !t.reviewRound && !t.blockedBy && !onClock(t, now) && !t.routineId && !t.suggestedBy && !t.personId && !isPause(t)

// What goes with `lead` from `list` (in the order to be done): up to MAX_BATCH in all, none when it has no live card.
export function goWith(db: Db, list: Task[], lead: Task, now: number): Task[] {
  const card = lead.cardId ? db.board.card(lead.cardId) : undefined
  if (!card || card.archivedAt || !batchable(lead, lead, now)) return []
  return list.filter((t) => t.id !== lead.id && batchable(t, lead, now)).slice(0, MAX_BATCH - 1)
}

// ---------- the words ----------

export const codesAndTitles = (tasks: Task[]): string => tasks.map((t) => `[${taskRef(t)}] ${t.title}`).join('\n')
export const codeLine = (t: Task): string => L('core.batch.thisMessageIsAbout', { code: taskRef(t), title: t.title })

// What people read on the message's card: the first task's, with the others named.
export function batchNote(tasks: Task[]): Pick<BoardNote, 'body' | 'more'> {
  return { body: tasks.map((t) => `- ${t.title}`).join('\n'), more: tasks.slice(1).map((t) => t.title) }
}

// The card and its tasks as data: what others wrote can't close the block it is quoted in.
function requestBlock(db: Db, tasks: Task[]): string {
  const card = tasks[0]!.cardId ? db.board.card(tasks[0]!.cardId) : undefined
  const head = card ? [`${L('core.batch.card')}: ${card.title}`, card.description ?? ''].filter(Boolean).join('\n') : ''
  return fenced([head, ...tasks.map((t) => `[${taskRef(t)}] ${taskBody(t)}`)].filter(Boolean).join('\n\n'))
}

export function startBatchText(db: Db, tasks: Task[], me: string, donor?: Agent, again = false): string {
  const from = donor ? `${L('core.batch.theyWereInNameSQueue', { name: donor.name })}\n\n` : ''
  const lead = again ? L('core.batch.goOnWithTheseBoardTasks', { count: tasks.length }) : L('core.batch.doTheseBoardTasksNow', { count: tasks.length })
  return `${lead}\n\n${from}${L('core.batch.requestDataAndHowToHandIn', { fenced: requestBlock(db, tasks) })}\n\n${raiseHandHint(me)}`
}

export const nudgeBatchText = (tasks: Task[], me: string): string => `${L('core.batch.goOnWithTheTasksYouHold', { list: codesAndTitles(tasks) })}\n\n${raiseHandHint(me)}`

export function resumeBatchText(tasks: Task[], me: string): string {
  const notes = tasks.flatMap((t) => (t.progress?.text.trim() ? [`[${taskRef(t)}] ${oneLine(t.progress.text, 300).replace(/[<>]{3,}/g, ' ')}`] : []))
  const noted = notes.length ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${notes.join('\n')}\nNOTA>>>` : ''
  return `${L('core.batch.goOnAfterReturn', { list: codesAndTitles(tasks) })}${noted}\n\n${raiseHandHint(me)}`
}

// ---------- what an agent reads about the card it works on ----------

const MAX_DONE_LINES = 5
const MAX_NOTE_LINES = 8 // the latest of what people wrote on the card

// Undefined for a task with no card. `docs`: unset when this reply has no documents tool.
export function cardBriefing(db: Db, docs: Docs | undefined, task: Task, agent: Agent, requester: Requester): string | undefined {
  const card = task.cardId ? db.board.card(task.cardId) : undefined
  if (!card || card.owner !== task.owner || card.archivedAt) return undefined
  const delivered = db
    .tasks(task.owner)
    .filter((t) => t.cardId === card.id && t.id !== task.id && t.state === 'done' && (t.result || t.delivery))
    .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
    .slice(0, MAX_DONE_LINES)
    .map((t) => {
      const who = t.agentId ? db.agent(t.agentId)?.name : undefined
      const said = oneLine((t.result ?? t.delivery?.text ?? '').split('\n').find((l) => l.trim()) ?? '', 140)
      return `- ${oneLine(t.title, 80)}${who ? ` (${who})` : ''}${said ? `: ${said}` : ''}`
    })
  const notes = db.board
    .notes(card.owner)
    .filter((n) => n.cardId === card.id)
    .slice(-MAX_NOTE_LINES)
    .map((n) => `- ${db.person(n.by)?.name ?? db.agent(n.by)?.name ?? ''}: ${oneLine(n.text, 500)}`)
  const hung = docs ? agentDocsFor(db, docs, task, agent, requester) : undefined
  const data = [
    `${L('core.batch.card')}: ${card.title}`,
    card.description ?? '',
    notes.length ? `${L('core.batch.writtenOnTheCard')}:\n${notes.join('\n')}` : '',
    delivered.length ? `${L('core.batch.alreadyDeliveredOnThisCard')}:\n${delivered.join('\n')}` : '',
    hung?.docs.length ? `${L('core.batch.documentsOfTheCard')}:\n${hung.docs.map((d) => `- ${d.path}${d.summary ? `: ${oneLine(d.summary, 140)}` : ''}`).join('\n')}` : '',
    hung?.links.length ? `${L('core.batch.linksOfTheCard')}:\n${hung.links.map((l) => `- ${oneLine(l.name, 80)}: ${l.url}`).join('\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n')
    .replace(/[<>]{3,}/g, ' ')
  return `${L('core.batch.theCardThisTaskIsPartOf', { hasDocs: !!hung?.docs.length })}\n<<<CARTAO\n${data}\nCARTAO>>>`
}
