// The rows under the pacotes in Settings › Avisos. Each opens in place and saves on every change.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { activeMutes, levelLabel, type AgentLevel, type AttentionPrefs, type Channel, type NoticeRow, type NoticeType } from '../../../../shared/attention'
import { flowOn } from '../../../../shared/types'
import { call } from '../../rpc'
import { useStore } from '../../store'
import { Select } from '../Select'
import { Toggle } from '../Pages'
import { ago } from '../ui'
import { savePrefs, setMute, type PrefsInfo } from './attention-data'
import { Check, Fold, Line, Seg } from './attention-parts'
import { noticeLabel } from './AttentionTypes'

const browserTz = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

// "America/Sao_Paulo" reads as "Sao Paulo (America)": the city with its spaces, the region in brackets.
// The value stays the zone's own name.
const zoneLabel = (zone: string): string => {
  const parts = zone.split('/')
  const city = (parts[parts.length - 1] ?? zone).replace(/_/g, ' ')
  return parts.length > 1 ? `${city} (${parts[0]})` : city
}

// The zones the browser knows, with the person's own added when the list lacks it.
function zones(current: string): { value: string; label: string }[] {
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
  const list = all.includes(current) ? all : [current, ...all]
  return list.map((z) => ({ value: z, label: zoneLabel(z) }))
}

// What may pass during quiet hours: the things a person would still want to be woken for.
const MAY_PASS: NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'raised_hand', 'failed', 'direct_message']

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }): ReactNode {
  return <input type="time" className="input input--short" aria-label={label} value={value} onChange={(e) => HHMM.test(e.target.value) && onChange(e.target.value)} />
}

export function QuietRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const flow = useStore((x) => flowOn(x.settings))
  const q = prefs.quiet
  const set = (patch: Partial<NonNullable<AttentionPrefs['quiet']>>): void => {
    if (q) void savePrefs({ quiet: { ...q, ...patch } })
  }
  return (
    <Fold label={L('ui.attention.attentionRows.quietHours')} sub={L('ui.attention.attentionRows.duringTheseHoursOnlyWhat')} value={q ? `${q.from} ${L('ui.attention.attentionRows.to')} ${q.to}` : L('ui.attention.attentionRows.off')}>
      <Line label={L('ui.attention.attentionRows.turnQuietHoursOn')}>
        <Toggle on={!!q} label={L('ui.attention.attentionRows.quietHours')} onChange={(on) => void savePrefs({ quiet: on ? { from: '22:00', to: '07:00', tz: browserTz(), allow: ['approval_risk'] } : null })} />
      </Line>
      {q && (
        <>
          <Line label={L('ui.attention.attentionRows.startsAt')}>
            <TimeField label={L('ui.attention.attentionRows.startsAt')} value={q.from} onChange={(from) => set({ from })} />
          </Line>
          <Line label={L('ui.attention.attentionRows.endsAt')}>
            <TimeField label={L('ui.attention.attentionRows.endsAt')} value={q.to} onChange={(to) => set({ to })} />
          </Line>
          <Line label={L('ui.attention.attentionRows.timeZone')}>
            <Select options={zones(q.tz)} value={q.tz} searchable onChange={(tz) => tz && set({ tz })} />
          </Line>
          <div className="att-sub">{L('ui.attention.attentionRows.whatCanGetThrough')}</div>
          <div className="att-checks">
            {MAY_PASS.map((t) => (
              <Check key={t} label={noticeLabel(t, flow)} on={q.allow.includes(t)} onChange={(on) => set({ allow: on ? [...q.allow, t] : q.allow.filter((x) => x !== t) })} />
            ))}
          </div>
        </>
      )}
    </Fold>
  )
}

export function DigestRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const d = prefs.digest
  return (
    <Fold label={L('ui.attention.attentionRows.dailySummary')} sub={L('ui.attention.attentionRows.oneNoticeWithWhatMovedAnd')} value={d ? L('ui.attention.attentionRows.everyDayAtAt', { at: d.at }) : L('ui.attention.attentionRows.off')}>
      <Line label={L('ui.attention.attentionRows.getTheSummary')}>
        <Toggle on={!!d} label={L('ui.attention.attentionRows.dailySummary')} onChange={(on) => void savePrefs({ digest: on ? { at: '18:00', tz: browserTz() } : null })} />
      </Line>
      {d && (
        <Line label={L('ui.attention.attentionRows.time')}>
          <TimeField label={L('ui.attention.attentionRows.summaryTime')} value={d.at} onChange={(at) => void savePrefs({ digest: { ...d, at } })} />
        </Line>
      )}
    </Fold>
  )
}

