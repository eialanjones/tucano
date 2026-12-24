// Cards being put together (src/core/card-drafts.ts), one per person. Rows in, rows out: whose they are is checked by the caller.
import type { DatabaseSync } from 'node:sqlite'
import type { CardDraft, CardDraftState, DraftFile, DraftSaid } from '../shared/cards'

// Made by the reconciliation pass (freshSchema in db.ts), not by a numbered migration: a new file and an old one get it alike.
export const CARD_DRAFTS_TABLE = `
  CREATE TABLE IF NOT EXISTS card_drafts (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL,
    helper TEXT,
    card TEXT,
    files TEXT NOT NULL,
    said TEXT NOT NULL,
    stand TEXT,
    error TEXT,
    conversation_id TEXT,
    thread_id TEXT,
    updated_at INTEGER NOT NULL
  );
`

// `ext`: the file's extension, from the ones Documentos takes; the person's own name for it is never part of a path.
// `sentIn`: the helper's thread it was already sent in (card-helper.ts), so it goes there once.
export type StoredFile = DraftFile & { ext?: string; sentIn?: string }
export type Draft = Omit<CardDraftState, 'files'> & { owner: string; files: StoredFile[] }

type Row = Record<string, unknown>
const parse = <T>(v: unknown, none: T): T => {
  try {
    return typeof v === 'string' && v ? (JSON.parse(v) as T) : none
  } catch {
    return none
  }
}
const toDraft = (r: Row): Draft => {
  const card = parse<CardDraft | undefined>(r['card'], undefined)
  return {
    id: String(r['id']),
    owner: String(r['owner']),
    text: String(r['text']),
    ...(r['helper'] ? { helper: String(r['helper']) } : {}),
    ...(card ? { card } : {}),
    files: parse<StoredFile[]>(r['files'], []),
    said: parse<DraftSaid[]>(r['said'], []),
    ...(r['stand'] ? { stand: String(r['stand']) as NonNullable<Draft['stand']> } : {}),
    ...(r['error'] ? { error: String(r['error']) } : {}),
    ...(r['conversation_id'] ? { conversationId: String(r['conversation_id']) } : {}),
    ...(r['thread_id'] ? { threadId: String(r['thread_id']) } : {}),
    updatedAt: Number(r['updated_at'])
  }
}

export function cardDraftStore(db: DatabaseSync) {
  const one = (column: 'id' | 'owner' | 'thread_id', v: string): Draft | undefined => {
    const r = db.prepare(`SELECT * FROM card_drafts WHERE ${column} = ?`).get(v) as Row | undefined
    return r && toDraft(r)
  }
  return {
    of: (owner: string): Draft | undefined => one('owner', owner),
    byId: (id: string): Draft | undefined => one('id', id),
    byThread: (threadId: string): Draft | undefined => one('thread_id', threadId),
    working: (): Draft[] => (db.prepare("SELECT * FROM card_drafts WHERE stand = 'working' AND helper IS NOT NULL").all() as Row[]).map(toDraft),
    save(d: Draft): void {
      db.prepare(
        `INSERT INTO card_drafts (id, owner, text, helper, card, files, said, stand, error, conversation_id, thread_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET text = excluded.text, helper = excluded.helper, card = excluded.card, files = excluded.files, said = excluded.said, stand = excluded.stand,
           error = excluded.error, conversation_id = excluded.conversation_id, thread_id = excluded.thread_id, updated_at = excluded.updated_at`
      ).run(d.id, d.owner, d.text, d.helper ?? null, d.card ? JSON.stringify(d.card) : null, JSON.stringify(d.files), JSON.stringify(d.said), d.stand ?? null, d.error ?? null, d.conversationId ?? null, d.threadId ?? null, d.updatedAt)
    },
    remove(id: string): void {
      db.prepare('DELETE FROM card_drafts WHERE id = ?').run(id)
    },
    ids: (): string[] => (db.prepare('SELECT id FROM card_drafts').all() as Row[]).map((r) => String(r['id'])),
    olderThan: (at: number): Draft[] => (db.prepare('SELECT * FROM card_drafts WHERE updated_at < ?').all(at) as Row[]).map(toDraft)
  }
}
