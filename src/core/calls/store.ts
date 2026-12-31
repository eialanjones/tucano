// The calls' table, in the numbers' own database (whatsapp.db). The columns are the ones an earlier build
// already made there (November, calls on Meta's official API), so nothing is migrated or dropped;
// `calls_pending` marks the ended calls whose summary is still being waited for.
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { L } from '../../shared/lang'
import type { CallState, CallToConfirm, CallTurn } from '../../shared/calls'

export interface CallRow {
  id: string
  numberId: string
  chat: string
  agentId: string
  conversationId?: string
  direction: 'in' | 'out'
  state: CallState
  startedAt: number
  seconds: number
  summary?: string
  agreed: string[]
  done?: string[] // what was changed during the call
  toConfirm?: CallToConfirm[]
  turns: CallTurn[]
  messageId?: string
  note?: string
  reason?: string // why the agent called (direction 'out')
}

export interface Pending {
  id: string
  until: number // when waiting for the summary is given up
}

type Raw = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

// Whether the calls' table holds a call still live, or a summary still waited for. Read only: at start this is the
// only thing taken from whatsapp.db when calls are off, so a workspace that never took a call is not written to.
export function callsWaiting(dir: string): boolean {
  const file = join(dir, 'whatsapp.db')
  if (!existsSync(file)) return false
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 3000')
    const names = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('calls', 'calls_pending')").all() as Raw[]).map((r) => str(r['name'])))
    if (!names.has('calls')) return false
    if (db.prepare("SELECT 1 AS x FROM calls WHERE state IN ('live', 'ringing') LIMIT 1").get()) return true
    return names.has('calls_pending') && !!db.prepare('SELECT 1 AS x FROM calls_pending LIMIT 1').get()
  } finally {
    db.close()
  }
}
const list = <T>(v: unknown): T[] => {
  try {
    const x = JSON.parse(str(v)) as unknown
    return Array.isArray(x) ? (x as T[]) : []
  } catch {
    return []
  }
}

const rowOf = (r: Raw): CallRow => ({
  id: str(r['id']),
  numberId: str(r['number_id']),
  chat: str(r['chat']),
  agentId: str(r['agent_id']),
  ...(r['conversation_id'] ? { conversationId: str(r['conversation_id']) } : {}),
  direction: r['direction'] === 'out' ? 'out' : 'in',
  state: (['ringing', 'live', 'done', 'missed', 'failed'] as const).find((s) => s === r['state']) ?? 'failed',
  startedAt: Number(r['started_at']) || 0,
  seconds: Number(r['seconds']) || 0,
  ...(r['summary'] ? { summary: str(r['summary']) } : {}),
  agreed: list<string>(r['agreed']).filter((x) => typeof x === 'string'),
  ...(r['done'] ? { done: list<string>(r['done']).filter((x) => typeof x === 'string') } : {}),
  ...(r['to_confirm'] ? { toConfirm: list<CallToConfirm>(r['to_confirm']).filter((x) => x && typeof x.summary === 'string') } : {}),
  turns: list<CallTurn>(r['turns']).filter((t) => t && typeof t.text === 'string'),
  ...(r['message_id'] ? { messageId: str(r['message_id']) } : {}),
  ...(r['note'] ? { note: str(r['note']) } : {}),
  ...(r['reason'] ? { reason: str(r['reason']) } : {})
})

export class CallStore {
  private db?: DatabaseSync

  constructor(private dir: string) {}

  // Opened at the first use (a call, or a screen asking about calls), and its tables made then: at start only
  // callsWaiting looks, read only.
  private open(): DatabaseSync {
    if (this.db) return this.db
    const db = new DatabaseSync(join(this.dir, 'whatsapp.db'))
    db.exec('PRAGMA busy_timeout = 3000')
    db.exec(`
      CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, number_id TEXT NOT NULL, chat TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT, direction TEXT NOT NULL, state TEXT NOT NULL, started_at INTEGER NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, summary TEXT, agreed TEXT, turns TEXT, message_id TEXT, note TEXT);
      CREATE INDEX IF NOT EXISTS calls_by_number ON calls (number_id, started_at);
      CREATE TABLE IF NOT EXISTS calls_pending (id TEXT PRIMARY KEY, until INTEGER NOT NULL);
    `)
    const columns = new Set((db.prepare('PRAGMA table_info(calls)').all() as Raw[]).map((c) => str(c['name'])))
    for (const c of ['done', 'to_confirm', 'reason']) if (!columns.has(c)) db.exec(`ALTER TABLE calls ADD COLUMN ${c} TEXT`)
    return (this.db = db)
  }