const BATCH = (): { value: string; label: string }[] => [
  { value: '0', label: L('ui.attention.attentionRows.oneByOne') },
  { value: '30', label: L('ui.attention.attentionRows.n30Min') },
  { value: '60', label: L('ui.attention.attentionRows.n1Hour') },
  { value: '120', label: L('ui.attention.attentionRows.n2Hours') },
  { value: '240', label: L('ui.attention.attentionRows.n4Hours') }
]

export function BatchRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const now = BATCH().find((b) => b.value === String(prefs.batchMinutes))
  return (
    <Fold label={L('ui.attention.attentionRows.groupCalmNotices')} sub={L('ui.attention.attentionRows.insteadOfOneByOneARoundup')} value={now?.label}>
      <Line label={L('ui.attention.attentionRows.groupEvery')}>
        <Select options={BATCH()} value={String(prefs.batchMinutes)} onChange={(v) => v && void savePrefs({ batchMinutes: Number(v) as AttentionPrefs['batchMinutes'] })} />
      </Line>
    </Fold>
  )
}

export function PresenceRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  return (
    <Fold label={L('ui.attention.attentionRows.conversationOpenOnTheComputer')} value={prefs.presence ? L('ui.attention.attentionRows.on') : L('ui.attention.attentionRows.off')}>
      <Line label={L('ui.attention.attentionRows.ifYouAreAlreadyReadingHere')}>
        <Toggle on={prefs.presence} label={L('ui.attention.attentionRows.conversationOpenOnTheComputer')} onChange={(presence) => void savePrefs({ presence })} />
      </Line>
    </Fold>
  )
}

export function EscalateRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const opts: { value: `${AttentionPrefs['escalateHours']}`; label: string }[] = [
    { value: '0', label: L('ui.attention.attentionRows.never') },
    { value: '2', label: '2 h' },
    { value: '4', label: '4 h' },
    { value: '8', label: '8 h' }
  ]
  const now = opts.find((o) => o.value === String(prefs.escalateHours))
  return (
    <Fold label={L('ui.attention.attentionRows.remindMeIfIDontAnswer')} sub={L('ui.attention.attentionRows.onceIfSomethingKeepsWaiting')} value={now?.label}>
      <Line label={L('ui.attention.attentionRows.waitBeforeReminding')}>
        <Seg label={L('ui.attention.attentionRows.remindMe')} value={String(prefs.escalateHours) as `${AttentionPrefs['escalateHours']}`} options={opts} onChange={(v) => void savePrefs({ escalateHours: Number(v) as AttentionPrefs['escalateHours'] })} />
      </Line>
    </Fold>
  )
}

const CHANNELS = (): { id: Channel; label: string; missing: string }[] => [
  { id: 'desktop', label: L('ui.attention.attentionRows.computer'), missing: L('ui.attention.attentionRows.onlyWorksInTheDesktopApp') },
  { id: 'phone', label: L('ui.attention.attentionRows.phone'), missing: L('ui.attention.attentionRows.connectYourPhoneInPhoneAnd') },
  { id: 'watch', label: L('ui.attention.attentionRows.watch'), missing: L('ui.attention.attentionRows.noWatchConnectedYet') },
  { id: 'telegram', label: 'Telegram', missing: L('ui.attention.attentionRows.telegramIsNotConnectedYet') }
]

export function ChannelsRow({ info, test }: { info: PrefsInfo; test?: ReactNode }): ReactNode {
  const { prefs, available } = info
  const on = CHANNELS().filter((c) => prefs.channels[c.id] && available[c.id]).length
  return (
    <Fold label={L('ui.attention.attentionRows.whereToNotify')} sub={L('ui.attention.attentionRows.computerPhoneWatchAndTelegram')} value={L('ui.attention.attentionRows.onOn', { on })}>
      {CHANNELS().map((c) => (
        <Line key={c.id} label={c.label} {...(!available[c.id] ? { sub: c.missing } : c.id === 'phone' ? { sub: L('ui.attention.attentionRows.phoneOnlyGetsWhatCallsYou') } : {})}>
          <Toggle on={prefs.channels[c.id] && available[c.id]} disabled={!available[c.id]} label={c.label} onChange={(v) => void savePrefs({ channels: { ...prefs.channels, [c.id]: v } })} />
        </Line>
      ))}
      <Line label={L('ui.attention.attentionRows.sounds')} sub={L('ui.attention.attentionRows.soundWhenSomethingCallsYou')}>
        <Toggle on={prefs.sounds} label={L('ui.attention.attentionRows.sounds')} onChange={(sounds) => void savePrefs({ sounds })} />
      </Line>
      <p className="note">{L('ui.attention.attentionRows.toChoosePerDeviceSettings')}</p>
      {test}
    </Fold>
  )
}

