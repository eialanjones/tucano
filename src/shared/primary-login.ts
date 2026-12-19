// Which login of a harness runs a reply when the agent has no login of its own. The primary one goes first:
// the usual login, unless the person picked another in Settings › Models › Accounts; the others follow in
// the order they were added. When one runs out, the reply goes on to the next login, each one tried once
// per reply. Pure: the core and the screen read it the same way.
import { L, locale } from './lang'
import { checkKey } from './accounts' // accounts.ts imports only types: no cycle
import type { Account, AccountEngine, EngineId, Settings } from './types'
import { ACCOUNT_ENGINES } from './types'

export const USUAL_LOGIN = '' // the harness's own login, the one it had before any account was added
export const SPENT_MS = 30 * 60_000 // how long a login that ran out sits out before it's tried again

export const isAccountEngine = (engine: EngineId): engine is AccountEngine => (ACCOUNT_ENGINES as readonly EngineId[]).includes(engine)

// Whether a harness has more than its usual login: then a reply that finds one out goes on to the next.
export const hasAccounts = (settings: Pick<Settings, 'accounts'>, engine: EngineId): boolean => isAccountEngine(engine) && (settings.accounts ?? []).some((a) => a.engine === engine)

// The id of the harness's primary login: one of its accounts that still exists; otherwise the usual login.
export function primaryAccountOf(settings: Pick<Settings, 'primaryAccounts' | 'accounts'>, engine: EngineId): string {
  if (!isAccountEngine(engine)) return USUAL_LOGIN
  const id = settings.primaryAccounts?.[engine]
  return id && (settings.accounts ?? []).some((a) => a.id === id && a.engine === engine) ? id : USUAL_LOGIN
}

export interface Login {
  id: string
  account?: Account // undefined: the usual login
  ready: boolean // signed in and not frozen
  frozen?: true // the admin froze it: nothing the app does on its own uses it
  relogin?: true // its sign-in ran out: held like a frozen one until a person signs in again (src/shared/relogin.ts)
}

// Every login of a harness, the focus one first, then the primary (when one is set): the usual login, then its accounts in order.
// A frozen login is listed (so the reason shows) but never ready.
export function loginsInOrder(settings: Pick<Settings, 'engines' | 'accounts' | 'primaryAccounts' | 'accountHolds'> & Partial<Pick<Settings, 'accountRelogin'>>, engine: EngineId): Login[] {
  const marked = (id: string): Pick<Login, 'relogin'> => (settings.accountRelogin?.[checkKey(engine, id)] !== undefined ? { relogin: true } : {})
  const held = (id: string, signedIn: boolean): Pick<Login, 'ready' | 'frozen' | 'relogin'> => (settings.accountHolds?.[checkKey(engine, id)] === 'frozen' ? { ready: false, frozen: true, ...marked(id) } : { ready: signedIn, ...marked(id) })
  const usual: Login = { id: USUAL_LOGIN, ...held(USUAL_LOGIN, !!settings.engines[engine]?.loggedIn) }
  const accounts: Login[] = (settings.accounts ?? []).filter((a) => a.engine === engine).map((account) => ({ id: account.id, account, ...held(account.id, !!account.loggedIn) }))
  const list = [usual, ...accounts]
  const focus = list.find((login) => settings.accountHolds?.[checkKey(engine, login.id)] === 'focus')
  const primary = list.find((login) => login.id === primaryAccountOf(settings, engine))
  const front = [focus, primary].filter((l, i, all): l is Login => !!l && all.indexOf(l) === i)
  return [...front, ...list.filter((login) => !front.includes(login))]
}

// The order for an agent pinned to its own login in 'order' mode: [focus, own] when another login is the focus,
// every login in order when its own is frozen. Undefined when no hold touches it, so today's path stays.
export function heldOrder(settings: Pick<Settings, 'engines' | 'accounts' | 'primaryAccounts' | 'accountHolds'>, engine: EngineId, own: string): Login[] | undefined {
  const holds = settings.accountHolds
  if (!holds) return undefined
  const all = loginsInOrder(settings, engine)
  if (holds[checkKey(engine, own)] === 'frozen') return all
  const focus = all.find((l) => l.id !== own && holds[checkKey(engine, l.id)] === 'focus')
  const mine = all.find((l) => l.id === own)
  return focus && mine ? [focus, mine] : undefined
}

// Logins that ran out, by harness and login id, until when each one sits out.
export class Spent {
  private until = new Map<string, number>()
  private key(engine: EngineId, id: string): string {
    return `${engine}|${id}`
  }
  mark(engine: EngineId, id: string, now: number, ms = SPENT_MS): void {
    this.until.set(this.key(engine, id), now + ms)
  }
  of(engine: EngineId, id: string): number {
    return this.until.get(this.key(engine, id)) ?? 0
  }
  // Forget a login's sit-out: its limit was just read as reset (or it was put in focus).
  clear(engine: EngineId, id: string): void {
    this.until.delete(this.key(engine, id))
  }
}

// The first login, in order, that can take the reply now: signed in, not out, not tried in this reply yet.
export function nextLogin(logins: Login[], opts: { engine: EngineId; spent: Spent; now: number; tried?: ReadonlySet<string> }): Login | undefined {
  return logins.find((login) => login.ready && !opts.tried?.has(login.id) && opts.spent.of(opts.engine, login.id) <= opts.now)
}

// Why no login of a harness can take a reply now, in one line: each one out and until when, or not signed in.
export function noLoginLeft(logins: Login[], opts: { engine: EngineId; label: string; spent: Spent; now: number }): string {
  const name = (login: Login): string => login.account?.name ?? L('shared.primaryLogin.usualLogin')
  const parts = logins.map((login) => {
    if (login.relogin) return L('shared.primaryLogin.nameNeedsSignIn', { name: name(login) })
    if (login.frozen) return L('shared.primaryLogin.nameIsFrozen', { name: name(login) })
    const until = opts.spent.of(opts.engine, login.id)
    if (until > opts.now) return L('shared.primaryLogin.nameUntilValue', { name: name(login), value: new Date(until).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) })
    return login.ready ? '' : L('shared.primaryLogin.nameIsntSignedIn', { name: name(login) })
  }).filter(Boolean)
  return L('shared.primaryLogin.everyLabelAccountIsOutOr', { label: opts.label, parts: parts.join('; ') })
}
