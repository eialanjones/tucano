// What goes first in the queue of replies: people, then P0, then the rest.
// Which requests between agents are P0, and what that buys them: a few places past the most an agent may
// have open (delegations.ts) and a turn ahead of the rest in the queue (runs.ts, pump).
// P0 is a request that cites, by its code, a task of the board that isn't done and is urgent (its priority,
// "P0" in its title, or its card's). The word "P0" written in the request counts for nothing.
import { L } from '../shared/lang'
import type { Delegation, Message, Task } from '../shared/types'
import { priorityOf } from './board-sight'
import type { Db } from './db'
import { MAX_OPEN_DELEGATIONS, P0_EXTRA_DELEGATIONS } from './delegations'
import { agentOwner } from './people'
import { askerMessages } from './request-followups'
import { citesUrgent, flowIsOn, isUrgentCard } from './flow/urgent'
import { CODE } from './task-thread'

// Whose board a request's codes are read on: the person it is for, else (several asked) the asking agent's.
const boardOf = (db: Db, personId: string, fromId: string): string => personId || (agentOwner(db, fromId)?.id ?? db.ownerId())

export function isP0Request(db: Db, ownerId: string, ...texts: (string | undefined)[]): boolean {
  const codes = texts.flatMap((t) => t?.match(CODE) ?? []).map((c) => c.toLowerCase().replace(/-/g, ''))
  if (!codes.length) return false // nothing cited: the board isn't read
  if (flowIsOn(db)) return citesUrgent(db, ownerId, codes)
  return db.tasks(ownerId).some((t) => t.state !== 'done' && !t.doneAt && !t.suggestedBy && codes.some((c) => t.id.replace(/-/g, '').startsWith(c)) && urgent(db, t))
}

// Urgent by itself, or on a card a person marked urgent.
const urgent = (db: Db, t: Task): boolean => {
  const card = t.cardId ? db.board.card(t.cardId) : undefined
  return priorityOf(t, card?.archivedAt ? undefined : card) === 0
}

// A request as it stands: what it asks now, what first asked it (a reopening replaces `text`) and what was
// added to it since.
export function isP0Delegation(db: Db, d: Delegation): boolean {
  return isP0Request(db, boardOf(db, d.requestedBy, d.from), d.text, db.message(d.rootId)?.text, ...askerMessages(db, d).map((m) => m.text))
}

// What the board sent by itself (a task to start, a clock that ran out, a nudge, a delivery to check): no person is
// waiting for that answer, so it isn't urgent. What a person pressed on the board has no such origin, or says so (`by`).
export const fromBoard = (m: Message | undefined): boolean => m?.author.kind === 'person' && m.origin === 'board' && m.board?.by !== 'person'

export function isP0BoardWork(db: Db, m: Message | undefined): boolean {
  if (m?.board?.cardId && fromBoard(m) && flowIsOn(db)) return isUrgentCard(db, m.board.cardId)
  const t = fromBoard(m) && m?.board?.taskId ? db.task(m.board.taskId) : undefined
  return !!t && t.state !== 'done' && urgent(db, t)
}

// Why one more request can't be opened, with `open` already open; undefined when it can. `texts`: what the
// new one asks (and, reopening one, what that one asked before).
export function openLimitRefusal(db: Db, open: number, personId: string, fromId: string, ...texts: (string | undefined)[]): string | undefined {
  if (open < MAX_OPEN_DELEGATIONS) return undefined
  const p0 = isP0Request(db, boardOf(db, personId, fromId), ...texts)
  const max = MAX_OPEN_DELEGATIONS + (p0 ? P0_EXTRA_DELEGATIONS : 0)
  if (open < max) return undefined
  return L(flowIsOn(db) ? 'core.flow.urgent.openLimit' : 'core.runs.youAlreadyHaveMaxopendelegations', { maxOpenDelegations: open, canUseP0: open < MAX_OPEN_DELEGATIONS + P0_EXTRA_DELEGATIONS, p0Extra: MAX_OPEN_DELEGATIONS + P0_EXTRA_DELEGATIONS - open })
}
