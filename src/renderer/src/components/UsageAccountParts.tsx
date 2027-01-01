// The pieces of an account's row that both layouts share: the Claude one (UsageAccountRow) and the Codex one
// (UsageAccounts).
import { L, locale } from '../../../shared/lang'
import { useState, type ReactNode } from 'react'
import { budgetOf, canEnter, canFreeze, forecastOf, KEEP_UNDER, leftOf, RUN_RATE, shortWindowsOf, SWITCH_MIN, usedOf, type Login } from '../../../shared/accounts'
import type { AccountEngine, AccountHold } from '../../../shared/types'
import type { EngineId } from '../store'
import { amAdmin, checkAccount, loginAccount, loginEngine, setAccountHold, useStore } from '../store'

// A login with no windows yet: being checked, failed, or not checked; the button asks the core to read it.
export function NoData({ id, engine, state }: { id: string; engine: EngineId; state?: 'checking' | 'failed' }): ReactNode {
  const admin = useStore(amAdmin)
  const [busy, setBusy] = useState(false)
  const run = (): void => {
    setBusy(true)
    checkAccount(id, engine as AccountEngine)
      .catch(() => {})
      .finally(() => setBusy(false))
  }
  if (state === 'checking')
    return (
      <p className="usage-account__check muted small">
        <span className="spinner" />
        {L('ui.usageAccounts.checkingTheAccount')}
      </p>
    )
  return (
    <p className="usage-account__check muted small">
      {state === 'failed' ? L('ui.usageAccounts.couldntReadThisAccountsUsage') : L('ui.usageAccounts.noDataYet')}
      {admin && (
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={run}>
          {state === 'failed' ? L('ui.usageAccounts.checkAgain') : L('ui.usageAccounts.checkNow')}
        </button>
      )}
    </p>
  )
}

export const nameOf = (l: Login): string => l.account?.name ?? L('ui.usageAccounts.usualOne')

// What to say under an account's name while the accounts are balanced (null = nothing extra). Pure, so the
// wording rules sit in one place. Each claim is only made when the numbers behind it hold: "lasts until it resets"
// is the pick's own forecast plus a straight-line check to the reset, and "new ones go elsewhere" needs an account
// that could really take them.
export type LoadNote = { kind: 'busy'; running: number; tail?: 'lasts' | 'elsewhere' } | { kind: 'resting'; until: number }
export function loadNoteOf(l: Login, logins: Login[], now: number): LoadNote | null {
  if (l.hold || !l.windows?.length || leftOf(l, now) <= 0) return null
  const running = l.load?.running ?? 0
  const short = shortWindowsOf(l).filter((w) => w.resetsAt > now).sort((a, b) => a.minutes - b.minutes)[0]
  // Another login could really take the next reply; without one, this one goes on taking them.
  const room = logins.some((x) => x.id !== l.id && x.hold !== 'frozen' && x.windows?.length && leftOf(x, now) > 0 && canEnter(x, now) && 1 - usedOf(budgetOf(x)!, now) >= SWITCH_MIN)
  if (running > 0) {
    // The next reply is what the pick forecasts (one more), as for the login in use.
    if (forecastOf(l, now, 1) >= KEEP_UNDER) {
      return { kind: 'busy', running, tail: room ? 'elsewhere' : undefined }
    }
    const toReset = short ? (short.resetsAt - now) / 60_000 : 0
    const holds = !!short && usedOf(short, now) + Math.max(l.load?.perMinute ?? 0, running * RUN_RATE) * toReset < 1
    return { kind: 'busy', running, tail: holds ? 'lasts' : undefined }
  }
  if (room && short && forecastOf(l, now, 1) >= KEEP_UNDER) return { kind: 'resting', until: short.resetsAt }
  return null
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })

export function LoadLine({ note }: { note: LoadNote }): ReactNode {
  if (note.kind === 'resting') return <span className="usage-account__chip">{L('ui.usageAccounts.restingUntil', { at: clock(note.until) })}</span>
  const tail = note.tail === 'lasts' ? L('ui.usageAccounts.lastsUntilItResets') : note.tail === 'elsewhere' ? L('ui.usageAccounts.newOnesGoToAnotherAccount') : ''
  const text = L('ui.usageAccounts.repliesNow', { count: note.running })
  return <span className="usage-account__load muted small">{tail ? `${text} · ${tail}` : text}</span>
}

