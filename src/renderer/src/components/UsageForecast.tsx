// The card above the Claude accounts: when the team runs out of them in the next 7 days, when one comes
// back, the one thing that helps most, and what the team has left drawn over the week.
import { L, locale } from '../../../shared/lang'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { allOut, backAt, bestMove, forecast, takesPart, type BestMove, type Forecast } from '../../../shared/account-forecast'
import { leftOf, type Login } from '../../../shared/accounts'
import type { SpendRate } from '../../../shared/types'
import { amAdmin, setAccountHold, useStore } from '../store'
import { nameOf } from './UsageAccountParts'

const HOUR = 3_600_000
const WEEK = 7 * 24 * HOUR
const PAUSED_AFTER = 12 * HOUR // with no spending for longer, "yesterday's pace" isn't yesterday's

// The day and the part of it, never an hour: "domingo à noite", "amanhã de manhã".
function when(at: number, now: number): string {
  const d = new Date(at)
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const day = d.toDateString() === new Date(now).toDateString() ? 'today' : d.toDateString() === tomorrow.toDateString() ? 'tomorrow' : 'other'
  const name = d.toLocaleDateString(locale(), { weekday: 'long' }).replace('-feira', '')
  const h = d.getHours()
  if (h < 6) return L('ui.usageForecast.dawn', { day, name })
  if (h < 12) return L('ui.usageForecast.morning', { day, name })
  if (h < 18) return L('ui.usageForecast.afternoon', { day, name })
  return L('ui.usageForecast.evening', { day, name })
}

interface Reading {
  now: number
  main: Forecast // at the 3-day average pace: what the card is about, and the chart
  day: Forecast // at yesterday's pace: only named in the sub line
  move: BestMove | null // at the 3-day average pace
}

