// Uso e limites, per account: every signed-in login of a harness with its own windows, and which
// one a reply goes to next when the accounts are balanced.
import { L, locale } from '../../../shared/lang'
import { useState, type ReactNode } from 'react'
import { budgetOf, canEnter, canFreeze, checkKey, forecastOf, KEEP_UNDER, leftOf, loginsOf, PACE_MIN_USED, PACE_OVER, paceOf, pickLogin, RUN_RATE, shortWindowsOf, SWITCH_MIN, usedOf, type Login } from '../../../shared/accounts'
import type { AccountEngine, AccountHold } from '../../../shared/types'
import type { EngineId } from '../store'
import { amAdmin, checkAccount, loginAccount, loginEngine, setAccountHold, useStore } from '../store'
import { Ring, windowLabel } from './Usage'
import { Icon } from './ui'

// More than one login: the usual one is then listed in AccountsQuota, not in its own section. One left with a
// hold on it is listed too: that is where the hold comes off.
const listed = (logins: Login[]): boolean => logins.length > 1 || logins.some((l) => l.hold)
export const useManyLogins = (engine: EngineId): boolean => useStore((s) => listed(loginsOf(s.settings, engine)))

// A login with no windows yet: being checked, failed, or not checked; the button asks the core to read it.
function NoData({ id, engine, state }: { id: string; engine: EngineId; state?: 'checking' | 'failed' }): ReactNode {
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

// What the app knows of a login is what its last reply said, so a limit that was reset early shows only when
// that login replies again. This reads every login of the harness now, one after the other.
function RefreshAll({ engine, logins }: { engine: EngineId; logins: Login[] }): ReactNode {
  const admin = useStore(amAdmin)
  const checks = useStore((s) => s.settings.accountChecks)
  const [sending, setSending] = useState(false)
  if (!admin) return null
  const busy = sending || logins.some((l) => checks?.[checkKey(engine, l.id)]?.state === 'checking')
  const run = (): void => {
    setSending(true)
    Promise.all(logins.map((l) => checkAccount(l.id, engine as AccountEngine).catch(() => {}))).finally(() => setSending(false))
  }
  const label = busy ? L('ui.usageAccounts.refreshingTheAccounts') : L('ui.usageAccounts.refreshTheAccountsNow')
  return (
    <button type="button" className="usage-refresh" title={label} aria-label={label} disabled={busy} onClick={run}>
      {busy ? <span className="spinner" /> : <Icon name="refresh" size={14} />}
    </button>
  )
}

const shortWindow = (minutes: number): string => {
  if (minutes === 10080) return L('ui.usageAccounts.week')
  if (minutes === 1440) return L('ui.usageAccounts.day')
  if (minutes % 1440 === 0) return L('ui.usageAccounts.minutesDays', { minutes: minutes / 1440 })
  if (minutes % 60 === 0) return L('ui.usageAccounts.minutesHours', { minutes: minutes / 60 })
  return L('ui.usageAccounts.minutesMin', { minutes })
}

// The accounts added up, next to the heading: one thin bar per window, with a tick where an even pace would be.
function Pace({ logins, now, total }: { logins: Login[]; now: number; total: number }): ReactNode {
  const paces = paceOf(logins, now)
  if (!paces.length) return null
  const meters = paces.map((p) => {
    const usedPct = Math.round(p.used * 100)
    const diff = Math.round(p.pace * 100) - usedPct
    const over = usedPct >= PACE_MIN_USED && -diff > PACE_OVER
    const note = diff > 0 ? L('ui.usageAccounts.diffToSpare', { diff }) : over ? L('ui.usageAccounts.diffOverThePace', { diff: -diff }) : L('ui.usageAccounts.onPace')
    const tip =
      p.counted === total
        ? L('ui.usageAccounts.sumOfTheTotalAccounts', { total })
        : L('ui.usageAccounts.sumOfCountedOfTotalAccounts', { counted: p.counted, total })
    return { p, usedPct, note, tip, over, label: shortWindow(p.minutes) }
  })
  const warn = meters.some((m) => m.over)
  const verdict = warn ? L('ui.usageAccounts.overThePace') : L('ui.usageAccounts.lastsUntilReset')
  const aria = `${verdict}. ${meters.map((m) => `${m.label}: ${L('ui.usageAccounts.usedpctUsed', { usedPct: m.usedPct })}, ${m.note}.`).join(' ')}`
  return (
    <span className="usage-pace" role="img" aria-label={aria}>
      <span className={`usage-pace__verdict${warn ? ' is-warn' : ''}`}>{verdict}</span>
      {meters.map((m) => (
        <span
          key={m.p.minutes}
          className="usage-pace__meter"
          title={`${m.tip} ${L('ui.usageAccounts.greenLineIsThePaceWhereUsage')}`}
        >
          <span className="usage-pace__row">
            <span>
              <b>{m.label}</b> {L('ui.usageAccounts.usedpctUsed', { usedPct: m.usedPct })}
            </span>
            <span className="usage-pace__note">{m.note}</span>
          </span>
          <span className={`usage-pace__bar${m.over ? ' is-warn' : ''}`}>
            <i style={{ width: `${(m.p.used * 100).toFixed(1)}%` }} />
            <em style={{ left: `${(m.p.pace * 100).toFixed(1)}%` }} />
          </span>
        </span>
      ))}
    </span>
  )
}

const nameOf = (l: Login): string => l.account?.name ?? L('ui.usageAccounts.usualOne')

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

function LoadLine({ note }: { note: LoadNote }): ReactNode {
  if (note.kind === 'resting') return <span className="usage-account__chip">{L('ui.usageAccounts.restingUntil', { at: clock(note.until) })}</span>
  const tail = note.tail === 'lasts' ? L('ui.usageAccounts.lastsUntilItResets') : note.tail === 'elsewhere' ? L('ui.usageAccounts.newOnesGoToAnotherAccount') : ''
  const text = L('ui.usageAccounts.repliesNow', { count: note.running })
  return <span className="usage-account__load muted small">{tail ? `${text} · ${tail}` : text}</span>
}

// A login whose sign-in ran out: the team leaves it until someone signs in again. The admin's button opens the sign-in.
function Reconnect({ login, engine, logins }: { login: Login; engine: EngineId; logins: Login[] }): ReactNode {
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

// Puts an account in focus (the team uses only it while it lasts) or freezes it (the team leaves it alone), and
// takes either off. An admin's to change; the line that says what a hold does is for everyone.
function Hold({ login, engine, logins, out }: { login: Login; engine: EngineId; logins: Login[]; out: boolean }): ReactNode {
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
    return (
      <div className="usage-account__hold">
        {admin && (
          <button type="button" className="btn btn--sm" disabled={busy} aria-label={focus ? L('ui.usageAccounts.stopFocusingOnName', { name }) : L('ui.usageAccounts.unfreezeName', { name })} onClick={() => set(null)}>
            {focus ? L('ui.usageAccounts.stopFocusing') : L('ui.usageAccounts.unfreeze')}
          </button>
        )}
        <span className="muted small">
          {!focus ? L('ui.usageAccounts.teamLeavesThisAccountAlone') : out ? L('ui.usageAccounts.othersTakeOverUntilItResets') : L('ui.usageAccounts.teamUsesOnlyThisAccount')}
        </span>
      </div>
    )
  }
  return (
    <div className="usage-account__hold">
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} title={L('ui.usageAccounts.whatFocusingDoes')} aria-label={L('ui.usageAccounts.focusOnName', { name })} onClick={() => set('focus')}>
        {L('ui.usageAccounts.focusOnThis')}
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

export function AccountsQuota({ engine }: { engine: EngineId }): ReactNode {
  const settings = useStore((s) => s.settings)
  const logins = loginsOf(settings, engine)
  if (!listed(logins)) return null
  const balancing = settings.accountUse === 'balance'
  const now = Date.now()
  const picked = balancing ? pickLogin(logins, { now }) : undefined
  const next = picked?.windows?.length ? picked.id : undefined
  const focus = logins.find((l) => l.hold === 'focus' && leftOf(l, now) > 0) // used up: the others are answering, so the heading says how
  const claude = engine === 'claude'
  return (
    <section className="read-group">
      <h2 className="usage-accounts-head">
        {claude ? L('ui.usageAccounts.claudeAccounts') : L('ui.usageAccounts.codexAccounts')}
        <RefreshAll engine={engine} logins={logins} />
        <span>{focus ? L('ui.usageAccounts.everythingOnName', { name: nameOf(focus) }) : balancing ? L('ui.usageAccounts.balancingBetweenTheAccounts') : L('ui.usageAccounts.eachAgentOnItsOwnAccount')}</span>
        {balancing && <Pace logins={logins} now={now} total={logins.length} />}
      </h2>
      <div className="usage-accounts">
        {logins.map((l) => {
          const out = leftOf(l, now) <= 0
          const checked = settings.accountChecks?.[checkKey(engine, l.id)]
          const check = checked?.state
          // A failed read newer than what is shown: the numbers below are from before it.
          const stale = check === 'failed' && !!l.windows?.length && checked!.at > (l.at ?? 0)
          const load = balancing ? loadNoteOf(l, logins, now) : null
          // The login shown as next is taking replies, so it is not "resting".
          const note = load?.kind === 'resting' && next === l.id ? null : load
          const at = l.at ? new Date(l.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : ''
          return (
            <div key={l.id} className={`usage-account${l.relogin ? ' is-relogin' : l.hold ? ` is-${l.hold}` : ''}`} data-login={l.id || 'usual'}>
              <div className="usage-account__who">
                <div className="usage-account__head">
                  <strong className="usage-account__name">{nameOf(l)}</strong>
                  {l.relogin && <span className="usage-account__chip is-relogin" title={L('ui.usageAccounts.whyReconnect')}>{L('ui.usageAccounts.needsReconnecting')}</span>}
                  {!l.relogin && l.hold === 'focus' && <span className="usage-account__chip is-focus">{L('ui.usageAccounts.inFocus')}</span>}
                  {!l.relogin && l.hold === 'frozen' && <span className="usage-account__chip is-frozen">{L('ui.usageAccounts.frozen')}</span>}
                  {l.relogin ? null : out ? (
                    <span className="usage-account__chip is-out">{L('ui.usageAccounts.usedUpForNow')}</span>
                  ) : (
                    next === l.id && !l.hold && <span className="usage-account__chip is-next" title={L('ui.usageAccounts.oneWithTheMostToSpendBefore')}>{L('ui.usageAccounts.nextInLine')}</span>
                  )}
                  {balancing && !l.hold && !l.relogin && !l.windows?.length && !check && <span className="usage-account__chip">{L('ui.usageAccounts.waitingForItsCheck')}</span>}
                  {stale && <span className="usage-account__chip">{L('ui.usageAccounts.couldntRefresh')}</span>}
                  {at && <span className="muted small">{L('ui.usageAccounts.atAt', { at })}</span>}
                  {note && <LoadLine note={note} />}
                </div>
                {l.relogin ? <Reconnect login={l} engine={engine} logins={logins} /> : <Hold login={l} engine={engine} logins={logins} out={out} />}
              </div>
              {l.windows?.length ? (
                <div className="usage-account__rings">
                  {l.windows.map((w) => (
                    <Ring key={w.minutes} label={windowLabel(w.minutes)} w={{ ...w, utilization: usedOf(w, now) }} />
                  ))}
                </div>
              ) : (
                <NoData id={l.id} engine={engine} state={check} />
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
