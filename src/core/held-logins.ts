// Side jobs (memory, titles, wiki, docs) say nothing about the login, so they ran on the harness's usual one.
// With a hold on the harness they follow it: a frozen usual login gives way to another, the focus one takes over.
// While balancing they pick their own login (pickSideLogin): never one the replies need, and a limit hit before
// anything was said moves the job on to the next login instead of failing it.
// Not for the reply runner (an unset account there deliberately means the usual login), nor for account checks.
import { SIDE_WAIT_MS, USUAL_LOGIN, hasQuota, heldLogin, loginsOf, pickSideLogin } from '../shared/accounts'
import { signedOut } from '../shared/errors'
import { L } from '../shared/lang'
import type { CodexQuota, EngineId, Quota, Settings } from '../shared/types'
import { ENGINES } from '../shared/types'
import type { AccountLoads } from './account-load'
import { outOfQuota } from './engines/cli'
import { accountDir } from './engines/detect'
import type { Engine, EngineEvent, Turn } from './engines/types'

// Said at once, without starting any CLI, when no login has room for the job for now. Its
// words are plain, so they don't match OUT_OF_QUOTA: callers ask `limited` to tell it from a real failure.
export const isNoAccountNow = (message: string): boolean => message === L('core.heldLogins.noAccountNow')
export const limited = (message: string): boolean => outOfQuota(message) || isNoAccountNow(message)

export interface HeldOptions {
  heavy?: boolean // memory and the wiki's own reading: they wait for room; the rest (titles, documents, what a person waits for) is light
  loads?: AccountLoads // counts the job on its login, so replies see it as busy
  onQuota?: (quota: Quota | CodexQuota, accountId?: string) => void // a reading of the login the job ran on (undefined: the usual one)
  onSpent?: (accountId?: string) => void // the login hit its limit
  onSignedOut?: (engine: EngineId, accountId?: string) => void // the login's sign-in ran out: a person signs in again (src/core/relogin.ts)
  now?: () => number
}

const SHORT_TEXT = 400 // a limit phrase the CLI writes as text is short; a longer text is a real answer
const WAIT_OVER_MS = 30 * 60_000 // a heavy job's wait for room ends when no login has had room for this long

// Copied by descriptor, not spread: a spread would freeze a getter like Codex's `sessions`, which has to stay live.
const withRun = (engine: Engine, run: Engine['run']): Engine =>
  Object.defineProperties({} as Engine, { ...Object.getOwnPropertyDescriptors(engine), run: { value: run, enumerable: true, writable: true, configurable: true } })

const errorOnly = (message: string): AsyncIterable<EngineEvent> =>
  (async function* () {
    yield { type: 'error', message } as EngineEvent
  })()

// Passes the events through, handing each reading of the login's windows to `onQuota` and a failed sign-in to `onSignedOut`.
async function* tapQuota(events: AsyncIterable<EngineEvent>, opts: HeldOptions, engine: EngineId, accountId: string | undefined): AsyncGenerator<EngineEvent> {
  for await (const ev of events) {
    if (ev.type === 'quota') opts.onQuota?.(ev.quota, accountId)
    if (ev.type === 'error' && signedOut(ev.message) && !outOfQuota(ev.message)) opts.onSignedOut?.(engine, accountId)
    yield ev
  }
}

