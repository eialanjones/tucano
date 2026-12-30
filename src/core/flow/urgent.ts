// Which cards of the new board go first in the queue of replies (request-priority.ts), read as the old board's P0 tasks
// were: open, urgent and asked for by someone, not only suggested by an agent.
import { canSee, isSettled } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard } from '../../shared/flow/types'
import { flowOn, type Settings } from '../../shared/types'
import type { Db } from '../db'
import { personRole } from './world'

// Read from the database: the queue asks with nothing else at hand.
export const flowIsOn = (db: Db): boolean => flowOn(db.getSettings({ paused: false } as Settings))

const goesFirst = (b: FlowBoard, c: FlowCard): boolean => !!c.urgent && !c.suggestedBy && !c.doneAt && !isSettled(b, c)

// Whether one of these codes (the start of an id, no dashes) is of such a card, or of a subtask of one, on a board this
// person sees. A card the old board's loose task became keeps "t-" before the task's id.
export function citesUrgent(db: Db, personId: string, codes: string[]): boolean {
  return db.flow.boards().some((b) => canSee(personRole(db, b, personId)) && codes.some((code) =>
    [...db.flow.cardsByCode(b.id, code), ...db.flow.cardsByCode(b.id, `t${code}`), ...db.flow.cardsByStepCode(b.id, code)].some((c) => goesFirst(b, c))))
}

export function isUrgentCard(db: Db, cardId: string): boolean {
  const card = db.flow.card(cardId)
  const board = card && db.flow.board(card.boardId)
  return !!board && !board.archivedAt && goesFirst(board, card)
}
