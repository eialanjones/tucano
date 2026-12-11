// One-time move of a cloud number's keys written by an earlier build of this fork (its WhatsApp kept them sealed in
// the `auth` table of whatsapp.db) to where the official WhatsApp keeps them: the token and the app secret in the
// app's secrets, the phone and business account ids in the number's `cloud` column, and the webhook verify token
// under its own secret (so Meta, already subscribed to this address, keeps calling it with the token it knows).
// It reads whatsapp.db on a handle of its own. The store keeps the `auth` table, so it is still there to read.
// Safe to run on every start: what is already there is never overwritten, and nothing here throws.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Cipher, Secrets } from '../secrets'

const VERIFY_TOKEN_KEY = 'whatsapp:verify-token' // as cloud-hook.ts keeps it
const keysKey = (id: string): string => `whatsapp:${id}:cloud` // as index.ts keeps a number's keys

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export async function migrateForkData(dir: string, cipher: Cipher, secrets: Pick<Secrets, 'get' | 'set' | 'getJson' | 'setJson'>): Promise<void> {
  const file = join(dir, 'whatsapp.db')
  if (!existsSync(file)) return
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(file)
    const hasTable = (name: string): boolean => db!.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
    // The fork's chats had a required `kind` that this store never writes: every new conversation failed
    // ("NOT NULL constraint failed: chats.kind"). The table is rebuilt with `kind` optional, rows kept.
    if (hasTable('chats')) {
      const kind = (db.prepare('PRAGMA table_info(chats)').all() as { name?: unknown; notnull?: unknown }[]).find((c) => c.name === 'kind')
      if (kind?.notnull === 1) {
        const cols = 'number_id, id, name, kind, size, phone, last_at, inbound_at, anchor'
        db.exec(`BEGIN; CREATE TABLE chats_new (number_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT, size INTEGER, phone TEXT, last_at INTEGER, inbound_at INTEGER, anchor TEXT, PRIMARY KEY (number_id, id)); INSERT INTO chats_new (${cols}) SELECT ${cols} FROM chats; DROP TABLE chats; ALTER TABLE chats_new RENAME TO chats; COMMIT;`)
        console.error('[whatsapp] fork migration: chats.kind is optional now')
      }
    }
    if (!hasTable('auth') || !hasTable('numbers')) return
    const sealedOf = (numberId: string, k: string): string | undefined => {
      const r = db!.prepare('SELECT v FROM auth WHERE number_id = ? AND k = ?').get(numberId, k) as { v?: unknown } | undefined
      return r ? str(r.v) || undefined : undefined
    }
    const columns = new Set((db.prepare('PRAGMA table_info(numbers)').all() as { name?: unknown }[]).map((c) => str(c.name)))
    if (!columns.has('kind')) return // a database from before official-API numbers has none to move
    if (!columns.has('cloud')) db.exec('ALTER TABLE numbers ADD COLUMN cloud TEXT')

    const rows = db.prepare("SELECT id, cloud FROM numbers WHERE kind = 'cloud'").all() as { id?: unknown; cloud?: unknown }[]
    for (const row of rows) {
      const id = str(row.id)
      try {
        const haveKeys = (await secrets.get(keysKey(id)).catch(() => 'unreadable')) !== undefined
        let haveRow = false
        try {
          const c = JSON.parse(str(row.cloud)) as { phoneId?: unknown; wabaId?: unknown } | null
          haveRow = !!c && typeof c.phoneId === 'string' && typeof c.wabaId === 'string'
        } catch {
          haveRow = false
        }
        if (haveKeys && haveRow) continue
        const sealed = sealedOf(id, 'cloud')
        if (!sealed) continue
        const old = JSON.parse(await cipher.decrypt(sealed)) as { phoneId?: unknown; wabaId?: unknown; token?: unknown; appSecret?: unknown }
        const phoneId = str(old.phoneId)
        const wabaId = str(old.wabaId)
        const token = str(old.token)
        const appSecret = str(old.appSecret)
        if (!phoneId || !wabaId || !token || !appSecret) {
          console.error(`[whatsapp] fork migration: the keys of number ${id} are incomplete, left as they were`)
          continue
        }
        if (!haveKeys) await secrets.setJson(keysKey(id), { token, appSecret })
        if (!haveRow) db.prepare('UPDATE numbers SET cloud = ? WHERE id = ?').run(JSON.stringify({ phoneId, wabaId }), id)
        console.error(`[whatsapp] fork migration: moved the keys of number ${id}`)
      } catch (e) {
        console.error(`[whatsapp] fork migration: number ${id} skipped (${e instanceof Error ? e.message : 'unknown error'})`)
      }
    }

    // The webhook verify token Meta already holds.
    try {
      const sealed = sealedOf('', 'verify_token')
      if (sealed && (await secrets.get(VERIFY_TOKEN_KEY).catch(() => 'unreadable')) === undefined) {
        const token = (await cipher.decrypt(sealed)).trim()
        if (token) {
          await secrets.set(VERIFY_TOKEN_KEY, token)
          console.error('[whatsapp] fork migration: moved the webhook verify token')
        }
      }
    } catch (e) {
      console.error(`[whatsapp] fork migration: verify token skipped (${e instanceof Error ? e.message : 'unknown error'})`)
    }
  } catch (e) {
    console.error(`[whatsapp] fork migration skipped (${e instanceof Error ? e.message : 'unknown error'})`)
  } finally {
    try {
      db?.close()
    } catch {
      // already closed
    }
  }
}
