// The ignore rules of each WhatsApp number, and the messages they caught, in the feature's own database
// (whatsapp.db, see store.ts). A rule keeps a text (as typed), how it is compared and which conversation it
// covers; a message a rule caught is still stored, marked with that rule's id in `messages.ignored_by`.
// The comparison itself lives in src/shared/whatsapp-ignore.ts, shared with the screen.
import type { DatabaseSync } from 'node:sqlite'
import { tidyName } from '../../shared/whatsapp'
import { IGNORED_KEEP_MS, type IgnoreBy, type IgnoreMode, type WhatsAppIgnoreRule, type WhatsAppIgnored } from '../../shared/whatsapp-ignore'

type Row = Record<string, string | number | null>
type Param = string | number | null

const text = (v: string | number | null | undefined): string => (v === null || v === undefined ? '' : String(v))
const num = (v: string | number | null | undefined): number | undefined => (typeof v === 'number' ? v : undefined)

export const IGNORED_LISTED = 200

// What a person or an agent may ask of the list of ignored messages.
export interface IgnoredQuery {
  ruleId?: string
  chat?: string
  chats?: readonly string[] // only these conversations
  since?: number
  limit?: number
}

function byOf(raw: string): IgnoreBy {
  try {
    const b = JSON.parse(raw) as Partial<IgnoreBy> | null
    if (b?.kind === 'agent' && typeof b.id === 'string') return { kind: 'agent', id: b.id }
    if (b?.kind === 'person') return { kind: 'person', ...(typeof b.id === 'string' ? { id: b.id } : {}) }
  } catch {
    // an unreadable row reads as a person's
  }
  return { kind: 'person' }
}

export class IgnoreStore {
  constructor(private db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ignore_rules (id TEXT PRIMARY KEY, number_id TEXT NOT NULL, chat TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL, "by" TEXT NOT NULL, "on" INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 0, last_hit_at INTEGER);
      CREATE INDEX IF NOT EXISTS ignore_rules_by_number ON ignore_rules (number_id, created_at);
    `)
    // The mark of a message older than the keeping time is dropped: it can no longer be handed to an agent from the list.
    this.db.prepare('UPDATE messages SET ignored_by = NULL WHERE ignored_by IS NOT NULL AND at < ?').run(Date.now() - IGNORED_KEEP_MS)
  }

  private all(sql: string, ...p: Param[]): Row[] {
    return this.db.prepare(sql).all(...p) as unknown as Row[]
  }

  private run(sql: string, ...p: Param[]): number {
    return Number(this.db.prepare(sql).run(...p).changes)
  }

  private ruleOf(r: Row): WhatsAppIgnoreRule {
    const last = num(r['last_hit_at'])
    return {
      id: text(r['id']),
      numberId: text(r['number_id']),
      chat: text(r['chat']),
      text: text(r['text']),
      mode: r['mode'] === 'is' ? 'is' : 'has',
      by: byOf(text(r['by'])),
      on: r['on'] === 1,
      createdAt: num(r['created_at']) ?? 0,
      hits: num(r['hits']) ?? 0,
      ...(last !== undefined ? { lastHitAt: last } : {})
    }
  }

  // Newest first.
  rules(numberId: string): WhatsAppIgnoreRule[] {
    return this.all('SELECT * FROM ignore_rules WHERE number_id = ? ORDER BY created_at DESC, rowid DESC', numberId).map((r) => this.ruleOf(r))
  }

  rule(numberId: string, id: string): WhatsAppIgnoreRule | undefined {
    const r = this.all('SELECT * FROM ignore_rules WHERE number_id = ? AND id = ?', numberId, id)[0]
    return r ? this.ruleOf(r) : undefined
  }

  addRule(r: WhatsAppIgnoreRule): void {
    this.run('INSERT INTO ignore_rules (id, number_id, chat, text, mode, "by", "on", created_at, hits, last_hit_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', r.id, r.numberId, r.chat, r.text, r.mode, JSON.stringify(r.by), r.on ? 1 : 0, r.createdAt, r.hits, r.lastHitAt ?? null)
  }

  // False when the number has no such rule.
  setRule(numberId: string, id: string, on: boolean): boolean {
    return this.run('UPDATE ignore_rules SET "on" = ? WHERE number_id = ? AND id = ?', on ? 1 : 0, numberId, id) > 0
  }

  // The messages it caught keep their mark: the list still shows them (without the rule's words).
  removeRule(numberId: string, id: string): boolean {
    return this.run('DELETE FROM ignore_rules WHERE number_id = ? AND id = ?', numberId, id) > 0
  }

  hit(ruleId: string, at: number): void {
    this.run('UPDATE ignore_rules SET hits = hits + 1, last_hit_at = ? WHERE id = ?', at, ruleId)
  }

  markIgnored(numberId: string, chat: string, id: string, ruleId: string): void {
    this.run('UPDATE messages SET ignored_by = ? WHERE number_id = ? AND chat = ? AND id = ?', ruleId, numberId, chat, id)
  }

  // Handed to an agent after all (or no longer a thing to list): the mark goes. Returns how many were marked.
  unmark(numberId: string, chat: string, ids: readonly string[]): number {
    let n = 0
    for (const id of ids) n += this.run('UPDATE messages SET ignored_by = NULL WHERE number_id = ? AND chat = ? AND id = ? AND ignored_by IS NOT NULL', numberId, chat, id)
    return n
  }

  // The ignored messages, newest first: a rule that was removed since leaves the message listed with no rule words.
  ignored(numberId: string, q: IgnoredQuery = {}): WhatsAppIgnored[] {
    const where = ['m.number_id = ?', 'm.ignored_by IS NOT NULL']
    const p: Param[] = [numberId]
    if (q.ruleId) (where.push('m.ignored_by = ?'), p.push(q.ruleId))
    if (q.chat) (where.push('m.chat = ?'), p.push(q.chat))
    where.push('m.at >= ?')
    p.push(Date.now() - IGNORED_KEEP_MS) // the mark of an older message is gone (see the constructor)
    if (q.since !== undefined) (where.push('m.at >= ?'), p.push(q.since))
    if (q.chats) {
      if (!q.chats.length) return []
      where.push(`m.chat IN (${q.chats.map(() => '?').join(', ')})`)
      p.push(...q.chats)
    }
    p.push(Math.max(1, Math.min(IGNORED_LISTED, q.limit ?? IGNORED_LISTED)))
    const rows = this.all(
      `SELECT m.id, m.chat, m.text, m.at, m.sender, m.ignored_by, c.name AS chat_name, c.phone AS chat_phone, r.text AS rule_text, r.mode AS rule_mode
       FROM messages m
       LEFT JOIN chats c ON c.number_id = m.number_id AND c.id = m.chat
       LEFT JOIN ignore_rules r ON r.id = m.ignored_by
       WHERE ${where.join(' AND ')} ORDER BY m.at DESC, m.rowid DESC LIMIT ?`,
      ...p
    )
    return rows.map((r) => {
      const mode: IgnoreMode = r['rule_mode'] === 'is' ? 'is' : 'has'
      return {
        id: text(r['id']),
        chat: text(r['chat']),
        chatName: tidyName(text(r['chat_name'])) || text(r['chat_phone']) || text(r['chat']).split('@')[0] || text(r['chat']),
        text: text(r['text']),
        at: num(r['at']) ?? 0,
        ...(r['sender'] ? { senderName: text(r['sender']) } : {}),
        ruleId: text(r['ignored_by']),
        ruleText: text(r['rule_text']),
        ruleMode: mode
      }
    })
  }
}
