// The attention system's storage: each person's notification settings (people.attention), a device's own
// overrides (person_keys.attention) and the notice log (notice_log) that says what was decided for whom and
// why. Rows in, rows out: who may read what is checked by the caller (attention.ts). Db (db.ts) hands its
// handle to these. JSON columns are always TEXT.
import type { DatabaseSync } from 'node:sqlite'
import { NEEDS_YOU_TYPES, NOTICE_TYPES, cleanAttentionPrefs, type AttentionPrefs, type Channel, type DeviceAttention, type Level, type NoticeRow, type NoticeType, type Origin, type Reason } from '../shared/attention'
import type { NotifyMeta } from '../shared/watch'

type Row = Record<string, unknown>

const NEEDS_SQL = NEEDS_YOU_TYPES.map((t) => `'${t}'`).join(', ')
const parse = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === 'string' && v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const optNum = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v))

const toNotice = (r: Row): NoticeRow => ({
  id: String(r['id']),
  personId: String(r['person_id']),
  at: Number(r['at']),
  type: String(r['type']) as NoticeType,
  origin: String(r['origin']) as Origin,
  ...(optStr(r['agent_id']) ? { agentId: optStr(r['agent_id'])! } : {}),
  ...(optStr(r['conversation_id']) ? { conversationId: optStr(r['conversation_id'])! } : {}),
  ...(optStr(r['thread_id']) ? { threadId: optStr(r['thread_id'])! } : {}),
  title: String(r['title']),
  body: String(r['body']),
  ...(optStr(r['key']) ? { key: optStr(r['key'])! } : {}),
  level: String(r['level']) as Level,
  reasons: parse<Reason[]>(r['reasons'], []),
  inputs: parse<NoticeRow['inputs']>(r['inputs'], {}),
  channels: parse<Channel[]>(r['channels'], []),
  ...(r['meta'] ? { meta: parse<NotifyMeta>(r['meta'], {}) } : {}),
  ...(optNum(r['hold_until']) !== undefined ? { holdUntil: optNum(r['hold_until'])! } : {}),
  batch: Number(r['batch']) === 1,
  ...(optNum(r['sent_at']) !== undefined ? { sentAt: optNum(r['sent_at'])! } : {}),
  escalated: Number(r['escalated']) === 1,
  ...(optNum(r['acted_at']) !== undefined ? { actedAt: optNum(r['acted_at'])! } : {}),
  ...(optNum(r['read_at']) !== undefined ? { readAt: optNum(r['read_at'])! } : {})
})
const rows = (db: DatabaseSync, sql: string, ...args: (string | number)[]): NoticeRow[] => (db.prepare(sql).all(...args) as Row[]).map(toNotice)

// ---------- settings ----------

export function attentionPrefs(db: DatabaseSync, personId: string): AttentionPrefs | undefined {
  const r = db.prepare('SELECT attention FROM people WHERE id = ?').get(personId) as Row | undefined
  if (!r || typeof r['attention'] !== 'string' || !r['attention']) return undefined
  return cleanAttentionPrefs(parse<unknown>(r['attention'], undefined))
}

export function setAttentionPrefs(db: DatabaseSync, personId: string, prefs: AttentionPrefs): void {
  db.prepare('UPDATE people SET attention = ? WHERE id = ?').run(JSON.stringify(prefs), personId)
}

export function deviceAttention(db: DatabaseSync, hash: string): DeviceAttention | undefined {
  const r = db.prepare('SELECT attention FROM person_keys WHERE hash = ?').get(hash) as Row | undefined
  const o = r ? parse<Record<string, unknown> | undefined>(r['attention'], undefined) : undefined
  if (!o || typeof o !== 'object') return undefined
  return {
    ...(typeof o['phone'] === 'boolean' ? { phone: o['phone'] } : {}),
    ...(typeof o['watch'] === 'boolean' ? { watch: o['watch'] } : {}),
    ...(o['max'] === 'call' || o['max'] === 'quiet' ? { max: o['max'] } : {})
  }
}

export function setDeviceAttention(db: DatabaseSync, hash: string, v: DeviceAttention | null): void {
  db.prepare('UPDATE person_keys SET attention = ? WHERE hash = ?').run(v ? JSON.stringify(v) : null, hash)
}

// ---------- the notice log ----------