  close(): void {
    this.db?.close()
    this.db = undefined
  }

  put(c: CallRow): void {
    this.open()
      .prepare('INSERT OR REPLACE INTO calls (id, number_id, chat, agent_id, conversation_id, direction, state, started_at, seconds, summary, agreed, turns, message_id, note, done, to_confirm, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, c.numberId, c.chat, c.agentId, c.conversationId ?? null, c.direction, c.state, c.startedAt, Math.max(0, Math.round(c.seconds)), c.summary ?? null, JSON.stringify(c.agreed), JSON.stringify(c.turns), c.messageId ?? null, c.note ?? null, c.done?.length ? JSON.stringify(c.done) : null, c.toConfirm?.length ? JSON.stringify(c.toConfirm) : null, c.reason ?? null)
  }

  call(id: string): CallRow | undefined {
    const r = this.open().prepare('SELECT * FROM calls WHERE id = ?').get(id) as Raw | undefined
    return r ? rowOf(r) : undefined
  }

  // The calls still on, ringing ones included.
  live(): CallRow[] {
    return (this.open().prepare("SELECT * FROM calls WHERE state IN ('live', 'ringing')").all() as Raw[]).map(rowOf)
  }

  // Whether a call to this person already came to nothing since `since`, after `contactAt` (their last message or the
  // ask) and after their latest call to us: one missed, one picked up where they never spoke, or two failed. A call cut
  // off by a restart or a pause is no attempt, so it isn't counted.
  tried(numberId: string, chat: string, since: number, contactAt: number): boolean {
    const db = this.open()
    const inAt = Number((db.prepare("SELECT COALESCE(MAX(started_at), 0) AS t FROM calls WHERE number_id = ? AND chat = ? AND direction = 'in'").get(numberId, chat) as Raw)['t']) || 0
    const rows = db.prepare("SELECT state, turns, note FROM calls WHERE number_id = ? AND chat = ? AND direction = 'out' AND started_at >= ? AND started_at > ? AND started_at > ?").all(numberId, chat, since, contactAt, inAt) as Raw[]
    const interrupted = L('core.calls.note.interrupted')
    let failed = 0
    for (const r of rows) {
      if (r['state'] === 'missed') return true
      if (r['state'] === 'done' && !list<CallTurn>(r['turns']).some((t) => t.who === 'person')) return true
      if (r['state'] === 'failed' && str(r['note']) !== interrupted) failed++
    }
    return failed >= 2
  }

  secondsSince(numberId: string, since: number): number {
    const r = this.open().prepare('SELECT COALESCE(SUM(seconds), 0) AS s FROM calls WHERE number_id = ? AND started_at >= ?').get(numberId, since) as Raw
    return Number(r['s']) || 0
  }

  await(p: Pending): void {
    this.open().prepare('INSERT OR REPLACE INTO calls_pending (id, until) VALUES (?, ?)').run(p.id, p.until)
  }

  settled(id: string): void {
    this.open().prepare('DELETE FROM calls_pending WHERE id = ?').run(id)
  }

  pending(): Pending[] {
    return (this.open().prepare('SELECT * FROM calls_pending').all() as Raw[]).map((r) => ({ id: str(r['id']), until: Number(r['until']) || 0 }))
  }

  removeNumber(numberId: string): void {
    this.open().prepare('DELETE FROM calls_pending WHERE id IN (SELECT id FROM calls WHERE number_id = ?)').run(numberId)
    this.open().prepare('DELETE FROM calls WHERE number_id = ?').run(numberId)
  }
}