// A login whose sign-in ran out: the team leaves it until someone signs in again. The admin's button opens the sign-in.
export function Reconnect({ login, engine, logins }: { login: Login; engine: EngineId; logins: Login[] }): ReactNode {
  const admin = useStore(amAdmin)
  const [busy, setBusy] = useState(false)
  const [command, setCommand] = useState<string | null>(null)
  const others = logins.some((l) => l.id !== login.id && !l.relogin && l.hold !== 'frozen')
  const open = (): void => {
    setBusy(true)
    void (login.id ? loginAccount(login.id) : loginEngine(engine))
      .then((r) => setCommand(r.opened ? null : r.command))
      .finally(() => setBusy(false))
  }
  return (
    <div className="usage-account__hold">
      {admin && (
        <button type="button" className="btn btn--sm" disabled={busy} aria-label={L('ui.usageAccounts.reconnectName', { name: nameOf(login) })} onClick={open}>
          {L('ui.usageAccounts.reconnect')}
        </button>
      )}
      <span className="muted small">
        {command ? L('ui.usageAccounts.runToReconnect', { command }) : others ? L('ui.usageAccounts.othersAnswerUntilReconnected') : L('ui.usageAccounts.nobodyAnswersUntilReconnected')}
      </span>
    </div>
  )
}

// What the hold on an account does, in a sentence.
export const holdNote = (login: Pick<Login, 'hold'>, out: boolean): string =>
  login.hold !== 'focus' ? L('ui.usageAccounts.teamLeavesThisAccountAlone') : out ? L('ui.usageAccounts.othersTakeOverUntilItResets') : L('ui.usageAccounts.teamUsesOnlyThisAccount')

// Puts an account in focus (the team uses only it while it lasts) or freezes it (the team leaves it alone), and
// takes either off. An admin's to change; the line that says what a hold does is for everyone. `compact` (the
// Claude rows) keeps that line for screen readers and tooltips only.
export function Hold({ login, engine, logins, out, compact }: { login: Login; engine: EngineId; logins: Login[]; out: boolean; compact?: boolean }): ReactNode {
  const admin = useStore(amAdmin)
  const [busy, setBusy] = useState(false)
  if (!admin && !login.hold) return null
  const set = (hold: AccountHold | null): void => {
    setBusy(true)
    void setAccountHold(engine as AccountEngine, login.id, hold).finally(() => setBusy(false))
  }
  const name = nameOf(login)
  const freezable = canFreeze(logins, login.id)
  if (login.hold) {
    const focus = login.hold === 'focus'
    const what = holdNote(login, out)
    // Compact: the note is one node, read aloud and hidden on wide rows, a visible line on narrow ones (CSS);
    // the wrapper's tooltip stands in for it, so the button doesn't repeat it as its description.
    return (
      <div className="usage-account__hold" title={compact ? what : undefined}>
        {admin && (
          <button type="button" className="btn btn--sm" disabled={busy} aria-label={focus ? L('ui.usageAccounts.stopFocusingOnName', { name }) : L('ui.usageAccounts.unfreezeName', { name })} onClick={() => set(null)}>
            {focus ? L('ui.usageAccounts.stopFocusing') : L('ui.usageAccounts.unfreeze')}
          </button>
        )}
        <span className={compact ? 'usage-row__hold-note muted small' : 'muted small'}>{what}</span>
      </div>
    )
  }
  return (
    <div className="usage-account__hold">
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} title={L('ui.usageAccounts.whatFocusingDoes')} aria-label={L('ui.usageAccounts.focusOnName', { name })} onClick={() => set('focus')}>
        {compact ? L('ui.usageAccounts.focus') : L('ui.usageAccounts.focusOnThis')}
      </button>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        disabled={busy || !freezable}
        title={freezable ? L('ui.usageAccounts.whatFreezingDoes') : L('ui.usageAccounts.onlyAccountInUse')}
        aria-label={L('ui.usageAccounts.freezeName', { name })}
        onClick={() => set('frozen')}
      >
        {L('ui.usageAccounts.freeze')}
      </button>
    </div>
  )
}
