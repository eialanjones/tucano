// Voice calls on a number linked by QR code, inside the cards that already set the number up: the switch
// and who is answered ("when a message arrives"), and the voice minutes ("limits").
// Every change saves as soon as it is made, one save after another; a failure goes back and says why.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import { CALL_INSTRUCTIONS_MAX, CALL_LIMITS, CALL_LOOKUPS_MAX, GREETING_MAX, clampCallSettings, type CallHours, type CallSettings, type CallsState } from '../../../shared/calls'
import { ALL_CHATS, accessFor, answererOf, answerWith, isGroupChat, type WhatsAppAccess, type WhatsAppChat, type WhatsAppNumber } from '../../../shared/whatsapp'
import { call } from '../rpc'
import { isTeam, useStore, type Agent } from '../store'
import { confirmDialog } from './Dialogs'
import { Modal } from './Modal'
import { Toggle } from './Pages'
import { Select } from './Select'
import { Icon } from './ui'
import { useChats } from './WhatsAppAdd'
import { ChatWho, DraftText, LimitRow, errText, phoneText } from './WhatsAppParts'

export interface Calls {
  state: CallsState | null // null: still being read, or a number that takes no calls
  loadError: string
  error: string
  preparing: boolean // turning on
  reload: () => void
  save: (patch: Partial<CallSettings>) => void
  setEnabled: (on: boolean) => void
  // The newest settings, ahead of what is on screen: a change is built on these.
  current: () => CallSettings | undefined
}

export function useCalls(n: WhatsAppNumber, onSaved: () => void): Calls {
  const rev = useStore((s) => s.whatsappRev)
  const takes = n.kind !== 'cloud'
  const [state, setState] = useState<CallsState | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const turningOn = useRef(0) // the newest request to turn calls on: only its end clears `preparing`
  const latest = useRef<CallsState | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef(0)
  const seq = useRef(0)

  const show = (next: CallsState): void => {
    latest.current = next
    setState(next)
  }
  const read = useCallback(async (): Promise<void> => {
    const mine = ++seq.current
    try {
      const next = await call('callsState', { id: n.id })
      // A save still on its way answers with the newer copy.
      if (mine !== seq.current || pending.current) return
      latest.current = next
      setState(next)
      setLoadError('')
    } catch (e) {
      if (mine === seq.current) setLoadError(errText(e))
    }
  }, [n.id])
  useEffect(() => {
    if (takes) void read()
  }, [takes, read, rev, n.status, attempt])

  const send = (patch: Partial<CallSettings>): void => {
    pending.current++
    const turn = patch.enabled === true ? ++turningOn.current : 0
    seq.current++ // a read asked before this change would answer with the old copy
    setError('')
    const step = async (): Promise<void> => {
      try {
        const kept = await call('callsUpdate', { id: n.id, settings: patch })
        if (pending.current === 1) show(kept)
        if (patch.enabled !== true || kept.settings.enabled) onSaved()
      } catch (e) {
        setError(errText(e))
        // Read again once nothing is waiting, so the screen shows what is really kept.
        queueMicrotask(() => void read())
      } finally {
        pending.current--
        if (turn && turn === turningOn.current) setPreparing(false)
      }
    }
    queue.current = queue.current.then(step, step)
  }

  const save = (patch: Partial<CallSettings>): void => {
    const cur = latest.current
    if (!cur) return
    show({ ...cur, settings: clampCallSettings({ ...cur.settings, ...patch }) })
    send(patch)
  }
  // Turning on takes a moment and can fail: the switch moves only when the server says it is on.
  const setEnabled = (on: boolean): void => {
    if (!on) return save({ enabled: false })
    setPreparing(true)
    send({ enabled: true })
  }

  return { state: takes ? state : null, loadError, error, preparing, reload: () => setAttempt((a) => a + 1), save, setEnabled, current: () => latest.current?.settings }
}

// ---------- in "when a message arrives" ----------

type EditAccess = (edit: (rows: WhatsAppAccess[]) => WhatsAppAccess[]) => void

