// A board task a person started (from the board or in an agent's DM) lives in the thread of that start:
// `entregar_tarefa` only hands it in from there (src/core/delivery.ts workingTask), and a channel's documents
// are limited to folders every reader sees. So a request about it, made from another conversation, has to
// run in that thread, or it gets refused without anyone knowing why. These are the helpers for finding it.
import { L } from '../shared/lang'
import type { Conversation, Task } from '../shared/types'
import { findTask, notFound, taskRef } from './board-sight'
import type { Db } from './db'

// In progress in the thread of a person's start (not one the agent started by itself, which can be handed in from anywhere).
export const personStarted = (t: Task): boolean => t.state === 'doing' && !!t.workMessageId && !t.startedBy

// The conversation and thread where the work was started: undefined when the message or its conversation is gone.
export function taskPlace(db: Db, task: Task): { conversation: Conversation; threadId: string } | undefined {
  const message = task.workMessageId ? db.message(task.workMessageId) : undefined
  const conversation = message ? db.conversation(message.conversationId) : undefined
  return message && conversation ? { conversation, threadId: message.threadId ?? message.id } : undefined
}

// A short code (8 hex) or a whole id, as the board prints them.
export const CODE = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{8}\b/gi

// The task a request to `doerId` is about: the one typed in `tarefa`, or the only one named in the text among the
// doer's tasks a person started. Several named: none is picked (`others`), the asker splits the request.
export function taskForRequest(db: Db, p: { ownerId: string; doerId: string; typed: unknown; text: string }): { task?: Task; error?: string; others?: Task[] } {
  const tasks = db.tasks(p.ownerId)
  if (typeof p.typed === 'string' && p.typed.trim()) {
    const t = findTask(tasks, p.typed)
    if (!t) return { error: notFound(tasks, p.typed) }
    if (t.agentId !== p.doerId || t.state !== 'doing' || !t.workMessageId) return { error: L('core.taskThread.thatTaskIsNotInProgressWithThem') }
    return personStarted(t) ? { task: t } : {}
  }
  const mine = tasks.filter((t) => t.agentId === p.doerId && personStarted(t))
  if (!mine.length) return {}
  const named = new Map<string, Task>()
  for (const m of p.text.match(CODE) ?? []) {
    const id = m.toLowerCase().replace(/-/g, '')
    for (const t of mine) if (t.id.replace(/-/g, '').startsWith(id)) named.set(t.id, t)
  }
  const found = [...named.values()]
  return found.length === 1 ? { task: found[0] } : found.length > 1 ? { others: found } : {}
}

// For a refusal: where the task is handed in, and what a teammate who asked for it elsewhere does.
// No channel is named: readers of the current conversation may not see it, so only whether it is a DM is said.
export function whereItGoes(db: Db, task: Task): string {
  return L('core.taskThread.thisTaskIsInProgressInItsOwnThread', { dm: taskPlace(db, task)?.conversation.kind === 'dm', code: taskRef(task) })
}
