// The way back's hands: the old rows, written only where something changed since the migration, and what had no place.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

export interface ReverseReport {
  at: number
  skipped?: true // there was no migration to undo
  changes: Record<string, number>
  left: { what: string; detail: string }[] // done on the new board and not carried back
}

export type Cols = Record<string, SQLInputValue | undefined>
type Row = Record<string, unknown>

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function writer(db: DatabaseSync, report: ReverseReport) {
  const columns = new Map<string, Set<string>>()
  // Only the columns this database has: a build may lack one.
  const known = (table: string, c: Cols): [string, SQLInputValue][] => {
    const has = columns.get(table) ?? new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((x) => x.name))
    columns.set(table, has)
    return Object.entries(c).filter((e): e is [string, SQLInputValue] => e[1] !== undefined && has.has(e[0]))
  }
  const counted = (what: string): void => void (report.changes[what] = (report.changes[what] ?? 0) + 1)
  return {
    row: (table: string, id: string): Row | undefined => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined,
    update(table: string, id: string, c: Cols, what: string): void {
      const now = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined
      if (!now) return
      const set = known(table, c).filter(([k, v]) => now[k] !== v)
      if (!set.length) return
      db.prepare(`UPDATE ${table} SET ${set.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...set.map(([, v]) => v), id)
      counted(what)
    },
    insert(table: string, c: Cols, what: string): void {
      const set = known(table, c)
      db.prepare(`INSERT INTO ${table} (${set.map(([k]) => k).join(', ')}) VALUES (${set.map(() => '?').join(', ')})`).run(...set.map(([, v]) => v))
      counted(what)
    },
    left: (what: string, detail: string): void => void report.left.push({ what, detail })
  }
}
export type Writer = ReturnType<typeof writer>
