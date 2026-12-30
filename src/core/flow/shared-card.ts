// Whether a reply or a message is work on a card that someone other than who asked for it has changed: what it does then
// uses only what is the team's. Read-only, and read again at each call: a card can be changed in the middle of a reply.
import type { Db } from '../db'

const LEVELS = 16 // requests inside requests, as far as the runner follows them (Runner.chainOf)

// The card is the one of the thread it is in, or of what set it off; for work a colleague handed on, the one of the
// reply that asked, and so on up.
export function sharedCard(db: Db, messageId: string): boolean {
  let at = db.message(messageId)
  for (let n = 0; at && n < LEVELS; n++) {
    for (const id of new Set([at.id, at.threadId, at.run?.replyTo, at.run?.job])) {
      // With no session: what the board said about a card to someone who isn't on it (the head of an area).
      const cardId = id && (db.flow.workByMessage(id)?.cardId ?? db.message(id)?.board?.cardId)
      if (cardId && db.flow.card(cardId)?.shared) return true
    }
    // The request itself first: one made inside a thread that was already there didn't open it.
    const asked = at.run?.handed ? db.delegation(at.run.handed) : at.threadId ? db.delegationAt(at.threadId) : undefined
    at = asked && (db.message(asked.originMessageId) ?? (asked.originThreadId ? db.message(asked.originThreadId) : undefined))
  }
  return false
}
