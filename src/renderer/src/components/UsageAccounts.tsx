// Uso e limites, per account: every signed-in login of a harness with its own windows, and which
// one a reply goes to next when the accounts are balanced. Claude's also says when the team runs out.
import { L, locale } from '../../../shared/lang'
import { useEffect, useState, type ReactNode } from 'react'
import { checkKey, leftOf, loginsOf, PACE_MIN_USED, PACE_OVER, paceOf, pickLogin, usedOf, type Login } from '../../../shared/accounts'
import type { AccountEngine } from '../../../shared/types'
import type { EngineId } from '../store'
import { amAdmin, checkAccount, useStore } from '../store'
import { Ring, windowLabel } from './Usage'
import { Icon } from './ui'
import { Hold, LoadLine, loadNoteOf, nameOf, NoData, Reconnect } from './UsageAccountParts'
import { UsageAccountRow } from './UsageAccountRow'
import { UsageForecast } from './UsageForecast'

export { loadNoteOf, type LoadNote } from './UsageAccountParts'

// More than one login: the usual one is then listed in AccountsQuota, not in its own section. One left with a
// hold on it is listed too: that is where the hold comes off.
const listed = (logins: Login[]): boolean => logins.length > 1 || logins.some((l) => l.hold)
export const useManyLogins = (engine: EngineId): boolean => useStore((s) => listed(loginsOf(s.settings, engine)))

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

export function AccountsQuota({ engine }: { engine: EngineId }): ReactNode {
  const settings = useStore((s) => s.settings)
  const logins = loginsOf(settings, engine)
  // Draw again every minute: resets come and the forecast moves while the page stays open.
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])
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
        {balancing && !claude && <Pace logins={logins} now={now} total={logins.length} />}
      </h2>
      <div className={claude ? 'usage-claude' : undefined}>
        {claude && balancing && <UsageForecast logins={logins} pace={settings.accountPace} now={now} />}
        {claude && (
          <div className="usage-cols" aria-hidden="true">
            <span />
            <span>{L('ui.usageAccounts.type')}</span>
            <span>{L('ui.usageAccounts.fiveHourWindow')}</span>
            <span>{L('ui.usageAccounts.week')}</span>
            <span />
          </div>
        )}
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
            if (claude)
              return <UsageAccountRow key={l.id} login={l} logins={logins} now={now} out={out} next={next === l.id} check={check} stale={stale} waiting={balancing && !l.hold && !l.relogin && !l.windows?.length && !check} at={at} note={note} />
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
      </div>
    </section>
  )
}
