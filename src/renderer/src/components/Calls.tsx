// The number's "Ligações" card: an agent answers whoever calls the number, with a voice service's voice.
// Every change saves as soon as it is made (one save after another); a failure goes back and says why.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { CALL_LIMITS, GREETING_MAX, VOICE_PROVIDERS, clampCallSettings, type CallHours, type CallSetupStep, type CallSettings, type CallsState } from '../../../shared/calls'
import type { WhatsAppNumber } from '../../../shared/whatsapp'
import { call } from '../rpc'
import { navigate, useStore, type Agent } from '../store'
import { confirmDialog } from './Dialogs'
import { Card, Toggle } from './Pages'
import { Select } from './Select'
import { AgentAvatar, Icon } from './ui'
import { DraftText, errText, LimitRow, phoneText } from './WhatsAppParts'

const STEPS: CallSetupStep[] = ['connector', 'attendant', 'number', 'done']

// This computer's time zone: the hours mean the person's clock, not the server's.
const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone
// "America/Sao_Paulo" shows as "Sao Paulo".
const cityOf = (zone: string): string => (zone.split('/').pop() ?? zone).replace(/_/g, ' ')

// Sunday first, like the days in the settings.
const dayNames = (): string[] => [L('ui.calls.sun'), L('ui.calls.mon'), L('ui.calls.tue'), L('ui.calls.wed'), L('ui.calls.thu'), L('ui.calls.fri'), L('ui.calls.sat')]

export function CallsCard({ n, agents }: { n: WhatsAppNumber; agents: Agent[] }): ReactNode {
  // Only the official API takes calls: no question is asked of the core for a QR number.
  if (n.kind === 'qr')
    return (
      <Card title={L('ui.calls.calls')}>
        <p className="muted small">{L('ui.calls.callsOnlyExistOnANumberOf')}</p>
      </Card>
    )
  return <CallsBody n={n} agents={agents} />
}

