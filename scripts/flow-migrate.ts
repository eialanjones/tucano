// Moves a database from the old board to the new one, or back (src/core/flow/). Build and run:
//
//   node_modules/.bin/rolldown scripts/flow-migrate.ts --platform node --format esm --external node:sqlite --file <out>/flow-migrate.mjs
//   node <out>/flow-migrate.mjs check <db>     tries it on a copy and writes the report; <db> is not touched
//   node <out>/flow-migrate.mjs run <db>       migrates <db> (stop the app and take a backup first)
//   node <out>/flow-migrate.mjs reverse <db>   brings what was done on the new board back to the old tables
//
// Options: --report file.md  --setup board.json (BoardSetup: name, guide, stages)  --admin <person id>
//          --reviewers "A,B"  --publisher "C"  --admins "D"  --no-access "@e"   agents, by name or @handle: who checks, who publishes,
//          who runs the board, who is left out of it. One that isn't found, or could be two, stops it with nothing written.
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
  options: { report: { type: 'string' }, reviewers: { type: 'string' }, publisher: { type: 'string' }, admin: { type: 'string' }, setup: { type: 'string' }, admins: { type: 'string' }, 'no-access': { type: 'string' }, 'publisher-leads': { type: 'string' } }
})
const [command, path] = positionals
const leads = values['publisher-leads']
if (leads && leads !== 'majority' && leads !== 'never') {
  console.error('--publisher-leads: majority ou never')
  process.exit(2)
}
if (!['check', 'run', 'reverse'].includes(command ?? '') || !path || !existsSync(path)) {
  console.error('Use: flow-migrate <check|run|reverse> <db> [--report file.md] [--reviewers "A,B"] [--publisher C] [--admins "D"] [--no-access "@e"] [--publisher-leads majority|never] [--setup file.json] [--admin id]')
  process.exit(2)
}
// Given with nothing in it, it would quietly mean the default.
for (const option of ['reviewers', 'publisher', 'admins', 'no-access', 'admin'] as const) {
  const said = values[option]
  if (said === undefined || said.split(',').some((s) => s.trim())) continue
  console.error(`--${option}: falta dizer quem.`)
  process.exit(2)
}
const names = (s: string): string[] => s.split(',').map((x) => x.trim()).filter(Boolean)
const opts: MigrateOptions = {
  ...(values.reviewers ? { reviewers: names(values.reviewers) } : {}),
  ...(values.admins ? { admins: names(values.admins) } : {}),
  ...(values['no-access'] ? { noAccess: names(values['no-access']) } : {}),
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
} catch (e) {
  console.error(`Nada foi gravado. ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
} finally {
  target.drop()
}