export function CallsRows({ n, agents, calls, onAccess }: { n: WhatsAppNumber; agents: Agent[]; calls: Calls; onAccess: EditAccess }): ReactNode {
  const { state, loadError, error, preparing } = calls
  const on = state?.settings.enabled === true
  return (
    <div className="wa-calls">
      <div className="key-row" role="group" aria-labelledby="wa-calls-title">
        <div className="grow">
          <strong id="wa-calls-title">{L('ui.calls.answerTitle')}</strong>
          <p className="muted small">{L('ui.calls.answerText')}</p>
          <p className="muted small wa-calls__risk">
            <Icon name="shield" size={13} />
            <span>{L('ui.calls.riskNote')}</span>
          </p>
          {state && !state.available && state.why && <p className="hint hint--warn wa-calls__why">{state.why}</p>}
        </div>
        <span className="wa-calls__busy muted small" role="status">
          {(preparing || (!state && !loadError)) && (
            <>
              <span className="spinner wa-inline-spinner" />
              {preparing ? L('ui.calls.preparing') : L('ui.calls.loading')}
            </>
          )}
        </span>
        <Toggle label={L('ui.calls.answerTitle')} on={on} disabled={!state || preparing || (!on && !state.available)} onChange={calls.setEnabled} />
      </div>
      {loadError && (
        <div className="note note--error" role="alert">
          <p>{loadError}</p>
          <button className="btn btn--sm" onClick={calls.reload}>{L('ui.calls.tryAgain')}</button>
        </div>
      )}
      {(error || state?.problem) && !preparing && <p className="note note--error" role="alert">{error || state?.problem}</p>}
      {on && state?.paused && <p className="muted small">{L('ui.calls.teamPaused')}</p>}
      {on && state && <CallsBody n={n} agents={agents} calls={calls} s={state.settings} onAccess={onAccess} />}
    </div>
  )
}

// This computer's time zone: the hours mean the person's clock, not the server's.
const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone
// "America/Sao_Paulo" shows as "Sao Paulo".
const cityOf = (zone: string): string => (zone.split('/').pop() ?? zone).replace(/_/g, ' ')

// Who answers one conversation, by voice and by message: the same rule as "who can use it", changed from here.
function Answerer({ n, agents, chat, name, onAccess }: { n: WhatsAppNumber; agents: Agent[]; chat: string; name: string; onAccess: EditAccess }): ReactNode {
  const now = answererOf(n.access, chat)
  // The select shows a pick at once; a new one keeps the real agent on screen until the change is confirmed.
  const [round, setRound] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const team = agents.filter((a) => isTeam(a) || a.id === now)
  const pick = async (id: string): Promise<void> => {
    const agent = agents.find((a) => a.id === id)
    if (!agent || id === now) return
    setRound((v) => v + 1)
    const before = agents.find((a) => a.id === now)?.name
    const asks = accessFor(answerWith(n.access, id, chat), id, chat)?.send !== 'auto'
    const ok = await confirmDialog({
      title: L('ui.calls.answererConfirmTitle', { agent: agent.name, name }),
      body: [L(asks ? 'ui.calls.answererConfirmAsks' : 'ui.calls.answererConfirmSends', { agent: agent.name }), ...(before ? [L('ui.calls.answererBefore', { agent: before })] : [])].join(' '),
      confirm: L('ui.calls.answererConfirm')
    })
    box.current?.querySelector('button')?.focus() // the select was drawn again under the question
    if (ok) onAccess((rows) => answerWith(rows, id, chat))
  }
  return (
    <div className="wa-calls__answerer" ref={box}>
      <span className={now ? 'muted small' : 'small wa-calls__nobody'}>{L(now ? 'ui.calls.answerer' : 'ui.calls.nobodyAnswers')}</span>
      <div className="wa-select">
        <Select
          key={round}
          aria-label={L('ui.calls.answererOf', { name })}
          placeholder={L('ui.calls.answererPick')}
          value={now ?? null}
          disabled={team.length === 0}
          onChange={(v) => v && void pick(v)}
          options={team.map((a) => ({ value: a.id, label: a.name }))}
        />
      </div>
    </div>
  )
}