function CallsBody({ n, agents }: { n: WhatsAppNumber; agents: Agent[] }): ReactNode {
  const rev = useStore((s) => s.whatsappRev)
  const team = useStore((s) => s.settings.workspaceName)
  const service = VOICE_PROVIDERS.elevenlabs
  // Whether the voice service's connector is there and connected right now, as the connector list says.
  const inStore = useStore((s) => s.connectors.find((c) => c.url?.includes(service.connector))?.status === 'connected')

  const [state, setState] = useState<CallsState | null>(null)
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'enable' | 'disable'>('')
  const [saved, setSaved] = useState(false)
  const alive = useRef(true)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The newest copy: every change starts from it, never from one captured earlier.
  const latest = useRef<CallsState | null>(null)
  const seq = useRef(0)
  const pending = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(savedTimer.current)
    }
  }, [])

  const apply = (next: CallsState): void => {
    // Anything asked before this answer must not overwrite it.
    seq.current++
    latest.current = next
    setState(next)
    setReadError('')
  }

  // The latest answer wins. While a save is on its way the screen keeps what the person just changed.
  const load = useCallback(async (): Promise<void> => {
    const mine = ++seq.current
    try {
      const next = await call('callsState', { id: n.id })
      if (!alive.current || mine !== seq.current || pending.current > 0) return
      latest.current = next
      setState(next)
      setReadError('')
    } catch (e) {
      if (alive.current && mine === seq.current) setReadError(errText(e))
    }
  }, [n.id])
  useEffect(() => {
    void load()
  }, [rev, load, inStore])

  const save = (patch: Partial<CallSettings>): void => {
    const cur = latest.current
    if (!cur) return
    const merged = clampCallSettings({ ...cur.settings, ...patch })
    const diff: Record<string, unknown> = {}
    for (const k of Object.keys(merged) as (keyof CallSettings)[]) if (JSON.stringify(merged[k]) !== JSON.stringify(cur.settings[k])) diff[k] = merged[k]
    // Only what changed goes; nothing changed, nothing is sent.
    if (Object.keys(diff).length === 0) return
    const optimistic: CallsState = { ...cur, settings: merged }
    latest.current = optimistic
    setState(optimistic)
    setError('')
    pending.current++
    const run = async (): Promise<void> => {
      let failed = false
      try {
        const kept = await call('callsUpdate', { id: n.id, settings: diff as Partial<CallSettings> })
        // Only the last save in line shows the core's copy; an earlier one would hide the changes still waiting.
        if (pending.current === 1 && alive.current) apply(kept)
        if (alive.current) {
          setSaved(true)
          clearTimeout(savedTimer.current)
          savedTimer.current = setTimeout(() => setSaved(false), 1800)
        }
      } catch (e) {
        failed = true
        if (alive.current) setError(errText(e))
      } finally {
        pending.current--
      }
      if (failed && alive.current) void load()
    }
    queue.current = queue.current.then(run, run)
  }

  const enable = async (): Promise<void> => {
    setBusy('enable')
    setError('')
    try {
      const next = await call('callsEnable', { id: n.id })
      if (alive.current) apply(next)
    } catch (e) {
      if (alive.current) {
        setError(errText(e))
        void load()
      }
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const disable = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: L('ui.calls.turnCallsOff'),
      body: L('ui.calls.whoeverCallsThisNumberIs'),
      confirm: L('ui.calls.turnCallsOff2'),
      danger: true
    })
    if (!ok) return
    setBusy('disable')
    setError('')
    try {
      const next = await call('callsDisable', { id: n.id })
      if (alive.current) apply(next)
    } catch (e) {
      if (alive.current) {
        setError(errText(e))
        void load()
      }
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const title = L('ui.calls.calls')
  const lead = L('ui.calls.agentAnswersWhoeverCalls')

  if (!state)
    return readError ? (
      <Card title={title} lead={lead}>
        <div className="note note--error" role="alert">
          <p>{readError}</p>
          <button className="btn btn--sm" onClick={() => void load()}>{L('ui.calls.tryAgain')}</button>
        </div>
      </Card>
    ) : (
      <Card title={title} lead={lead}>
        <div className="wa-skeleton" aria-hidden />
      </Card>
    )

  if (!state.available)
    return (
      <Card title={title} lead={lead}>
        <p className="muted small">{state.why || L('ui.calls.callsArentAvailableForThis')}</p>
      </Card>
    )

  const s = state.settings
  const providerName = state.provider?.name ?? service.name
  // The core knows best; before it names the service, the connector list stands in.
  const connected = state.provider ? state.provider.connected : inStore
  // Someone else's turning-on shows here too: the core says which step it is at.
  const step = state.step
  const preparing = busy === 'enable' || step !== undefined
  const problem = preparing ? '' : (state.problem ?? '')

  // Agents that may answer: those allowed to read and reply on this number.
  const answerIds = [...new Set(n.access.filter((a) => a.level === 'reply').map((a) => a.agentId))]
  const answerers = answerIds.flatMap((id) => agents.filter((a) => a.id === id && !a.archived))
  const chosen = agents.find((a) => a.id === s.agentId)
  // Nobody answers unless one of those agents is chosen, whatever the switch says.
  const answering = answerers.some((a) => a.id === s.agentId)
  const attending = state.ready && answering
  const options = [...answerers, ...(chosen && !answerers.some((a) => a.id === chosen.id) ? [chosen] : [])].map((a) => ({ value: a.id, label: a.role ? `${a.name} · ${a.role}` : a.name }))

  const connectNow = (): void => navigate({ kind: 'connectors' })
  // Off with a problem left behind, "Got it" only reads the state again. On and not ready, it tries turning on.
  const retry = (): void => void (s.enabled && !state.ready ? enable() : load())
  const retryLabel = s.enabled ? L('ui.calls.tryAgain') : L('ui.calls.gotIt')

  const tag = preparing ? (
    <span className="tag tag--warn">{L('ui.calls.gettingReady')}</span>
  ) : s.enabled && attending ? (
    <span className="tag tag--ok">{L('ui.calls.answering')}</span>
  ) : s.enabled ? (
    <span className="tag tag--warn">{L('ui.calls.needsAttention')}</span>
  ) : !connected ? (
    <span className="tag">{L('ui.calls.noVoiceService')}</span>
  ) : (
    <span className="tag">{L('ui.calls.off')}</span>
  )
  const action = (
    <span className="row wa-call__tags">
      {saved && <span className="tag tag--ok wa-saved" role="status"><Icon name="check" size={11} />{L('ui.calls.saved')}</span>}
      {tag}
    </span>
  )

  const problemBlock = problem && (
    <div className="note note--error wa-call__problem" role="alert">
      <p>{problem}</p>
      <button className="btn btn--sm" disabled={busy !== ''} onClick={retry}>{retryLabel}</button>
    </div>
  )
  const errorLine = error && <p className="note note--error" role="alert">{error}</p>
  // Calls are on, but nobody answers, or the setup was left unfinished: say what to do, in one line.
  const setupWarn = !answering ? (
    <div className="hint hint--warn wa-call__warn">
      <Icon name="user" size={13} />
      <span className="grow">{L('ui.calls.nobodyIsAnsweringChooseAn')}</span>
    </div>
  ) : !state.ready ? (
    <div className="hint hint--warn wa-call__warn">
      <Icon name="shield" size={13} />
      <span className="grow">{L('ui.calls.callsAreOnHereButTheSetup')}</span>
      <button className="btn btn--primary btn--sm" disabled={busy !== ''} onClick={() => void enable()}>{L('ui.calls.finishTurningOn')}</button>
    </div>
  ) : null

  // (c) no voice service connected, and nothing prepared yet: one row, one button.
  if (!connected && !state.ready && !preparing)
    return (
      <Card title={title} lead={L('ui.calls.agentAnswersWhoeverCalls2')} action={action}>
        {problemBlock}
        {errorLine}
        <div className="wa-call__service">
          <span className="wa-who">{providerName.slice(0, 2)}</span>
          <div className="grow">
            <strong>{providerName}</strong> <span className="muted small">{L('ui.calls.voiceAndTranscriptionUses')}</span>
          </div>
          <button className="btn btn--primary btn--sm" onClick={connectNow}>{L('ui.calls.connect')}</button>
        </div>
        <p className="hint">
          <Icon name="shield" size={13} />
          {L('ui.calls.opensTheConnectorsYouSign', { providerName })}
        </p>
      </Card>
    )

  // (d) the service is connected and calls are off: one button, then the steps one by one.
  if (!s.enabled || preparing)
    return (
      <Card title={title} lead={L('ui.calls.agentAnswersWhoeverCalls3')} action={action}>
        {problemBlock}
        {errorLine}
        <div className="row wa-wrap wa-call__start">
          <span className="muted small">{L('ui.calls.voiceService')}: <strong>{providerName}</strong></span>
          <span className="grow" />
          <button className="btn btn--primary" disabled={busy !== '' || answerers.length === 0} onClick={() => void enable()}>
            {preparing ? L('ui.calls.turningOn') : L('ui.calls.turnCallsOn')}
          </button>
        </div>
        {answerers.length === 0 && !preparing && (
          <p className="hint hint--warn">
            <Icon name="user" size={13} />
            {L('ui.calls.firstAllowAConversationFor')}
          </p>
        )}
        {preparing && <Steps step={step} providerName={providerName} />}
      </Card>
    )

  // (e) and (f): calls are on.
  const hours = s.hours
  const withNumber = n.phone ? L('ui.calls.whoeverCallsPhonetextTalks', { phoneText: phoneText(n.phone) }) : L('ui.calls.whoeverCallsTalksTo')
  const greetingFor = chosen?.name ?? L('ui.calls.agent')
  const hoursOn = (on: boolean): void => {
    if (on && !(hours.from < hours.to)) return setError(L('ui.calls.beforeTurningTheHoursOnMake'))
    save({ hours: { ...hours, on, tz: browserZone() } })
  }
  const limit = (field: 'minutesPerDay' | 'minutesPerCall', v: number): number => {
    const patch: Partial<CallSettings> = field === 'minutesPerDay' ? { minutesPerDay: v } : { minutesPerCall: v }
    save(patch)
    return clampCallSettings({ ...s, ...patch })[field]
  }
  return (
    <Card title={title} lead={chosen ? `${withNumber} ${chosen.name}.` : lead} action={action}>
      {problemBlock}
      {errorLine}
      {setupWarn}
      {!connected && (
        <div className="hint hint--warn wa-call__warn">
          <Icon name="shield" size={13} />
          <span className="grow">{attending ? L('ui.calls.providernameIsDisconnected', { providerName }) : L('ui.calls.providernameIsDisconnected2', { providerName })}</span>
          <button className="btn btn--primary btn--sm" onClick={connectNow}>{L('ui.calls.connect')}</button>
        </div>
      )}

      <div className="field">
        <span className="field__label">{L('ui.calls.whoAnswers')}</span>
        {options.length === 0 ? (
          <p className="hint hint--text">{L('ui.calls.noAgentCanAnswerYetOpenA')}</p>
        ) : (
          <div className="wa-call__who">
            {chosen && <AgentAvatar agent={chosen} size={28} still />}
            <div className="wa-call__select">
              <Select aria-label={L('ui.calls.whoAnswers')} value={s.agentId ?? null} placeholder={L('ui.calls.pickWhoAnswers')} disabled={busy !== ''} options={options} onChange={(v) => v && save({ agentId: v })} />
            </div>
          </div>
        )}
        <span className="hint">{L('ui.calls.answersWithTheGoalAndBehaviour')}</span>
      </div>

      <label className="field">
        <span className="field__label">{L('ui.calls.howItAnswersTheFirstSentence')}</span>
        <DraftText
          label={L('ui.calls.firstSentenceOfTheCall')}
          value={s.greeting}
          maxLength={GREETING_MAX}
          placeholder={team ? L('ui.calls.hiThisIsGreetingforVirtual', { greetingFor, team }) : L('ui.calls.hiThisIsGreetingforVirtual2', { greetingFor })}
          onCommit={(greeting) => save({ greeting })}
        />
        <span className="hint">{L('ui.calls.leaveItEmptyToUseTheUsual')}</span>
      </label>

      <div className="wa-toggles">
        <div className="key-row" role="group" aria-labelledby="wa-call-hours-title">
          <div className="grow">
            <strong id="wa-call-hours-title">{L('ui.calls.onlyAnswerDuringSetHours')}</strong>
            <p className="muted small">{L('ui.calls.outsideTheHoursTheCallIsnt')}</p>
          </div>
          <Toggle on={hours.on} onChange={hoursOn} />
        </div>
        {hours.on && <Hours hours={hours} onSave={(h) => save({ hours: h })} />}
        <div className="key-row" role="group" aria-labelledby="wa-call-out-title">
          <div className="grow">
            <strong id="wa-call-out-title">{L('ui.calls.agentsCanCallPeople')}</strong>
            <p className="muted small">{L('ui.calls.alwaysWithYourApprovalAnd')}</p>
          </div>
          <Toggle on={s.outbound} onChange={(outbound) => save({ outbound })} />
        </div>
      </div>

      <h3 className="wa-call__sub">{L('ui.calls.limits')}</h3>
      <p className="muted small wa-call__subtext">{L('ui.calls.voiceMinutesCostMoneyTucano')}</p>
      <p className="muted small wa-call__subtext">{L('ui.calls.eachMinuteOfACallUsesProvidername', { providerName })}</p>
      <div className="wa-quotas">
        <LimitRow
          label={L('ui.calls.minutesPerDay')}
          value={s.minutesPerDay}
          onCommit={(v) => limit('minutesPerDay', v)}
          used={state.usedToday}
          caption={L('ui.calls.todayUsedtodayOfMinutesperday', { usedToday: state.usedToday, minutesPerDay: s.minutesPerDay, minutesPerDayMax: CALL_LIMITS.minutesPerDayMax.toLocaleString() })}
        />
        <LimitRow
          label={L('ui.calls.minutesPerCall')}
          value={s.minutesPerCall}
          onCommit={(v) => limit('minutesPerCall', v)}
          caption={L('ui.calls.callEndsByItselfAtThisTime', { minutesPerCallMax: CALL_LIMITS.minutesPerCallMax })}
        />
      </div>

      <div className="wa-call__off">
        <button className="btn btn--danger" disabled={busy !== ''} onClick={() => void disable()}>
          {busy === 'disable' ? L('ui.calls.turningOff') : L('ui.calls.turnCallsOff2')}
        </button>
      </div>
    </Card>
  )
}

