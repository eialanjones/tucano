// A short written answer with no tools and no memory: what a room with guests gets when the voice doesn't open, so
// that nothing of the team can reach it beyond what the voice itself would be told.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { modelInfo, usable, type EngineId, type Settings } from '../../shared/types'
import type { Db } from '../db'
import type { Engine } from '../engines/types'

export interface WrittenDeps {
  db: Db
  engines: Record<EngineId, Engine>
  settings(): Promise<Settings>
  workDir: string
}

export async function written(deps: WrittenDeps, agentId: string, system: string, prompt: string): Promise<string | undefined> {
  const settings = await deps.settings()
  const model = usable(modelInfo(settings.memoryModel)) ?? modelInfo('haiku')!
  const status = settings.engines[model.engine]
  if (!status?.installed || !status.loggedIn) return undefined
  const cwd = join(deps.workDir, '_meetings')
  mkdirSync(cwd, { recursive: true })
  const started = Date.now()
  let text = ''
  for await (const ev of deps.engines[model.engine].run({ model: model.id, effort: 'low', system, prompt, cwd, signal: AbortSignal.timeout(45_000) })) {
    if (ev.type === 'text') text += ev.delta
    else if (ev.type === 'done') {
      text = ev.text || text
      deps.db.addReceipt({ ...ev.usage, model: model.id, ms: Date.now() - started, messageId: `meet-${started}`, agentId, engine: model.engine, at: Date.now() })
    } else if (ev.type === 'error') return undefined
  }
  return text.trim() || undefined
}