function Chart({ data }: { data: Reading }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(800)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => e!.contentRect.width && setW(Math.round(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const { now, main } = data
  const x = (at: number): number => Math.min(w, Math.max(0, ((at - now) / WEEK) * w))
  const max = Math.max(1, ...main.line.map((p) => p.left))
  const y = (left: number): number => 66 - (left / max) * 50
  const days: { at: number; x: number; label: boolean }[] = []
  let labelled = 0 // where the last label starts; "today" sits at 0
  for (const d = new Date(now); ; ) {
    d.setHours(24, 0, 0, 0)
    if (d.getTime() - now > WEEK) break
    const at = x(d.getTime())
    const label = at + 5 - labelled >= 36 && at + 44 < w
    if (label) labelled = at + 5
    days.push({ at: d.getTime(), x: at, label })
  }
  const end = main.line[main.line.length - 1]
  const points = [...main.line.map((p) => `${x(p.at).toFixed(1)},${y(p.left).toFixed(1)}`), `${w},${y(end?.left ?? 0).toFixed(1)}`].join(' ')
  const stopX = main.stop === null ? 0 : Math.min(x(main.stop), w - 6)
  const bandW = Math.max(6, x(main.back ?? now + WEEK) - stopX) // a short band says it alone: its label would sit on the line
  return (
    <div ref={box} className="usage-forecast__chart">
      <svg viewBox={`0 0 ${w} 92`} role="img" aria-label={L('ui.usageForecast.chartLabel')}>
        <title>{L('ui.usageForecast.chartTitle')}</title>
        {days.map((d) => (
          <g key={d.at}>
            <line className="usage-forecast__day" x1={d.x} x2={d.x} y1="12" y2="66" />
            {d.label && <text x={d.x + 5} y="82">{new Date(d.at).toLocaleDateString(locale(), { weekday: 'short' }).replace('.', '')}</text>}
          </g>
        ))}
        <polygon className="usage-forecast__area" points={`0,66 ${points} ${w},66`} />
        <polyline className="usage-forecast__line" points={points} />
        {main.stop !== null && (
          <>
            <rect className="usage-forecast__band" x={stopX} y="63" width={bandW} height="6" rx="3" />
            {bandW >= 50 && <text className="usage-forecast__stopped" x={Math.min(stopX, w - 44)} y="56">{L('ui.usageForecast.stopped')}</text>}
          </>
        )}
        <text x="0" y="82">{L('ui.usageForecast.today')}</text>
      </svg>
    </div>
  )
}

// The one thing to do about a stop. Unfreezing is the admin's button; the others read what it would do.
function Action({ move, logins, lost, stoppedNow, now }: { move: BestMove; logins: Login[]; lost: number; stoppedNow: boolean; now: number }): ReactNode {
  const admin = useStore(amAdmin)
  const [busy, setBusy] = useState(false)
  if (move.kind === 'less') {
    // Already out, or nothing short of not working would do: there is no amount to name.
    if (stoppedNow || move.percent >= 100) return null
    return <div className="usage-forecast__act">{L('ui.usageForecast.less', { percent: move.percent })}</div>
  }
  const login = logins.find((l) => l.id === move.id)
  if (!login) return null
  const name = nameOf(login)
  // Whole hours, never 0 for a cut. A cut is over an hour, so the two ends can only round together by accident: split them.
  let from = Math.max(1, Math.round(lost))
  let to = Math.max(1, Math.round(move.lost))
  if (!move.avoids && from === to) {
    from = Math.max(1, Math.ceil(lost))
    to = Math.max(1, Math.floor(move.lost))
  }
  const text = stoppedNow
    ? leftOf(login, now) > 0
      ? L('ui.usageForecast.backNow')
      : L('ui.usageForecast.stopFallsFromTo', { from, to })
    : !admin
      ? move.avoids
        ? L('ui.usageForecast.unfreezingNameAvoids', { name })
        : L('ui.usageForecast.unfreezingNameCuts', { name, from, to })
      : move.avoids
        ? L('ui.usageForecast.avoidsTheStop')
        : L('ui.usageForecast.stopFallsFromTo', { from, to })
  if (!admin && stoppedNow) return null // theirs to read, not to do: the title already says it
  if (!admin) return <div className="usage-forecast__act">{text}</div>
  const label = L('ui.usageForecast.unfreezeName', { name })
  return (
    <div className="usage-forecast__act">
      <span>{text}</span>
      <button
        type="button"
        className="btn btn--primary btn--sm"
        disabled={busy}
        title={label}
        onClick={() => {
          setBusy(true)
          void setAccountHold('claude', move.id, null).finally(() => setBusy(false))
        }}
      >
        {busy && <span className="spinner" />}
        <span>{label}</span>
      </button>
    </div>
  )
}

export function UsageForecast({ logins, pace, now }: { logins: Login[]; pace?: SpendRate; now: number }): ReactNode {
  const taking = logins.filter((l) => takesPart(l))
  // The simulations run again only when what they read changes, or a minute goes by.
  const key = JSON.stringify([Math.floor(now / 60_000), pace?.day, pace?.avg, logins.map((l) => [l.id, l.type, l.hold, l.relogin, l.windows])])
  const data = useMemo<Reading | null>(() => {
    // Needs the 3-day average; a zero one means nothing was used lately, so there is no forecast.
    if (!taking.length || !pace || !(pace.avg > 0)) return null
    return { now, main: forecast(logins, pace.avg, now), day: forecast(logins, pace.day, now), move: bestMove(logins, pace.avg, now) }
  }, [key])
  if (!taking.length) return null
  // Out of every account taking part: shown whatever the pace; the chart only when there is one.
  const stoppedNow = allOut(logins, now)
  if (stoppedNow) {
    const back = backAt(logins, now)
    return (
      <div className="usage-forecast is-stop">
        <div className="usage-forecast__row">
          <div aria-live="polite">
            <p className="usage-forecast__title">{L('ui.usageForecast.stoppedNow')}</p>
            {back !== null && <p className="usage-forecast__sub">{L('ui.usageForecast.comesBack', { when: when(back, now) })}</p>}
          </div>
          {data?.move && <Action move={data.move} logins={logins} lost={data.main.lost} stoppedNow now={now} />}
        </div>
        {data && <Chart data={data} />}
      </div>
    )
  }
  if (!data || !pace)
    return (
      <div className="usage-forecast is-measuring">
        <p className="usage-forecast__sub">{pace ? L('ui.usageForecast.idle') : L('ui.usageForecast.measuring')}</p>
      </div>
    )
  const { main, day, move } = data
  const paused = data.now - pace.until > PAUSED_AFTER
  const title =
    main.stop === null
      ? L('ui.usageForecast.worksAllWeek')
      : paused
        ? L('ui.usageForecast.ifBackItStops', { when: when(main.stop, data.now) })
        : L('ui.usageForecast.itStops', { when: when(main.stop, data.now) })
  // No "yesterday" sentence while paused: that pace isn't recent.
  const sub: string[] = []
  if (main.stop === null) {
    sub.push(!paused && day.stop !== null ? L('ui.usageForecast.dayStops', { when: when(day.stop, data.now) }) : L('ui.usageForecast.alwaysSpare'))
  } else {
    const stopWhen = when(main.stop, data.now)
    if (main.back !== null) {
      const backWhen = when(main.back, data.now)
      sub.push(backWhen === stopWhen ? L('ui.usageForecast.comesBackSoon') : L('ui.usageForecast.comesBack', { when: backWhen }))
    }
    if (!paused) sub.push(day.stop === null ? L('ui.usageForecast.dayHolds') : L('ui.usageForecast.dayStops', { when: when(day.stop, data.now) }))
  }
  return (
    <div className={`usage-forecast${main.stop === null ? '' : ' is-stop'}`}>
      <div className="usage-forecast__row">
        <div aria-live="polite">
          <p className="usage-forecast__title">{title}</p>
          <p className="usage-forecast__sub">{sub.join(' ')}</p>
        </div>
        {move && <Action move={move} logins={logins} lost={main.lost} stoppedNow={false} now={data.now} />}
      </div>
      <Chart data={data} />
    </div>
  )
}
