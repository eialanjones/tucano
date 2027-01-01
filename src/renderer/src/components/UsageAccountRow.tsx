// A Claude account as one compact line: name, plan type, the 5 hours and the week, focus and freeze.
import { L } from '../../../shared/lang'
import { useState, type ReactNode } from 'react'
import { usedOf, type Login, type QuotaWindow } from '../../../shared/accounts'
import { looksStandard } from '../../../shared/account-forecast'
import { resetsIn } from '../../../shared/quota-window'
import type { AccountType } from '../../../shared/types'
import { amAdmin, setAccountType, useStore } from '../store'
import { Hold, holdNote, LoadLine, nameOf, NoData, Reconnect, type LoadNote } from './UsageAccountParts'

// One window as a small ring with its share and when it starts over. A window the account doesn't report is a dash.
function Mini({ label, w, now }: { label: string; w?: QuotaWindow; now: number }): ReactNode {
  if (!w) return <span className="usage-mini-none">–</span>
  const used = usedOf(w, now)
  const c = 2 * Math.PI * 11
  const tone = used >= 0.9 ? 'is-danger' : used >= 0.7 ? 'is-warn' : ''
  const reset = !w.resetsAt ? '' : w.resetsAt <= now ? L('ui.usageAccounts.alreadyReset') : `${L('ui.usage.resets')} ${resetsIn(w.resetsAt, now)}`
  return (
    <div className={`usage-mini ${tone}`}>
      <svg viewBox="0 0 26 26" aria-hidden="true">
        <circle className="usage-mini__track" cx="13" cy="13" r="11" />
        {used > 0 && <circle className="usage-mini__fill" cx="13" cy="13" r="11" strokeDasharray={c} strokeDashoffset={c * (1 - used)} />}
      </svg>
      <div>
        <span className="usage-mini__label">{label}</span>
        <b>{L('ui.usageAccounts.usedpctUsed', { usedPct: Math.round(used * 100) })}</b>
        {reset}
      </div>
    </div>
  )
}

// Premium or Standard: the admin picks it (the choice shows at once, locked while it saves), others read it.
function PlanType({ login, admin }: { login: Login; admin: boolean }): ReactNode {
  const [saving, setSaving] = useState<AccountType | null>(null)
  const type = saving ?? login.type ?? 'premium'
  if (!admin) return <span className="usage-row__type muted small">{type === 'standard' ? L('ui.usageAccounts.standard') : L('ui.usageAccounts.premium')}</span>
  // Not disabled while saving: that would drop keyboard focus; changes are ignored instead.
  return (
    <select
      className="usage-row__type usage-type"
      value={type}
      aria-busy={!!saving}
      aria-label={L('ui.usageAccounts.typeOfName', { name: nameOf(login) })}
      onChange={(e) => {
        if (saving) return
        const next = e.target.value as AccountType
        setSaving(next)
        void setAccountType('claude', login.id, next).finally(() => setSaving(null))
      }}
    >
      <option value="premium">{L('ui.usageAccounts.premium')}</option>
      <option value="standard">{L('ui.usageAccounts.standard')}</option>
    </select>
  )
}

// A Premium login read far past full: the admin's chip marks it Standard.
function LooksStandard({ login, admin }: { login: Login; admin: boolean }): ReactNode {
  const [busy, setBusy] = useState(false)
  if (!admin)
    return (
      <span className="usage-account__chip is-looks" title={L('ui.usageAccounts.whyLooksStandard')}>
        {L('ui.usageAccounts.looksStandard')}
      </span>
    )
  return (
    <button
      type="button"
      className="usage-account__chip is-looks"
      disabled={busy}
      title={L('ui.usageAccounts.whyLooksStandardClick')}
      aria-label={L('ui.usageAccounts.markNameStandard', { name: nameOf(login) })}
      onClick={() => {
        setBusy(true)
        void setAccountType('claude', login.id, 'standard').finally(() => setBusy(false))
      }}
    >
      {L('ui.usageAccounts.looksStandard')}
    </button>
  )
}

interface RowProps {
  login: Login
  logins: Login[]
  now: number
  out: boolean
  next: boolean
  check?: 'checking' | 'failed'
  stale: boolean
  waiting: boolean
  at: string
  note: LoadNote | null
}

export function UsageAccountRow({ login: l, logins, now, out, next, check, stale, waiting, at, note }: RowProps): ReactNode {
  const admin = useStore(amAdmin)
  const held = !l.relogin && l.hold
  return (
    <div className={`usage-account usage-row${l.relogin ? ' is-relogin' : l.hold ? ` is-${l.hold}` : ''}`} data-login={l.id || 'usual'}>
      <div className="usage-account__head">
        <strong className="usage-account__name" title={nameOf(l)}>{nameOf(l)}</strong>
        {l.relogin && <span className="usage-account__chip is-relogin" title={L('ui.usageAccounts.whyReconnect')}>{L('ui.usageAccounts.needsReconnecting')}</span>}
        {held === 'focus' && <span className="usage-account__chip is-focus" title={holdNote(l, out)}>{L('ui.usageAccounts.inFocus')}</span>}
        {held === 'frozen' && <span className="usage-account__chip is-frozen" title={holdNote(l, out)}>{L('ui.usageAccounts.frozen')}</span>}
        {l.relogin ? null : out ? (
          <span className="usage-account__chip is-out">{L('ui.usageAccounts.usedUpForNow')}</span>
        ) : (
          next && !l.hold && <span className="usage-account__chip is-next" title={L('ui.usageAccounts.oneWithTheMostToSpendBefore')}>{L('ui.usageAccounts.nextInLine')}</span>
        )}
        {looksStandard(l, now) && <LooksStandard login={l} admin={admin} />}
        {waiting && <span className="usage-account__chip">{L('ui.usageAccounts.waitingForItsCheck')}</span>}
        {stale && <span className="usage-account__chip">{L('ui.usageAccounts.couldntRefresh')}</span>}
        {at && <span className="muted small">{L('ui.usageAccounts.atAt', { at })}</span>}
        {note && <LoadLine note={note} />}
      </div>
      <PlanType login={l} admin={admin} />
      {l.windows?.length ? (
        <>
          <Mini label={L('ui.usageAccounts.fiveHours')} w={l.windows.find((w) => w.minutes === 300)} now={now} />
          <Mini label={L('ui.usageAccounts.week')} w={l.windows.find((w) => w.minutes === 10_080)} now={now} />
        </>
      ) : (
        <div className="usage-row__nodata">
          <NoData id={l.id} engine="claude" state={check} />
        </div>
      )}
      <div className={l.relogin ? 'usage-row__relogin' : 'usage-row__actions'}>
        {l.relogin ? <Reconnect login={l} engine="claude" logins={logins} /> : <Hold login={l} engine="claude" logins={logins} out={out} compact />}
      </div>
    </div>
  )
}
