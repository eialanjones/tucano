// The panel under the toucan in a Mac's menu bar (src/main/tray-panel.ts): first whether the
// subscriptions last until they reset, then each one's windows against an even pace, then what
// today and the last 30 days would cost on the API, and the way into the app.
import { StrictMode, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/opsz.css'
import '../styles.css'
import './tray.css'
import { L, locale, setLang } from '../../../shared/lang'
import { trayBlocks, windowMeter, type TrayBlock, type TrayLogin, type TrayMeter, type TrayUsage } from '../../../shared/tray-usage'
import type { Lang } from '../../../shared/lang'

interface PanelData {
  language: Lang
  usage?: TrayUsage
  refreshing?: boolean
  unavailable?: boolean
}
declare global {
  interface Window {
    trayPanel: { onData: (cb: (data: PanelData) => void) => void; refresh: () => void; open: () => void; size: (height: number) => void }
  }
}

const ENGINE_NAMES = { claude: 'Claude', codex: 'Codex' } as const
const STALE_MS = 3 * 60 * 60_000 // a reading this old is pointed out in the accounts list

const windowName = (minutes: number): string =>
  minutes === 300 ? L('ui.tray.fiveHourSession') : minutes === 10_080 ? L('ui.leve.numbers.week') : minutes % 1440 === 0 ? L('ui.tray.nDays', { n: minutes / 1440 }) : L('ui.tray.nHours', { n: Math.round(minutes / 60) })
const windowWord = (minutes: number): string => (minutes === 300 ? L('ui.tray.theSession') : minutes === 10_080 ? L('ui.tray.theWeek') : windowName(minutes).toLowerCase())

function when(t: number, now: number): string {
  const d = new Date(t)
  const hm = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  const day = new Date(now)
  if (d.toDateString() === day.toDateString()) return L('ui.tray.todayAtTime', { time: hm })
  day.setDate(day.getDate() + 1)
  if (d.toDateString() === day.toDateString()) return L('ui.tray.tomorrowAtTime', { time: hm })
  return L('ui.tray.dayAtTime', { day: d.toLocaleDateString(locale(), { weekday: 'long' }), time: hm })
}
function ago(t: number, now: number): string {
  const min = Math.max(0, Math.round((now - t) / 60_000))
  if (min < 1) return L('ui.ui.justNow')
  return min < 60 ? L('ui.tray.nMinAgo', { n: min }) : L('ui.tray.nHAgo', { n: Math.floor(min / 60) })
}
const usd = (v: number): string => `US$ ${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
function tokens(n: number): string {
  if (n >= 1e9) return L('ui.tray.nBillionTokens', { n: (n / 1e9).toLocaleString(locale(), { maximumFractionDigits: 2 }) })
  if (n >= 1e6) return L('ui.tray.nMillionTokens', { n: (n / 1e6).toLocaleString(locale(), { maximumFractionDigits: 1 }) })
  return L('ui.tray.nTokens', { n: n.toLocaleString(locale()) })
}
const used = (m: { used: number }): string => L('ui.tray.pctUsed', { n: Math.round(m.used * 100) })
const note = (m: TrayMeter): string => (m.spare > 0 ? L('ui.tray.pctToSpare', { n: m.spare }) : m.over ? L('ui.tray.pctOverThePace', { n: -m.spare }) : L('ui.usageAccounts.onPace'))

function Bar({ used, pace, over }: { used: number; pace: number; over: boolean }): ReactNode {
  return (
    <span className={`usage-pace__bar${over ? ' is-warn' : ''}`}>
      <i style={{ width: `${(used * 100).toFixed(1)}%` }} />
      <em style={{ left: `${(pace * 100).toFixed(1)}%` }} />
    </span>
  )
}

function Verdict({ blocks, now }: { blocks: TrayBlock[]; now: number }): ReactNode {
  const over = blocks.flatMap((b) => b.meters.filter((m) => m.over).map((m) => ({ b, m })))
  const fine = blocks.flatMap((b) => b.meters.filter((m) => !m.over))
  const first = over[0]
  const several = blocks.length > 1
  const sentence = first
    ? [
        L('ui.tray.windowSpentFasterThanTime', { several, engine: ENGINE_NAMES[first.b.engine], window: windowWord(first.m.minutes) }).replace(/^./, (c) => c.toUpperCase()),
        fine.length && !several ? L('ui.tray.windowHasRoomToSpare', { window: windowWord(fine[0]!.minutes).replace(/^./, (c) => c.toUpperCase()) }) : '',
        first.m.next ? L('ui.tray.resetsWhen', { when: when(first.m.next, now) }) : ''
      ]
        .filter(Boolean)
        .join(' ')
    : L('ui.tray.atThisPaceTheUseLasts')
  return (
    <div className={`tray-verdict${first ? ' is-warn' : ''}`}>
      <span className={`usage-pace__verdict${first ? ' is-warn' : ''}`}>{first ? L('ui.usageAccounts.overThePace') : L('ui.usageAccounts.lastsUntilReset')}</span>
      <p>{sentence}</p>
    </div>
  )
}

function Accounts({ logins, now }: { logins: TrayLogin[]; now: number }): ReactNode {
  const [open, setOpen] = useState(false)
  const lengths = [...new Set(logins.flatMap((l) => l.windows?.filter((w) => w.resetsAt > 0).map((w) => w.minutes) ?? []))].sort((a, b) => a - b)
  const shown = lengths.filter((_, i) => i === 0 || i === lengths.length - 1)
  return (
    <>
      <button type="button" className="tray-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
        {L('ui.tray.seeEachAccount')}
      </button>
      {open && (
        <div className="tray-accounts">
          <div className="tray-account tray-account--head">
            <span />
            {shown.map((m) => (
              <span key={m}>{m === 300 ? L('ui.tray.fiveHours') : windowName(m)}</span>
            ))}
          </div>
          {logins.map((l, i) => {
            const stale = !!l.at && now - l.at > STALE_MS
            return (
              <div key={i} className="tray-account">
                <span className="tray-account__name">
                  {l.name || L('ui.usageAccounts.usualOne')}
                  {stale && <em> · {ago(l.at!, now)}</em>}
                </span>
                {shown.map((m) => {
                  const w = l.windows?.find((x) => x.minutes === m && x.resetsAt > 0)
                  if (!w) return <span key={m} className="tray-account__none">{L('ui.tray.noData')}</span>
                  const meter = windowMeter(w, now)
                  return (
                    <span key={m} title={L('ui.tray.accountMeterTitle', { window: windowName(m), used: used(meter), note: note(meter) })}>
                      <Bar used={meter.used} pace={meter.pace} over={meter.over} />
                    </span>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

function Block({ block, logins, now }: { block: TrayBlock; logins: TrayLogin[]; now: number }): ReactNode {
  const many = block.logins > 1
  return (
    <section className="tray-sub">
      <div className="tray-sub__head">
        <b>{ENGINE_NAMES[block.engine]}</b>
        <span>{block.summed ? L('ui.tray.sumOfNAccounts', { n: block.logins }) : many ? L('ui.tray.theMostUsedAccount') : L('ui.tray.oneAccount')}</span>
      </div>
      {block.meters.map((m) => (
        <div key={m.minutes} className="tray-meter" title={L('ui.usageAccounts.greenLineIsThePaceWhereUsage')}>
          <div className="tray-meter__top">
            <b>{windowName(m.minutes)}</b>
            <span>{used(m)}</span>
          </div>
          <Bar used={m.used} pace={m.pace} over={m.over} />
          <div className="tray-meter__bottom">
            <span className={m.over ? 'is-warn' : m.spare > 0 ? 'is-ok' : ''}>{note(m)}</span>
            {!!m.next && <span>{m.together || !block.summed ? L('ui.tray.resetsLowerWhen', { when: when(m.next, now) }) : L('ui.tray.firstAccountResetsWhen', { when: when(m.next, now) })}</span>}
          </div>
        </div>
      ))}
      {many && <Accounts logins={logins} now={now} />}
    </section>
  )
}

function Spend({ usage }: { usage: TrayUsage }): ReactNode {
  const today = usage.days.at(-1)
  if (!today) return null
  const label = usage.costLabel === 'worth' ? L('ui.tray.worthOnTheApi') : usage.costLabel === 'billed' ? L('ui.tray.apiCost') : L('ui.tray.listPrice')
  const peak = Math.max(...usage.days.map((d) => d.usd), 0.01)
  return (
    <>
      <hr className="tray-sep" />
      <div className="tray-stats">
        <div>
          <small>{L('ui.approvalHistory.today')} · {label}</small>
          <strong>{usd(today.usd)}</strong>
          <span>{tokens(today.tokens)}</span>
        </div>
        <div>
          <small>{L('ui.tray.thirtyDays')} · {label}</small>
          <strong>{usd(usage.days.reduce((a, d) => a + d.usd, 0))}</strong>
          <span>{tokens(usage.days.reduce((a, d) => a + d.tokens, 0))}</span>
        </div>
      </div>
      <div className="tray-chart" role="img" aria-label={L('ui.tray.valuePerDayOverTheLast30')}>
        {usage.days.map((d, i) => (
          <i key={d.start} className={i === usage.days.length - 1 ? 'is-today' : ''} style={{ height: `${Math.max(4, (d.usd / peak) * 100)}%` }} title={`${new Date(d.start).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })}: ${usd(d.usd)}`} />
        ))}
      </div>
      <div className="tray-chart__axis">
        <span>{new Date(usage.days[0]!.start).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })}</span>
        <span>{L('ui.board.today')}</span>
      </div>
    </>
  )
}

let subscribed = false
function Panel(): ReactNode {
  const [data, setData] = useState<PanelData | null>(null)
  const [now, setNow] = useState(Date.now())
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (subscribed) return // StrictMode runs this twice in development
    subscribed = true
    window.trayPanel.onData((d) => {
      setLang(d.language)
      if (d.usage) {
        const theme = d.usage.theme
        if (theme === 'system') delete document.documentElement.dataset.theme
        else document.documentElement.dataset.theme = theme
      }
      // Transitions start once the theme is the app's, so opening doesn't fade from the system's.
      requestAnimationFrame(() => (document.documentElement.dataset.ready = ''))
      setNow(Date.now())
      setData(d)
    })
  }, [])
  // The window is as tall as what it shows.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const tell = (): void => window.trayPanel.size(Math.ceil(el.getBoundingClientRect().height) + 2)
    tell()
    const watch = new ResizeObserver(tell)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const usage = data?.usage
  const blocks = usage ? trayBlocks(usage, now) : []
  const read = usage ? Math.max(0, ...usage.engines.flatMap((e) => e.logins.map((l) => l.at ?? 0))) : 0
  return (
    <div ref={root} className="tray-panel">
      <header className="tray-head">
        <img src="./favicon.png" alt="" />
        <strong>{L('ui.tray.subscriptions')}</strong>
        <span className="tray-head__read">
          {data?.refreshing ? L('ui.tray.reading') : read ? L('ui.tray.readAgo', { ago: ago(read, now) }) : ''}
          <button type="button" className={`tray-icon-btn${data?.refreshing ? ' is-spinning' : ''}`} title={L('ui.tray.readAgain')} aria-label={L('ui.tray.readAgain')} disabled={!usage || data?.refreshing} onClick={() => window.trayPanel.refresh()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
          </button>
        </span>
      </header>
      {!data ? (
        <div className="tray-empty">
          <span className="tray-skeleton" />
          <span className="tray-skeleton" />
          <span className="tray-skeleton tray-skeleton--short" />
        </div>
      ) : !usage ? (
        <p className="tray-empty">{L('ui.rpc.tucanoIsStillStartingTry')}</p>
      ) : (
        <>
          {blocks.length ? (
            <Verdict blocks={blocks} now={now} />
          ) : (
            <p className="tray-empty">{L('ui.tray.noSubscriptionHasReportedItsUse')}</p>
          )}
          {blocks.map((b) => (
            <Block key={b.engine} block={b} logins={usage.engines.find((e) => e.engine === b.engine)?.logins ?? []} now={now} />
          ))}
          <Spend usage={usage} />
        </>
      )}
      <button type="button" className="tray-open" onClick={() => window.trayPanel.open()}>
        {L('ui.tray.openTucano')}
      </button>
      <p className="tray-hint">{L('ui.tray.rightClickTheToucanForTheUsual')}</p>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Panel />
  </StrictMode>
)