// The steps of turning calls on: done, the one in progress, and the ones still to come.
function Steps({ step, providerName }: { step?: CallSetupStep; providerName: string }): ReactNode {
  // Until the core says where it is, the first step is the one in progress.
  const at = Math.max(0, step ? STEPS.indexOf(step) : 0)
  const labels: Record<CallSetupStep, string> = {
    connector: L('ui.calls.checkingTheConnectionWith', { providerName }),
    attendant: L('ui.calls.creatingTheVoiceAttendant'),
    number: L('ui.calls.pointingThisNumbersCalls'),
    done: L('ui.calls.allSetToAnswer')
  }
  return (
    <ul className="wa-call__steps" role="status" aria-live="polite">
      {STEPS.map((id, i) => {
        // "done" is a result, not work: it shows a check only once it is reached.
        const state = i < at || (id === 'done' && i === at) ? 'ok' : i === at ? 'now' : 'wait'
        return (
          <li key={id} className={`wa-call__step wa-call__step--${state}`}>
            <span className="wa-call__mark" aria-hidden>
              {state === 'ok' ? <Icon name="check" size={12} /> : state === 'now' ? <span className="spinner" /> : <span className="wa-call__dot" />}
            </span>
            <span>{labels[id]}</span>
          </li>
        )
      })}
    </ul>
  )
}

