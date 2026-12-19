// A login whose sign-in ran out (Claude Code: "this login reached its time limit and cannot be renewed") answers
// nothing until a person signs in again. The core marks it (settings.accountRelogin, src/core/relogin.ts); here is
// how the work sees it: as frozen, so every pick (replies, the router, side jobs, the reserves) goes on to the
// other logins of the harness at once. When no other login of the harness could answer, it isn't held: the work
// fails with the plain "sign in again" message instead of a "frozen" one, and the screen still tags it.
import { checkKey, hasQuota, QUOTA_ENGINES, USUAL_LOGIN } from './accounts'
import type { AccountHold, EngineId, Settings } from './types'

export const RELOGIN_CHECK_MS = 30 * 60_000 // a marked login is read again this often: signed in again elsewhere (a terminal on the server), it comes back by itself

export const needsRelogin = (settings: Pick<Settings, 'accountRelogin'>, engine: EngineId, id: string): boolean =>
  hasQuota(engine) && settings.accountRelogin?.[checkKey(engine, id)] !== undefined

// The holds the work reads: the admin's, plus 'frozen' on each marked login while another login of its harness
// is signed in, not frozen and not marked. Unchanged (the same object) when nothing is marked.
export function reloginHolds(settings: Pick<Settings, 'engines' | 'accounts' | 'accountHolds' | 'accountRelogin'>): Settings['accountHolds'] {
  const marked = settings.accountRelogin
  if (!marked || !Object.keys(marked).length) return settings.accountHolds
  const holds: Record<string, AccountHold> = { ...(settings.accountHolds ?? {}) }
  let changed = false
  for (const engine of QUOTA_ENGINES) {
    const ids = [
      ...(settings.engines[engine]?.loggedIn ? [USUAL_LOGIN] : []),
      ...(settings.accounts ?? []).filter((a) => a.engine === engine && a.loggedIn).map((a) => a.id)
    ]
    const flagged = ids.filter((id) => marked[checkKey(engine, id)] !== undefined)
    if (!flagged.length) continue
    const usable = ids.some((id) => marked[checkKey(engine, id)] === undefined && holds[checkKey(engine, id)] !== 'frozen')
    if (!usable) continue
    for (const id of flagged) {
      holds[checkKey(engine, id)] = 'frozen'
      changed = true
    }
  }
  return changed ? holds : settings.accountHolds
}
