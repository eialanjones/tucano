// Moves a database from the old board to the new one, or back (src/core/flow/). Build and run:
//
//   node_modules/.bin/rolldown scripts/flow-migrate.ts --platform node --format esm --external node:sqlite --file <out>/flow-migrate.mjs
//   node <out>/flow-migrate.mjs check <db>     tries it on a copy and writes the report; <db> is not touched
//   node <out>/flow-migrate.mjs run <db>       migrates <db> (stop the app and take a backup first)
//   node <out>/flow-migrate.mjs reverse <db>   brings what was done on the new board back to the old tables
//
// Options: --report file.md  --reviewers "A,B"  --publisher "C"  --setup board.json (BoardSetup: name, guide, stages)  --admin <person id>
//          --publisher-leads majority|never (never: the publisher leads only cards where all the open work is theirs)
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import type { BoardSetup } from '../src/core/flow/migrate-board'
import { migrateToFlow } from '../src/core/flow/migrate'
import { migrationReport } from '../src/core/flow/migrate-report'
import type { MigrateOptions } from '../src/core/flow/migrate-types'
import { flowToOld, reverseReport } from '../src/core/flow/reverse'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { report: { type: 'string' }, reviewers: { type: 'string' }, publisher: { type: 'string' }, admin: { type: 'string' }, setup: { type: 'string' }, 'publisher-leads': { type: 'string' } }
})
const [command, path] = positionals
const leads = values['publisher-leads']
if (leads && leads !== 'majority' && leads !== 'never') {
  console.error('--publisher-leads: majority ou never')
  process.exit(2)
}
if (!['check', 'run', 'reverse'].includes(command ?? '') || !path || !existsSync(path)) {
  console.error('Use: flow-migrate <check|run|reverse> <db> [--report file.md] [--reviewers "A,B"] [--publisher C] [--publisher-leads majority|never] [--setup file.json] [--admin id]')
  process.exit(2)
}
const opts: MigrateOptions = {
  ...(values.reviewers ? { reviewers: values.reviewers.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
  ...(values.publisher ? { publisher: values.publisher } : {}),
  ...(leads ? { publisherLeads: leads as 'majority' | 'never' } : {}),
  ...(values.admin ? { admin: values.admin } : {}),
  ...(values.setup ? { setup: JSON.parse(readFileSync(values.setup, 'utf8')) as BoardSetup } : {})
}

const say = (report: string): void => {
  if (values.report) writeFileSync(values.report, report, { mode: 0o600 })
  else console.log(report)
}

// A copy through SQLite, so what is still in the journal comes too.
function copyOf(from: string): { db: DatabaseSync; drop: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'flow-migrate-'))
  const to = join(dir, 'copy.db')
  const source = new DatabaseSync(from, { readOnly: true })
  source.prepare('VACUUM INTO ?').run(to)
  source.close()
  const db = new DatabaseSync(to)
  return { db, drop: () => (db.close(), rmSync(dir, { recursive: true, force: true })) }
}

const target = command === 'check' ? copyOf(path) : { db: new DatabaseSync(path), drop: (): void => {} }
try {
  if (command === 'reverse') {
    const r = flowToOld(target.db, Date.now())
    say(reverseReport(r))
    console.error(r.skipped ? 'Nada a desfazer.' : `Volta feita. ${JSON.stringify(r.changes)} Sem lugar no antigo: ${r.left.length}.`)
  } else {
    const r = migrateToFlow(target.db, opts, Date.now())
    say(migrationReport(r))
    console.error(r.skipped ? 'Já migrado: nada mudou.' : `${r.confere ? 'CONFERE' : 'NÃO CONFERE'} ${r.counts.map((c) => `${c.label}: ${c.old}/${c.new}`).join('; ')}`)
    if (!r.confere) process.exitCode = 1
  }
} finally {
  target.drop()
}
