// Side jobs (memory, titles, wiki, docs) say nothing about the login, so they ran on the harness's usual one.
// With a hold on the harness they follow it: a frozen usual login gives way to another, the focus one takes over.
// Not for the reply runner (an unset account there deliberately means the usual login), nor for account checks.
import { USUAL_LOGIN, heldLogin } from '../shared/accounts'
import { L } from '../shared/lang'
import type { EngineId, Settings } from '../shared/types'
import { ENGINES } from '../shared/types'
import { accountDir } from './engines/detect'
import type { Engine, EngineEvent, Turn } from './engines/types'

// Copied by descriptor, not spread: a spread would freeze a getter like Codex's `sessions`, which has to stay live.
const withRun = (engine: Engine, run: Engine['run']): Engine =>
  Object.defineProperties({} as Engine, { ...Object.getOwnPropertyDescriptors(engine), run: { value: run, enumerable: true, writable: true, configurable: true } })

export const withHeldLogins = (engines: Record<EngineId, Engine>, settings: () => Settings, dataDir: string): Record<EngineId, Engine> =>
  Object.fromEntries(
    Object.entries<Engine>(engines).map(([k, engine]) => [
      k,
      withRun(engine, (turn: Turn): AsyncIterable<EngineEvent> => {
        if (turn.account) return engine.run(turn) // a turn that names its login keeps it
        const held = heldLogin(settings(), engine.id, USUAL_LOGIN, { now: Date.now() })
        if (held?.id === USUAL_LOGIN) return engine.run(turn)
        if (held?.account) return engine.run({ ...turn, account: accountDir(dataDir, held.account.id) })
        return (async function* () {
          yield { type: 'error', message: L('core.heldLogins.everyAccountIsFrozen', { label: ENGINES[engine.id].label }) } as EngineEvent
        })()
      })
    ])
  ) as Record<EngineId, Engine>
