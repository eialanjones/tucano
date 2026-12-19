// Marks a login whose sign-in ran out, and takes the mark off when the login answers again (see src/shared/relogin.ts
// for how the work treats it). Kept in settings.accountRelogin, so it outlives a restart; only the core writes it.
import { checkKey, hasQuota, USUAL_LOGIN } from '../shared/accounts'
import type { Account, EngineId, Settings } from '../shared/types'

export interface ReloginDeps {
  stored: () => Pick<Settings, 'accountRelogin'> // what the database holds, not the computed view
  save: (accountRelogin: Record<string, number>) => void
  accounts: () => Account[] // the saved accounts: a mark is only kept for a login that still exists
  usualIsLogin: (engine: EngineId) => boolean // the usual login is a plan's sign-in, not an API key or a gateway (a 401 there is the key, not a sign-in)
  changed: () => void // the screens read the settings again
  now?: () => number
}

export class Relogin {
  constructor(private deps: ReloginDeps) {}

  private exists(engine: EngineId, id: string): boolean {
    return id === USUAL_LOGIN || this.deps.accounts().some((a) => a.id === id && a.engine === engine)
  }

  // The login just failed on its sign-in. Undefined id: the usual login. Only the harnesses whose logins are
  // balanced (Claude Code, Codex): another harness has a single login, nothing to move to.
  mark(engine: EngineId, id: string | undefined): void {
    const login = id ?? USUAL_LOGIN
    if (!hasQuota(engine) || !this.exists(engine, login)) return
    if (login === USUAL_LOGIN && !this.deps.usualIsLogin(engine)) return
    const key = checkKey(engine, login)
    const all = this.deps.stored().accountRelogin ?? {}
    if (all[key] !== undefined) return
    this.deps.save({ ...all, [key]: (this.deps.now ?? Date.now)() })
    const name = login === USUAL_LOGIN ? 'usual' : (this.deps.accounts().find((a) => a.id === login)?.name ?? login)
    console.warn(`[accounts] ${engine} ${name}: signed out, needs a new sign-in; the others take its work`)
    this.deps.changed()
  }

  // The login answered (a reading of its windows, a reply) or was removed: the mark comes off.
  clear(engine: EngineId, id: string | undefined): void {
    const key = checkKey(engine, id ?? USUAL_LOGIN)
    const all = this.deps.stored().accountRelogin
    if (!all || all[key] === undefined) return
    const { [key]: _gone, ...rest } = all
    this.deps.save(rest)
    console.log(`[accounts] ${engine} ${id || 'usual'}: signed in again`)
    this.deps.changed()
  }

  marked(engine: EngineId, id: string | undefined): boolean {
    return this.deps.stored().accountRelogin?.[checkKey(engine, id ?? USUAL_LOGIN)] !== undefined
  }
}