// Days and times. The times are kept as typed until they make sense (start before end), then saved.
function Hours({ hours, onSave }: { hours: CallHours; onSave: (h: CallHours) => void }): ReactNode {
  const [from, setFrom] = useState(hours.from)
  const [to, setTo] = useState(hours.to)
  const [warn, setWarn] = useState('')
  const zone = cityOf(hours.tz ?? browserZone())
  useEffect(() => {
    setFrom(hours.from)
    setTo(hours.to)
  }, [hours.from, hours.to])
  const day = (d: number): void => {
    const has = hours.days.includes(d)
    if (has && hours.days.length === 1) return setWarn(L('ui.calls.keepAtLeastOneDaySelected'))
    setWarn('')
    onSave({ ...hours, days: has ? hours.days.filter((x) => x !== d) : [...hours.days, d].sort(), tz: browserZone() })
  }
  const time = (which: 'from' | 'to', v: string): void => {
    const nextFrom = which === 'from' ? v : from
    const nextTo = which === 'to' ? v : to
    if (which === 'from') setFrom(v)
    else setTo(v)
    if (!nextFrom || !nextTo || nextFrom >= nextTo) return setWarn(L('ui.calls.startTimeNeedsToBeBefore'))
    setWarn('')
    onSave({ ...hours, from: nextFrom, to: nextTo, tz: browserZone() })
  }
  return (
    <div className="wa-call__hours">
      <div className="wa-chips" role="group" aria-label={L('ui.calls.daysItAnswers')}>
        {dayNames().map((name, d) => (
          <button key={d} type="button" className={`chip ${hours.days.includes(d) ? 'is-on' : ''}`} aria-pressed={hours.days.includes(d)} onClick={() => day(d)}>
            {name}
          </button>
        ))}
      </div>
      <div className="row wa-wrap wa-call__times">
        <label className="row wa-call__time">
          <span className="muted small">{L('ui.calls.from')}</span>
          <input type="time" value={from} aria-label={L('ui.calls.startTime')} aria-invalid={!!warn || undefined} onChange={(e) => time('from', e.target.value)} />
        </label>
        <label className="row wa-call__time">
          <span className="muted small">{L('ui.calls.to')}</span>
          <input type="time" value={to} aria-label={L('ui.calls.endTime')} aria-invalid={!!warn || undefined} onChange={(e) => time('to', e.target.value)} />
        </label>
      </div>
      <span className="muted small">{L('ui.calls.inZoneTime', { zone })}</span>
      {warn && <span className="field__error" role="alert">{warn}</span>}
    </div>
  )
}
