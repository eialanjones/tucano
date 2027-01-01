// What each Claude login's windows read over time: the forecast measures the team's pace from it (shared/account-forecast.ts).
import type { DatabaseSync } from 'node:sqlite'
import type { QuotaReading } from '../shared/account-forecast'

// Made by the reconciliation pass (freshSchema in db.ts), not by a numbered migration: a new file and an old one get it alike.
export const QUOTA_READINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS quota_readings (
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    size REAL NOT NULL DEFAULT 1,
    short_used REAL,
    short_resets INTEGER,
    week_used REAL,
    week_resets INTEGER
  );
  CREATE INDEX IF NOT EXISTS quota_readings_key ON quota_readings (key, at);
`

const KEEP_MS = 35 * 24 * 60 * 60_000
const AGAIN_MS = 30 * 60_000 // an unchanged reading is kept again after this
const RESET_JITTER_MS = 5 * 60_000
const PRUNE_EVERY_MS = 24 * 60 * 60_000
const pruned = new WeakMap<DatabaseSync, number>() // the store is made anew at each access

type Row = Record<string, unknown>
type Window = QuotaReading['short']
const windowOf = (used: unknown, resets: unknown): Window => (used === null ? null : { used: Number(used), resetsAt: Number(resets) })
const toReading = (r: Row): QuotaReading => ({ key: String(r['key']), at: Number(r['at']), size: Number(r['size']), short: windowOf(r['short_used'], r['short_resets']), week: windowOf(r['week_used'], r['week_resets']) })
const same = (a: Window, b: Window): boolean =>
  !a || !b ? a === b : Math.round(a.used * 1000) === Math.round(b.used * 1000) && Math.abs(a.resetsAt - b.resetsAt) <= RESET_JITTER_MS

export function quotaStore(db: DatabaseSync) {
  return {
    // True when it was kept: something moved since the login's last one, or half an hour passed.
    add(r: QuotaReading): boolean {
      const row = db.prepare('SELECT * FROM quota_readings WHERE key = ? ORDER BY at DESC LIMIT 1').get(r.key) as Row | undefined
      const last = row && toReading(row)
      if (last && (r.at <= last.at || (r.at - last.at < AGAIN_MS && same(last.short, r.short) && same(last.week, r.week)))) return false
      db.prepare('INSERT INTO quota_readings (key, at, size, short_used, short_resets, week_used, week_resets) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.key, r.at, r.size ?? 1, r.short?.used ?? null, r.short?.resetsAt ?? null, r.week?.used ?? null, r.week?.resetsAt ?? null)
      if (r.at - (pruned.get(db) ?? 0) >= PRUNE_EVERY_MS) {
        pruned.set(db, r.at)
        db.prepare('DELETE FROM quota_readings WHERE at < ?').run(r.at - KEEP_MS)
      }
      return true
    },
    since: (at: number): QuotaReading[] => (db.prepare('SELECT * FROM quota_readings WHERE at >= ? ORDER BY at').all(at) as Row[]).map(toReading),
    remove(key: string): void {
      db.prepare('DELETE FROM quota_readings WHERE key = ?').run(key)
    }
  }
}