export function AgentsRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const agents = useStore((s) => s.agents.filter((a) => !a.deleted && !a.archived))
  const opts: { value: AgentLevel; label: string }[] = [
    { value: 'priority', label: L('ui.attention.attentionRows.priority') },
    { value: 'normal', label: L('ui.attention.attentionRows.normal') },
    { value: 'quiet', label: L('ui.attention.attentionRows.quiet') }
  ]
  const set = (id: string, level: AgentLevel): void => {
    const next = { ...prefs.agents }
    if (level === 'normal') delete next[id]
    else next[id] = level
    void savePrefs({ agents: next })
  }
  const changed = Object.values(prefs.agents ?? {}).length
  return (
    <Fold label={L('ui.attention.attentionRows.byAgent')} sub={L('ui.attention.attentionRows.quietOnlyCallsWhenItReally')} value={changed ? L('ui.attention.attentionRows.changedAdjusted', { changed }) : undefined}>
      {agents.length === 0 && <p className="note">{L('ui.attention.attentionRows.youHaveNoAgentsYet')}</p>}
      {agents.map((a) => (
        <Line key={a.id} label={a.name}>
          <Seg label={a.name} value={prefs.agents?.[a.id] ?? 'normal'} options={opts} onChange={(l) => set(a.id, l)} />
        </Line>
      ))}
    </Fold>
  )
}

export function MutesRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const flow = useStore((x) => flowOn(x.settings))
  const agents = useStore((s) => s.agents)
  const conversations = useStore((s) => s.conversations)
  const list = activeMutes(prefs, Date.now())
  const name = (m: (typeof list)[number]): string => {
    if (m.kind === 'agent') return agents.find((a) => a.id === m.id)?.name ?? L('ui.attention.attentionRows.agent')
    if (m.kind === 'type') return noticeLabel(m.id as NoticeType, flow)
    const c = conversations.find((x) => x.id === m.id)
    return c ? (c.kind === 'channel' ? `#${c.name}` : (agents.find((a) => a.id === c.name)?.name ?? L('ui.attention.attentionRows.conversation'))) : L('ui.attention.attentionRows.conversation')
  }
  const until = (m: (typeof list)[number]): string =>
    m.until === null ? L('ui.attention.attentionRows.untilYouTurnItBackOn') : L('ui.attention.attentionRows.untilValue', { value: new Date(m.until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })
  return (
    <Fold label={L('ui.attention.attentionRows.mutedNow')} value={list.length ? String(list.length) : L('ui.attention.attentionRows.none')}>
      {list.length === 0 && <p className="note">{L('ui.attention.attentionRows.nothingMutedToMuteUseThe')}</p>}
      {list.map((m) => (
        <Line key={`${m.kind}:${m.id}`} label={name(m)} sub={until(m)}>
          <button className="btn btn--sm" onClick={() => void setMute(m.kind, m.id, null)}>
            {L('ui.attention.attentionRows.turnBackOn')}
          </button>
        </Line>
      ))}
    </Fold>
  )
}

export function RecentRow({ recent, onWhy }: { recent: NoticeRow[] | null; onWhy: (id: string) => void }): ReactNode {
  const [more, setMore] = useState<NoticeRow[]>([])
  const [done, setDone] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const rows = [...(recent ?? []), ...more]
  const last = rows[rows.length - 1]
  const showMore = (): void => {
    if (!last || busy) return
    setBusy(true)
    setFailed(false)
    call('noticeRecent', { before: last.at }).then(
      (r) => {
        setMore((cur) => [...cur, ...r])
        setDone(r.length === 0)
      },
      () => setFailed(true)
    ).finally(() => setBusy(false))
  }
  return (
    <Fold label={L('ui.attention.attentionRows.recentNotices')} sub={L('ui.attention.attentionRows.whatReachedYouAndWhy')}>
      {recent === null && <div className="att-skel att-skel--row" />}
      {recent !== null && rows.length === 0 && <p className="note">{L('ui.attention.attentionRows.noNoticeHasArrivedYet')}</p>}
      {rows.map((r) => (
        <div key={r.id} className="att-recent">
          <div className="att-recent__text">
            <b>{r.title}</b>
            <span>{ago(r.at)}</span>
            <button className="link" onClick={() => onWhy(r.id)}>
              {L('ui.attention.attentionRows.whyDidIGetThis')}
            </button>
          </div>
          <span className={`att-chip att-chip--${r.level}`}>{levelLabel(r.level)}</span>
        </div>
      ))}
      {rows.length >= 20 && !done && (
        <button className="btn btn--sm" disabled={busy} onClick={showMore}>
          {failed ? L('ui.attention.attentionRows.couldntLoadMoreTryAgain') : L('ui.attention.attentionRows.showMore')}
        </button>
      )}
    </Fold>
  )
}