// False when this person already has a notice with the same key (the unique index): it is not logged twice.
export function logNotice(db: DatabaseSync, n: NoticeRow): boolean {
  const r = db
    .prepare(
      `INSERT OR IGNORE INTO notice_log (id, person_id, at, type, origin, agent_id, conversation_id, thread_id, title, body, key, level, reasons, inputs, channels, meta, hold_until, batch, sent_at, escalated, acted_at, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      n.id, n.personId, n.at, n.type, n.origin, n.agentId ?? null, n.conversationId ?? null, n.threadId ?? null, n.title, n.body, n.key ?? null,
      n.level, JSON.stringify(n.reasons), JSON.stringify(n.inputs), JSON.stringify(n.channels), n.meta ? JSON.stringify(n.meta) : null,
      n.holdUntil ?? null, n.batch ? 1 : 0, n.sentAt ?? null, n.escalated ? 1 : 0, n.actedAt ?? null, n.readAt ?? null
    )
  return Number(r.changes) > 0
}

export function notice(db: DatabaseSync, id: string): NoticeRow | undefined {
  return rows(db, 'SELECT * FROM notice_log WHERE id = ?', id)[0]
}

export function noticesFor(db: DatabaseSync, personId: string, o: { before?: number; limit: number }): NoticeRow[] {
  return o.before === undefined
    ? rows(db, 'SELECT * FROM notice_log WHERE person_id = ? ORDER BY at DESC, id DESC LIMIT ?', personId, o.limit)
    : rows(db, 'SELECT * FROM notice_log WHERE person_id = ? AND at < ? ORDER BY at DESC, id DESC LIMIT ?', personId, o.before, o.limit)
}

export function noticeSent(db: DatabaseSync, id: string, channels: Channel[], at: number): void {
  db.prepare('UPDATE notice_log SET sent_at = ?, channels = ? WHERE id = ?').run(at, JSON.stringify(channels), id)
}

// The person did what the notice asked (by its key, or its id). Its nudges go with it: the ':again' row and the
// ':cover' row (whoever holds it) are done too.
export function noticeActed(db: DatabaseSync, personId: string, keyOrId: string, at: number): void {
  db.prepare('UPDATE notice_log SET acted_at = ? WHERE person_id = ? AND (key = ? OR id = ?) AND acted_at IS NULL').run(at, personId, keyOrId, keyOrId)
  db.prepare('UPDATE notice_log SET acted_at = ? WHERE key IN (?, ?) AND acted_at IS NULL').run(at, `${keyOrId}:again`, `${keyOrId}:cover`)
}

// "Desfazer" after dismissing: the person's rows with these keys (and their ':again' nudge) wait on them again.
// Only rows that still hold their key: an episode that already ended stays in the history.
export function noticeUnacted(db: DatabaseSync, personId: string, key: string): void {
  db.prepare('UPDATE notice_log SET acted_at = NULL WHERE person_id = ? AND key IN (?, ?) AND acted_at IS NOT NULL').run(personId, key, `${key}:again`)
}

// A keyed notice the person already acted on (with its nudges) goes before the same key comes back as a new episode:
// the unique index would keep the new one from being logged. Only acted rows: an open one is never forgotten. The
// cover's ':cover' row sits with whoever covers, so it goes whoever holds it.
export function forgetActed(db: DatabaseSync, personId: string, key: string): void {
  db.prepare('DELETE FROM notice_log WHERE acted_at IS NOT NULL AND ((person_id = ? AND key IN (?, ?)) OR key = ?)').run(personId, key, `${key}:again`, `${key}:cover`)
}

// An episode that ended (its item went away): done, and its key let go so the row stays in the history but no longer
// stands for the live item. Only an acted row that keeps its key means "the person saw it" (seenNeeds).
export function closeNotice(db: DatabaseSync, id: string, at: number): void {
  db.prepare('UPDATE notice_log SET acted_at = COALESCE(acted_at, ?), key = NULL WHERE id = ?').run(at, id)
}

// The person's rows already acted on that still hold their key: items they opened while the item is still live.
export function seenNeeds(db: DatabaseSync, personId: string): NoticeRow[] {
  return rows(db, `SELECT * FROM notice_log WHERE person_id = ? AND key IS NOT NULL AND acted_at IS NOT NULL AND type IN (${NEEDS_SQL})`, personId)
}

// The person's notice with this key (the unique index says there is at most one).
export function noticeByKey(db: DatabaseSync, personId: string, key: string): NoticeRow | undefined {
  return rows(db, 'SELECT * FROM notice_log WHERE person_id = ? AND key = ?', personId, key)[0]
}

export function noticeRead(db: DatabaseSync, id: string, at: number): void {
  db.prepare('UPDATE notice_log SET read_at = ? WHERE id = ? AND read_at IS NULL').run(at, id)
}

// The person read a conversation: its unread notices are read.
export function noticeActedByConversation(db: DatabaseSync, personId: string, conversationId: string, at: number): void {
  db.prepare('UPDATE notice_log SET read_at = ? WHERE person_id = ? AND conversation_id = ? AND read_at IS NULL').run(at, personId, conversationId)
}

// Held for presence and due; the ones that wait for a batch have their own list.
export function pendingHeld(db: DatabaseSync, now: number): NoticeRow[] {
  return rows(db, "SELECT * FROM notice_log WHERE sent_at IS NULL AND batch = 0 AND level != 'off' AND hold_until IS NOT NULL AND hold_until <= ? ORDER BY at", now)
}

export function pendingBatch(db: DatabaseSync, personId: string): NoticeRow[] {
  return rows(db, "SELECT * FROM notice_log WHERE person_id = ? AND batch = 1 AND sent_at IS NULL AND level != 'off' ORDER BY at", personId)
}

// What still waits on the person: a notice with a key, not acted on, of a kind that needs them.
export function openNeeds(db: DatabaseSync, personId: string): NoticeRow[] {
  return rows(db, `SELECT * FROM notice_log WHERE person_id = ? AND key IS NOT NULL AND acted_at IS NULL AND type IN (${NEEDS_SQL}) ORDER BY at DESC`, personId)
}

// The person's open notices whose key starts with this prefix (one task's rows, e.g. `cant:<id>:`).
export function openKeyedWith(db: DatabaseSync, personId: string, prefix: string): NoticeRow[] {
  return rows(db, 'SELECT * FROM notice_log WHERE person_id = ? AND acted_at IS NULL AND substr(key, 1, ?) = ?', personId, prefix.length, prefix)
}

export function unescalated(db: DatabaseSync, olderThanAt: number): NoticeRow[] {
  return rows(db, `SELECT * FROM notice_log WHERE key IS NOT NULL AND acted_at IS NULL AND escalated = 0 AND at < ? AND type IN (${NEEDS_SQL}) ORDER BY at`, olderThanAt)
}

export function markEscalated(db: DatabaseSync, id: string): void {
  db.prepare('UPDATE notice_log SET escalated = 1 WHERE id = ?').run(id)
}

export function noticeStats(db: DatabaseSync, personId: string, since: number): { type: NoticeType; level: Level; n: number }[] {
  const r = db.prepare('SELECT type, level, COUNT(*) AS n FROM notice_log WHERE person_id = ? AND at >= ? GROUP BY type, level').all(personId, since) as Row[]
  return r.filter((x) => (NOTICE_TYPES as readonly string[]).includes(String(x['type']))).map((x) => ({ type: String(x['type']) as NoticeType, level: String(x['level']) as Level, n: Number(x['n']) }))
}

// Every notice since, oldest first: replayed against other settings ("what if").
export function noticesSince(db: DatabaseSync, personId: string, since: number): NoticeRow[] {
  return rows(db, 'SELECT * FROM notice_log WHERE person_id = ? AND at >= ? ORDER BY at', personId, since)
}

// How many times this agent raised a hand to this person since `sinceAt`.
export function raisesToday(db: DatabaseSync, agentId: string, personId: string, sinceAt: number): number {
  // Escalations (':again', ':cover') are not new hands: they do not count against the budget.
  return Number((db.prepare("SELECT COUNT(*) AS n FROM notice_log WHERE agent_id = ? AND person_id = ? AND type = 'raised_hand' AND at >= ? AND (key IS NULL OR (key NOT LIKE '%:again' AND key NOT LIKE '%:cover'))").get(agentId, personId, sinceAt) as Row)['n'])
}

// The keys the sweep lets go of when their item ends (attention-items.ts, MANAGED): while one is held, its item is live.
const LIVE_KEY = `((${['delivery', 'suggest', 'stuck', 'goal', 'limit', 'routine', 'wait', 'task_for_me'].map((k) => `key GLOB '${k}:*'`).join(' OR ')}) AND key NOT GLOB '*:72h')`

// Old rows go; one still waiting on the person stays, and so does one they dismissed while its item is live (without
// the row it would come back to their list).
export function pruneNotices(db: DatabaseSync, before: number): number {
  const r = db.prepare(`DELETE FROM notice_log WHERE at < ? AND NOT (key IS NOT NULL AND ((acted_at IS NULL AND type IN (${NEEDS_SQL})) OR (acted_at IS NOT NULL AND ${LIVE_KEY})))`).run(before)
  return Number(r.changes)
}

// Messages that no one should be told are unread (the board's own, work that never calls): their unread
// rows and notification marks go.
export function forgetUnread(db: DatabaseSync, messageIds: string[]): void {
  for (let i = 0; i < messageIds.length; i += 200) {
    const chunk = messageIds.slice(i, i + 200)
    const marks = chunk.map(() => '?').join(', ')
    db.prepare(`DELETE FROM unread WHERE message_id IN (${marks})`).run(...chunk)
    db.prepare(`DELETE FROM message_notifications WHERE message_id IN (${marks})`).run(...chunk)
  }
}
