// What each card has spent: the card a reply's tokens belong to, kept on its receipt (receipts.card_id).
import type { Message } from '../../shared/types'
import type { Db } from '../db'
import { aboutCard, workOfMessage } from './engine-live'

const HOPS = 16 // requests handed on from requests

// The card of a message: its work's (ended ones too) or the one the board said it about; else that of whoever asked for
// what it does, up the requests.
function climb(db: Db, m: Message, seen: Set<string>): string | undefined {
  if (seen.has(m.id) || seen.size >= HOPS) return undefined
  seen.add(m.id)
  const own = workOfMessage(db, m)?.cardId ?? aboutCard(db, m)
  if (own) return own
  // As the runner tells it: what the reply was started for, else the request whose thread it is in.
  const requests = [
    m.run?.handed ? db.delegation(m.run.handed) : undefined,
    m.threadId ? db.delegationAt(m.threadId) : undefined,
    m.run?.replyTo ? db.delegationAt(m.run.replyTo) : undefined,
    m.run?.delegation ? db.delegation(m.run.delegation.id) : undefined
  ]
  for (const d of requests) {
    if (!d) continue
    const asked = db.message(d.originMessageId)
    let card = asked && climb(db, asked, seen)
    // The asking reply was put away: the thread it asked from is still there.
    if (!card && d.originThreadId) {
      const root = db.message(d.originThreadId)
      card = db.flow.workByMessage(d.originThreadId)?.cardId ?? (root && climb(db, root, seen))
    }
    if (card) return card
  }
  return undefined
}

// Never in the way of the reply being saved.
export function cardOfReply(db: Db, m: Message): string | undefined {
  try {
    return climb(db, m, new Set())
  } catch (e) {
    console.error('[flow] spent', e)
    return undefined
  }
}

const BATCH = 50
const SLICE = 15 // ms of work at a time: on a slow disk a single message may take that long to read
const PAUSE = 100 // ms between slices, so the app goes on answering

// Once: the receipts saved since the board came over, before they carried their card. Only the agent's own reply, as the
// runner marks them. A start over marks the same again.
export function backfillSpent(db: Db): void {
  let since: number | undefined
  let after = 0
  const step = (): void => {
    try {
      const rows = db.flow.unmarkedReceipts(since!, after, BATCH)
      if (!rows.length) return db.flow.spentFilled(since!)
      const until = Date.now() + SLICE
      db.tx(() => {
        for (const r of rows) {
          if (Date.now() > until) break
          after = r.id
          const m = db.message(r.messageId)
          const card = m?.run && m.author.kind === 'agent' && m.author.id === r.agentId ? cardOfReply(db, m) : undefined
          if (card) db.flow.markReceipt(r.id, card)
        }
      })
      setTimeout(step, PAUSE).unref()
    } catch (e) {
      console.error('[flow] spent backfill', e) // not marked done: the next start goes over it again
    }
  }
  try {
    since = db.flow.migratedAt()
    if (since !== undefined && db.flow.spentFilledSince() !== since) setTimeout(step, PAUSE).unref()
  } catch (e) {
    console.error('[flow] spent backfill', e)
  }
}
