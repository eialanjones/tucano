// What a person asked from the watch (watch_asks): kept a day, so the watch can show "working" and the DONE
// push can say which ask it answers. Rows in, rows out: who may read what is checked by the caller (watch-asks.ts).
import type { DatabaseSync } from 'node:sqlite'

export const ASK_KEEP_MS = 24 * 60 * 60 * 1000
export const ASK_STOPPED_MS = 10 * 60 * 1000 // a stopped ask stays on the watch this long
const TEXT_MAX = 500

export interface AskRow {
  messageId: string
  personId: string
  conversationId: string
  agentId: string | null
  text: string // as said; the watch gets it cut (watch-asks.ts)
  at: number
  replyId: string | null
  closedAt: number | null
}

type Row = Record<string, unknown>

const toRow = (r: Row): AskRow => ({
  messageId: String(r['message_id']),
  personId: String(r['person_id']),
  conversationId: String(r['conversation_id']),
  agentId: typeof r['agent_id'] === 'string' ? r['agent_id'] : null,
  text: String(r['text']),
  at: Number(r['at']),
  replyId: typeof r['reply_id'] === 'string' ? r['reply_id'] : null,
  closedAt: r['closed_at'] === null || r['closed_at'] === undefined ? null : Number(r['closed_at'])
})

export function keepAsk(db: DatabaseSync, a: { messageId: string; personId: string; conversationId: string; agentId: string | null; text: string }, now: number): void {
  db.prepare('INSERT OR IGNORE INTO watch_asks (message_id, person_id, conversation_id, agent_id, text, at) VALUES (?, ?, ?, ?, ?, ?)').run(a.messageId, a.personId, a.conversationId, a.agentId, a.text.slice(0, TEXT_MAX), now)
  db.prepare('DELETE FROM watch_asks WHERE at < ?').run(now - ASK_KEEP_MS)
}

export function askOf(db: DatabaseSync, messageId: string): AskRow | undefined {
  const r = db.prepare('SELECT * FROM watch_asks WHERE message_id = ?').get(messageId) as Row | undefined
  return r ? toRow(r) : undefined
}

// Still working; or finished with its reply still unread by that person; or stopped in the last 10 min. Newest first.
export function openAsks(db: DatabaseSync, personId: string, now: number, limit = 5): AskRow[] {
  const rows = db
    .prepare(
      `SELECT a.* FROM watch_asks a WHERE a.person_id = ? AND a.at >= ? AND (
         a.closed_at IS NULL
         OR (a.reply_id IS NOT NULL AND EXISTS (SELECT 1 FROM reply_inbox r WHERE r.person_id = a.person_id AND r.message_id = a.reply_id AND r.read_at IS NULL))
         OR (a.reply_id IS NULL AND a.closed_at >= ?)
       ) ORDER BY a.at DESC LIMIT ?`
    )
    .all(personId, now - ASK_KEEP_MS, now - ASK_STOPPED_MS, limit) as Row[]
  return rows.map(toRow)
}

// Closes an ask once: with the reply that answered it, or null when the work stopped. A stopped one can still be closed by a reply.
export function closeAsk(db: DatabaseSync, messageId: string, replyId: string | null, now: number): void {
  db.prepare('UPDATE watch_asks SET reply_id = ?, closed_at = ? WHERE message_id = ? AND (closed_at IS NULL OR (reply_id IS NULL AND ? IS NOT NULL))').run(replyId, now, messageId, replyId)
}

// The newest open ask of this person in this conversation, from the last day.
export function openAskIn(db: DatabaseSync, personId: string, conversationId: string, now: number): AskRow | undefined {
  const r = db.prepare('SELECT * FROM watch_asks WHERE person_id = ? AND conversation_id = ? AND closed_at IS NULL AND at >= ? ORDER BY at DESC LIMIT 1').get(personId, conversationId, now - ASK_KEEP_MS) as Row | undefined
  return r ? toRow(r) : undefined
}