function CallsBody({ n, agents, calls, s, onAccess }: { n: WhatsAppNumber; agents: Agent[]; calls: Calls; s: CallSettings; onAccess: EditAccess }): ReactNode {
  const [picking, setPicking] = useState(false)
  const [allowing, setAllowing] = useState(false)
  const chosen = s.scope === 'chosen'
  // The number's own list names only the conversations agents have; the rest are looked up.
  const { chats } = useChats(n, '', 0, [...(chosen ? s.chats : []), ...s.lookups.map((l) => l.chat)].some((id) => !n.chats.some((c) => c.id === id)))
  const picked = useRef(new Map<string, WhatsAppChat>())
  const chatOf = (id: string): WhatsAppChat | undefined => n.chats.find((c) => c.id === id) ?? picked.current.get(id) ?? chats?.find((c) => c.id === id)
  const nameOf = (id: string): string => chatOf(id)?.name ?? (id.endsWith('@s.whatsapp.net') ? phoneText(id.split('@')[0]) : L('ui.whatsAppParts.unnamedConversation'))
  // The agent is told the time: in this zone, when the hours never set one.
  const zone = (): Partial<CallSettings> => {
    const hours = calls.current()?.hours
    return hours && !hours.tz ? { hours: { ...hours, tz: browserZone() } } : {}
  }
  const seeOwn = async (see: boolean): Promise<void> => {
    const ok = !see || (await confirmDialog({ title: L('ui.calls.clientsSee'), body: L('ui.calls.clientsSeeConfirm'), confirm: L('ui.calls.lookupsConfirm') }))
    if (ok) calls.save({ clients: { see, change: false, by: '' }, ...zone() })
  }
  const changeOwn = async (change: boolean): Promise<void> => {
    const ok = !change || (await confirmDialog({ title: L('ui.calls.clientsChange'), body: L('ui.calls.clientsChangeConfirm'), confirm: L('ui.calls.lookupsConfirm') }))
    if (ok) calls.save({ clients: { see: true, change, by: '' } })
  }
  const setReach = async (id: string, reach: 'own' | 'change' | 'all'): Promise<void> => {
    const own = reach !== 'all'
    const change = reach === 'change'
    const ok =
      reach === 'own' ||
      (await confirmDialog(
        change
          ? { title: L('ui.calls.changeConfirmTitle'), body: L('ui.calls.changeConfirmBody', { names: nameOf(id) }), confirm: L('ui.calls.lookupsConfirm') }
          : { title: L('ui.calls.lookupsConfirmTitle'), body: L('ui.calls.lookupsConfirmBody', { names: nameOf(id) }), confirm: L('ui.calls.lookupsConfirm') }
      ))
    if (ok) calls.save({ lookups: (calls.current()?.lookups ?? []).map((l) => (l.chat === id ? { ...l, own, change } : l)) })
  }
  const allow = async (list: WhatsAppChat[]): Promise<void> => {
    for (const c of list) picked.current.set(c.id, c)
    setAllowing(false)
    const ok = await confirmDialog({ title: L('ui.calls.lookupsConfirmTitle'), body: L('ui.calls.lookupsOwnConfirmBody', { names: list.map((c) => c.name).join(', ') }), confirm: L('ui.calls.lookupsConfirm') })
    // Who allowed it is the core's to write.
    if (ok) calls.save({ lookups: [...(calls.current()?.lookups ?? []), ...list.map((c) => ({ chat: c.id, by: '', own: true }))], ...zone() })
  }

  const setScope = async (scope: CallSettings['scope']): Promise<void> => {
    if (scope === s.scope) return
    if (scope === 'all') {
      const ok = await confirmDialog({ title: L('ui.calls.allConfirmTitle'), body: L('ui.calls.allConfirmBody'), confirm: L('ui.calls.allConfirm') })
      if (!ok) return
    }
    calls.save({ scope })
  }
  const choice = (scope: CallSettings['scope'], title: string): ReactNode => (
    <button type="button" role="radio" aria-checked={s.scope === scope} className={`wa-choice ${s.scope === scope ? 'is-on' : ''}`} onClick={() => void setScope(scope)}>
      <strong>{title}</strong>
    </button>
  )
  const add = (main: boolean): ReactNode => (
    <button type="button" className={`btn btn--sm ${main ? 'btn--primary' : 'btn--ghost'} wa-calls__add`} onClick={() => setPicking(true)}>
      <Icon name="plus" size={14} />
      {main ? L('ui.calls.choose') : L('ui.calls.addMore')}
    </button>
  )
  // The greeting names the agent when only one can answer a call here.
  const answerers = [...new Set(chosen ? s.chats.flatMap((c) => answererOf(n.access, c) ?? []) : n.access.filter((a) => a.level === 'reply').map((a) => a.agentId))]
  const everyone = agents.find((a) => a.id === answererOf(n.access, ALL_CHATS))?.name
  const only = answerers.length === 1 ? agents.find((a) => a.id === answerers[0])?.name : undefined

  return (
    <div className="wa-calls__body">
      <div className="field">
        <span className="field__label">{L('ui.calls.who')}</span>
        <div className="wa-choices" role="radiogroup" aria-label={L('ui.calls.who')}>
          {choice('chosen', L('ui.calls.chosenOnly'))}
          {choice('all', L('ui.calls.allChats'))}
        </div>
        {!chosen ? (
          <p className="hint hint--warn">
            <Icon name="shield" size={13} />
            {L('ui.calls.allHint')} {everyone ? L('ui.calls.allAnswerer', { agent: everyone }) : L('ui.calls.allNobody')}
          </p>
        ) : s.chats.length === 0 ? (
          <div className="wa-calls__none">
            <p className="hint hint--warn">{L('ui.calls.noneChosen')}</p>
            {add(true)}
          </div>
        ) : (
          <>
            <ul className="wa-calls__list">
              {s.chats.map((id) => {
                const chat = chatOf(id)
                const name = nameOf(id)
                return (
                  <li className="wa-chat" key={id}>
                    <div className="wa-chat__who">
                      <ChatWho chat={chat} />
                      <div className="grow">
                        <strong className="wa-chat__name">{name}</strong>
                        {chat?.phone && <div className="muted small">{phoneText(chat.phone)}</div>}
                      </div>
                    </div>
                    <div className="wa-chat__ctl">
                      <Answerer n={n} agents={agents} chat={id} name={name} onAccess={onAccess} />
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        title={L('ui.calls.remove', { name })}
                        aria-label={L('ui.calls.remove', { name })}
                        onClick={() => calls.save({ chats: (calls.current()?.chats ?? []).filter((c) => c !== id) })}
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
            {s.chats.length < CALL_LIMITS.chatsMax && add(false)}
          </>
        )}
      </div>

      <label className="field">
        <span className="field__label">{L('ui.calls.greeting')}</span>
        <DraftText
          label={L('ui.calls.greeting')}
          multiline
          value={s.greeting}
          maxLength={GREETING_MAX}
          placeholder={L('ui.calls.greetingPlaceholder', { agent: only ?? L('ui.calls.agentName') })}
          onCommit={(greeting) => calls.save({ greeting })}
        />
        <span className="hint">{L('ui.calls.greetingHint')}</span>
      </label>

      <label className="field">
        <span className="field__label">{L('ui.calls.instructions')}</span>
        <DraftText
          label={L('ui.calls.instructions')}
          multiline
          value={s.instructions}
          maxLength={CALL_INSTRUCTIONS_MAX}
          placeholder={L('ui.calls.instructionsPlaceholder')}
          onCommit={(instructions) => calls.save({ instructions, ...zone() })}
        />
        <span className="hint">{L('ui.calls.instructionsHint')}</span>
      </label>

      <div className="field">
        <span className="field__label">{L('ui.calls.lookups')}</span>
        <span className="hint">{s.lookups.length ? L('ui.calls.lookupsHint') : L('ui.calls.lookupsNone')}</span>
        {s.lookups.length > 0 && (
          <ul className="wa-calls__list">
            {s.lookups.map(({ chat: id, own, change }) => (
              <li className="wa-chat" key={id}>
                <div className="wa-chat__who">
                  <ChatWho chat={chatOf(id)} />
                  <div className="grow">
                    <strong className="wa-chat__name">{nameOf(id)}</strong>
                    {chatOf(id)?.phone && <div className="muted small">{phoneText(chatOf(id)?.phone)}</div>}
                    {own && <div className="muted small">{L('ui.calls.lookupsOwnHint')}</div>}
                    {((chosen && !s.chats.includes(id)) || !answererOf(n.access, id)) && <div className="small wa-calls__nobody">{L('ui.calls.lookupsNotAnswered')}</div>}
                  </div>
                </div>
                <div className="wa-chat__ctl">
                  <div className="wa-select">
                    <Select
                      aria-label={L('ui.calls.lookupsWhat', { name: nameOf(id) })}
                      value={!own ? 'all' : change ? 'change' : 'own'}
                      onChange={(v) => void setReach(id, v as 'own' | 'change' | 'all')}
                      options={[{ value: 'own', label: L('ui.calls.lookupsOwn') }, { value: 'change', label: L('ui.calls.lookupsChange') }, { value: 'all', label: L('ui.calls.lookupsAll') }]}
                    />
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    title={L('ui.calls.lookupsRemove', { name: nameOf(id) })}
                    aria-label={L('ui.calls.lookupsRemove', { name: nameOf(id) })}
                    onClick={() => calls.save({ lookups: (calls.current()?.lookups ?? []).filter((l) => l.chat !== id) })}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {s.lookups.length < CALL_LOOKUPS_MAX && (
          <button type="button" className="btn btn--sm btn--ghost wa-calls__add" onClick={() => setAllowing(true)}>
            <Icon name="plus" size={14} />
            {L('ui.calls.lookupsAdd')}
          </button>
        )}
      </div>

      <div className="key-row" role="group" aria-labelledby="wa-calls-clients">
        <div className="grow">
          <strong id="wa-calls-clients">{L('ui.calls.clientsSee')}</strong>
          <p className="muted small">{L('ui.calls.clientsSeeText')}</p>
        </div>
        <Toggle label={L('ui.calls.clientsSee')} on={s.clients.see} onChange={(v) => void seeOwn(v)} />
      </div>
      {s.clients.see && (
        <div className="key-row" role="group" aria-labelledby="wa-calls-change">
          <div className="grow">
            <strong id="wa-calls-change">{L('ui.calls.clientsChange')}</strong>
            <p className="muted small">{L('ui.calls.clientsChangeText')}</p>
          </div>
          <Toggle label={L('ui.calls.clientsChange')} on={s.clients.change} onChange={(v) => void changeOwn(v)} />
        </div>
      )}

      <div>
        <div className="key-row" role="group" aria-labelledby="wa-calls-hours">
          <div className="grow">
            <strong id="wa-calls-hours">{L('ui.calls.hoursTitle')}</strong>
            <p className="muted small">{L('ui.calls.hoursText')}</p>
          </div>
          <Toggle label={L('ui.calls.hoursTitle')} on={s.hours.on} onChange={(v) => calls.save({ hours: { ...s.hours, on: v, tz: browserZone() } })} />
        </div>
        {s.hours.on && <Hours hours={s.hours} onSave={(hours) => calls.save({ hours })} />}
      </div>

      {allowing && <CallPicker n={n} title={L('ui.calls.lookupsPickerTitle')} max={CALL_LOOKUPS_MAX} have={s.lookups.map((l) => l.chat)} onClose={() => setAllowing(false)} onAdd={(list) => void allow(list)} />}
      {picking && (
        <CallPicker
          title={L('ui.calls.pickerTitle')}
          max={CALL_LIMITS.chatsMax}
          n={n}
          have={s.chats}
          onClose={() => setPicking(false)}
          onAdd={(list) => {
            for (const c of list) picked.current.set(c.id, c)
            calls.save({ chats: [...(calls.current()?.chats ?? []), ...list.map((c) => c.id)] })
            setPicking(false)
          }}
        />
      )}
    </div>
  )
}

// Days and times. The times are kept as typed until they make sense (start before end), then saved.
function Hours({ hours, onSave }: { hours: CallHours; onSave: (h: CallHours) => void }): ReactNode {
  const [from, setFrom] = useState(hours.from)
  const [to, setTo] = useState(hours.to)
  const [warn, setWarn] = useState('')
  useEffect(() => {
    setFrom(hours.from)
    setTo(hours.to)
  }, [hours.from, hours.to])
  // Sunday first, like the days in the settings (1 January 2023 was a Sunday).
  const names = Array.from({ length: 7 }, (_, d) => new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(new Date(2023, 0, 1 + d)).replace('.', ''))
  // A day saves with the typed times when they make sense; typed times that don't keep their warning.
  const day = (d: number): void => {
    const has = hours.days.includes(d)
    if (has && hours.days.length === 1) return setWarn(L('ui.calls.keepOneDay'))
    const typedOk = !!from && !!to && from < to
    onSave({ ...hours, ...(typedOk ? { from, to } : {}), days: has ? hours.days.filter((x) => x !== d) : [...hours.days, d].sort(), tz: browserZone() })
    setWarn(typedOk ? '' : L('ui.calls.startBeforeEnd'))
  }
  const time = (which: 'from' | 'to', v: string): void => {
    const nextFrom = which === 'from' ? v : from
    const nextTo = which === 'to' ? v : to
    if (which === 'from') setFrom(v)
    else setTo(v)
    if (!nextFrom || !nextTo || nextFrom >= nextTo) return setWarn(L('ui.calls.startBeforeEnd'))
    setWarn('')
    onSave({ ...hours, from: nextFrom, to: nextTo, tz: browserZone() })
  }
  return (
    <div className="wa-call__hours">
      <div className="wa-chips" role="group" aria-label={L('ui.calls.days')}>
        {names.map((name, d) => (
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
      <span className="muted small">{L('ui.calls.zone', { zone: cityOf(hours.tz ?? browserZone()) })}</span>
      {warn && <span className="field__error" role="alert">{warn}</span>}
    </div>
  )
}

// The same list as the one that allows conversations, to say whose calls are answered. Groups don't call.
function CallPicker({ n, title, max, have, onClose, onAdd }: { n: WhatsAppNumber; title: string; max: number; have: string[]; onClose: () => void; onAdd: (chats: WhatsAppChat[]) => void }): ReactNode {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [picked, setPicked] = useState<Map<string, WhatsAppChat>>(new Map())
  const { chats, loadError } = useChats(n, query, attempt)
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const people = (chats ?? []).filter((c) => !isGroupChat(c.id))
  const shown = people.filter((c) => !have.includes(c.id))
  const room = max - have.length
  const toggle = (c: WhatsAppChat): void =>
    setPicked((cur) => {
      const next = new Map(cur)
      if (!next.delete(c.id) && next.size < room) next.set(c.id, c)
      return next
    })
  const empty = query ? L('ui.whatsAppAdd.nothingWithThatNameTryAnother') : people.length > 0 ? L('ui.calls.allChosen') : n.status !== 'connected' ? L('ui.whatsAppAdd.thisNumberIsntConnectedYet') : L('ui.whatsAppAdd.noConversationHasShownUp')
  return (
    <Modal usage="whatsapp_calls" title={title} onClose={onClose} className="wa-modal">
      <div className="wa-modal__body wa-picker">
        <input autoFocus type="search" value={q} placeholder={L('ui.whatsAppAdd.searchAContact')} aria-label={L('ui.whatsAppAdd.searchAContact')} onChange={(e) => setQ(e.target.value)} />
        <div className="member-list wa-picker__list">
          {shown.map((c) => (
            <button type="button" key={c.id} className={`member ${picked.has(c.id) ? 'is-on' : ''}`} aria-pressed={picked.has(c.id)} onClick={() => toggle(c)}>
              <span className="member__check">{picked.has(c.id) && <Icon name="check" size={12} />}</span>
              <ChatWho chat={c} />
              <span className="member__text grow">
                <strong className="wa-chat__name">{c.name}</strong>
                {c.phone && <span className="muted small">{phoneText(c.phone)}</span>}
              </span>
              {!answererOf(n.access, c.id) && <span className="tag tag--warn">{L('ui.calls.nobodyAnswers')}</span>}
            </button>
          ))}
          {chats === null && !loadError && (
            <p className="wa-picker__note muted small"><span className="spinner wa-inline-spinner" />{L('ui.whatsAppAdd.lookingForTheConversations')}</p>
          )}
          {loadError && (
            <div className="wa-picker__note note note--error">
              <p>{loadError}</p>
              <button className="btn btn--sm" onClick={() => setAttempt((a) => a + 1)}>{L('ui.calls.tryAgain')}</button>
            </div>
          )}
          {chats !== null && !loadError && shown.length === 0 && <p className="wa-picker__note muted small">{empty}</p>}
        </div>
        <div className="row row--between wa-wrap wa-modal__foot">
          <span />
          <button className="btn btn--primary" disabled={picked.size === 0} onClick={() => onAdd([...picked.values()])}>
            {picked.size === 0 ? L('ui.calls.pickerTick') : L('ui.calls.pickerAdd', { count: picked.size })}
          </button>
        </div>
      </div>
    </Modal>
  )
}

// ---------- in "limits" ----------

export function CallLimits({ calls }: { calls: Calls }): ReactNode {
  const state = calls.state
  if (!state?.settings.enabled) return null
  const s = state.settings
  const commit = (patch: Partial<CallSettings>): CallSettings => {
    calls.save(patch)
    return clampCallSettings({ ...s, ...patch })
  }
  return (
    <div className="wa-calls__limits">
      <div className="wa-quotas">
        <LimitRow
          label={L('ui.calls.perDay')}
          value={s.minutesPerDay}
          onCommit={(v) => commit({ minutesPerDay: v }).minutesPerDay}
          used={state.usedToday}
          caption={L('ui.calls.perDayCaption', { used: state.usedToday, limit: s.minutesPerDay, max: CALL_LIMITS.minutesPerDayMax.toLocaleString(locale()) })}
        />
        <LimitRow
          label={L('ui.calls.perCall')}
          value={s.minutesPerCall}
          onCommit={(v) => commit({ minutesPerCall: v }).minutesPerCall}
          caption={L('ui.calls.perCallCaption', { max: CALL_LIMITS.minutesPerCallMax })}
        />
      </div>
      <p className="muted small wa-calls__credits">{L('ui.calls.credits')}</p>
    </div>
  )
}