export const withHeldLogins = (engines: Record<EngineId, Engine>, settings: () => Settings, dataDir: string, opts: HeldOptions = {}): Record<EngineId, Engine> => {
  const clock = opts.now ?? Date.now
  const heavy = opts.heavy ?? false
  // A heavy job's wait for room, per harness: since when, and the last refusal. A wait whose last refusal is old is over.
  const waitingSince = new Map<EngineId, { since: number; last: number }>()
  const tapped = (events: AsyncIterable<EngineEvent>, engine: EngineId, accountId: string | undefined): AsyncIterable<EngineEvent> => (opts.onQuota || opts.onSignedOut ? tapQuota(events, opts, engine, accountId) : events)

  async function* balanced(engine: Engine, turn: Turn): AsyncGenerator<EngineEvent> {
    const tried = new Set<string>()
    let lastError: string | undefined
    for (;;) {
      const now = clock()
      let wait = waitingSince.get(engine.id)
      // Left over from a wait long ago (no refusal in WAIT_OVER_MS): the job starts waiting afresh.
      if (heavy && wait && now - wait.last > WAIT_OVER_MS) {
        waitingSince.delete(engine.id)
        wait = undefined
      }
      const logins = loginsOf(settings(), engine.id)
      const pick = pickSideLogin(logins, { now, skip: tried, light: !heavy, waited: wait !== undefined && now - wait.since >= SIDE_WAIT_MS })
      if (!pick) {
        if (heavy) waitingSince.set(engine.id, { since: wait?.since ?? now, last: now })
        yield { type: 'error', message: lastError ?? (logins.every((l) => l.hold === 'frozen') ? L('core.heldLogins.everyAccountIsFrozen', { label: ENGINES[engine.id].label }) : L('core.heldLogins.noAccountNow')) }
        return
      }
      if (heavy) waitingSince.delete(engine.id)
      tried.add(pick.id)
      const accountId = pick.id || undefined
      const run: Turn = pick.account ? { ...turn, account: accountDir(dataDir, pick.account.id) } : turn
      const release = opts.loads?.start(engine.id, pick.id, 'side')
      // What the consumer has been given. While it is nothing real, a limit ends this login's try, not the job.
      let said = false
      let held = '' // text kept back while it may be the limit phrase the CLI writes just before its error
      let hitLimit: string | undefined
      let out = false // the login's sign-in ran out, not its limit
      try {
        for await (const ev of engine.run(run)) {
          if (ev.type === 'text' && !said) {
            const next = held + ev.delta
            if (next.length <= SHORT_TEXT && (outOfQuota(next) || signedOut(next))) {
              held = next
              continue
            }
            held = ''
            said = true
            yield { type: 'text', delta: next }
            continue
          }
          if (ev.type === 'error' && !said && !turn.signal.aborted && (outOfQuota(ev.message) || signedOut(ev.message))) {
            hitLimit = ev.message
            out = !outOfQuota(ev.message)
            break
          }
          if (ev.type === 'quota') opts.onQuota?.(ev.quota, accountId)
          if (held && (ev.type === 'done' || ev.type === 'error')) {
            yield { type: 'text', delta: held }
            held = ''
          }
          if (ev.type === 'done' || ev.type === 'error' || ev.type === 'web') said = true
          yield ev
        }
        if (held && !hitLimit) yield { type: 'text', delta: held }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        if (said || turn.signal.aborted || !(outOfQuota(message) || signedOut(message))) {
          if (held) yield { type: 'text', delta: held }
          throw e
        }
        hitLimit = message
        out = !outOfQuota(message)
      } finally {
        release?.()
      }
      if (hitLimit === undefined) return
      lastError = hitLimit
      if (out) opts.onSignedOut?.(engine.id, accountId)
      else if (engine.id === 'claude') opts.onSpent?.(accountId)
    }
  }

  return Object.fromEntries(
    Object.entries<Engine>(engines).map(([k, engine]) => [
      k,
      withRun(engine, (turn: Turn): AsyncIterable<EngineEvent> => {
        if (turn.account || turn.apiKey) return engine.run(turn) // a turn that names its login keeps it
        const s = settings()
        if (s.accountUse === 'balance' && hasQuota(engine.id) && loginsOf(s, engine.id).length > 1) return balanced(engine, turn)
        const held = heldLogin(s, engine.id, USUAL_LOGIN, { now: clock() })
        if (held?.id === USUAL_LOGIN) return tapped(engine.run(turn), engine.id, undefined)
        if (held?.account) return tapped(engine.run({ ...turn, account: accountDir(dataDir, held.account.id) }), engine.id, held.id)
        return errorOnly(L('core.heldLogins.everyAccountIsFrozen', { label: ENGINES[engine.id].label }))
      })
    ])
  ) as Record<EngineId, Engine>
}
