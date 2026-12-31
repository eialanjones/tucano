// Settings › Connections › Google Meet: whether the agents may join meetings, and how they behave in one. One box, a
// line for each choice; what only matters with it on shows only then. Every change saves at once, and one that fails
// goes back and says why.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { clampMeetingSettings, MEETING_LIMITS, type MeetingSettings, type MeetName, type MeetingsState } from '../../../shared/meetings'
import type { Person } from '../../../shared/types'
import { call } from '../rpc'
import { useStore } from '../store'
import { confirmDialog } from './Dialogs'
import { Card, Toggle } from './Pages'
import { Select } from './Select'
import { errText } from './WhatsAppParts'

const NAMES_SHOWN = 5

export function MeetPane(): ReactNode {
  const rev = useStore((s) => s.meetingsRev)
  const agents = useStore((s) => s.agents)
  const people = useStore((s) => s.people)
  const [state, setState] = useState<MeetingsState | null>(null)
  const [error, setError] = useState('')
  const [refused, setRefused] = useState('') // why it didn't turn on: stays until the next try
  const [preparing, setPreparing] = useState(false)
  const seq = useRef(0) // the newest question: an older answer never lands on top of it
  const pending = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve()) // saves go one after another

  const read = useCallback(async (): Promise<void> => {
    const mine = ++seq.current
    try {
      const next = await call('meetingsState')
      if (mine !== seq.current || pending.current) return
      setState(next)
      setError('')
    } catch (e) {
      if (mine === seq.current) setError(errText(e))
    }
  }, [])
  useEffect(() => {
    void read()
  }, [read, rev])

  const save = (patch: Partial<MeetingSettings>): void => {
    // Turning on takes a moment and can fail: that switch moves only when the server says it is on.
    const turningOn = patch.enabled === true
    if (turningOn) setPreparing(true)
    else setState((s) => s && { ...s, settings: clampMeetingSettings({ ...s.settings, ...patch }) })
    pending.current++
    seq.current++
    setError('')
    if ('enabled' in patch) setRefused('')
    const step = async (): Promise<void> => {
      let failed = false
      try {
        const kept = await call('meetingsUpdate', { settings: patch })
        if (pending.current === 1) setState(kept)
        if (turningOn && !kept.settings.enabled) setRefused(kept.problem || kept.why || L('ui.meet.notOn'))
      } catch (e) {
        failed = true
        setError(errText(e))
      } finally {
        pending.current--
        if (turningOn) setPreparing(false)
      }
      // What is really kept, with the reason left on screen.
      if (failed && !pending.current) await call('meetingsState').then(setState, () => undefined)
    }
    queue.current = queue.current.then(step)
  }

  const s = state?.settings
  const on = s?.enabled === true
  const minutes = (n: number): string => L('ui.meet.minutes', { n })
  const inside = state?.now && agents.find((a) => a.id === state.now!.agentId)?.name
  const problem = error || refused || (!preparing && state?.problem) || ''
  return (
    <Card title="Google Meet">
      <div className="key-row meet-row">
        <div className="grow">
          <strong>{L('ui.meet.join')}</strong>
          <span className="muted small">{L('ui.meet.joinText')}</span>
          {state && !state.available && state.why && <span className="hint hint--warn">{state.why}</span>}
        </div>
        {(preparing || (!state && !error)) && (
          <span className="muted small" role="status">
            <span className="spinner wa-inline-spinner" />
            {preparing ? L('ui.meet.preparing') : L('ui.meet.loading')}
          </span>
        )}
        <Toggle label={L('ui.meet.join')} on={on} disabled={!state || preparing || (!on && !state.available)} onChange={(enabled) => save({ enabled })} />
      </div>
      {problem && (
        <div className="note note--error meet-problem" role="alert">
          <span className="grow">{problem}</span>
          <button className="btn btn--sm" disabled={preparing} onClick={() => (refused ? save({ enabled: true }) : void read())}>{L('ui.meet.tryAgain')}</button>
        </div>
      )}
      {on && s && (
        <>
          <Choice
            title={L('ui.meet.speak')}
            text={s.speak === 'called' ? L('ui.meet.calledText') : L('ui.meet.neverText')}
            value={s.speak}
            options={[['called', L('ui.meet.called')], ['never', L('ui.meet.never')]]}
            onPick={(speak) => save({ speak })}
          />
          <Choice
            title={L('ui.meet.stay')}
            text={L('ui.meet.stayText')}
            value={s.hoursPerMeeting}
            options={MEETING_LIMITS.hours.map((h) => [h, L('ui.meet.hours', { n: h })])}
            onPick={(hoursPerMeeting) => save({ hoursPerMeeting })}
          />
          {s.speak === 'called' && (
            <Choice
              title={L('ui.meet.voice')}
              text={L('ui.meet.voiceText')}
              value={s.voiceMinutes}
              options={MEETING_LIMITS.voiceMinutes.map((m) => [m, minutes(m)])}
              onPick={(voiceMinutes) => save({ voiceMinutes })}
            />
          )}
          {s.names.length > 0 && <Names names={s.names} people={people} onChange={(names) => save({ names })} />}
          <p className="muted small" role="status">
            {inside ? L('ui.meet.now', { name: inside }) : L(state.month.meetings === 1 ? 'ui.meet.monthOne' : 'ui.meet.month', { n: state.month.meetings, m: state.month.voiceMinutes })}
          </p>
        </>
      )}
    </Card>
  )
}

// The names seen in the meetings that aren't a person's name here: whoever is of the team is linked once, and from then
// on the agent does what they ask out loud. Those nobody said anything about come first.
const OUTSIDE = 'outside'
function Names({ names, people, onChange }: { names: MeetName[]; people: Person[]; onChange: (names: MeetName[]) => void }): ReactNode {
  const [all, setAll] = useState(false)
  const [asked, setAsked] = useState(0) // the field goes back to what is kept when the person says no
  const you = useStore((s) => s.people.find((p) => p.id === s.you))
  // The core holds the same line: the owner links anyone, another admin only themselves.
  const offered = (now?: string): Person[] => people.filter((p) => p.id === now || p.id === you?.id || you?.role === 'owner')
  const sorted = [...names].sort((a, b) => Number(a.personId !== undefined) - Number(b.personId !== undefined))
  const pick = async (name: string, v: string | null): Promise<void> => {
    const person = people.find((p) => p.id === v)
    if (!v || (v !== OUTSIDE && !person)) return
    const ok = !person || (await confirmDialog({ title: L('ui.meet.linkTitle', { name, person: person.name }), body: L('ui.meet.linkBody', { name, person: person.name }), confirm: L('ui.meet.linkYes') }))
    if (!ok) return setAsked((n) => n + 1)
    onChange(names.map((x) => (x.name === name ? { ...x, personId: person?.id ?? '' } : x)))
  }
  const shown = all ? sorted : sorted.slice(0, NAMES_SHOWN)
  return (
    <div className="meet-names">
      <div className="grow">
        <strong>{L('ui.meet.names')}</strong>
        <span className="muted small">{L('ui.meet.namesText')}</span>
      </div>
      <ul>
        {shown.map((n) => (
          <li key={n.name}>
            <span className="meet-names__name" title={n.name}>{n.name}</span>
            <Select
              key={asked}
              aria-label={L('ui.meet.whoIs', { name: n.name })}
              placeholder={L('ui.meet.choose')}
              value={n.personId === undefined ? null : n.personId || OUTSIDE}
              searchable={people.length > 8}
              showHint
              options={[{ value: OUTSIDE, label: L('ui.meet.outside') }, ...offered(n.personId).map((p) => ({ value: p.id, label: p.name, ...(p.email ? { hint: p.email } : {}) }))]}
              onChange={(v) => void pick(n.name, v)}
            />
          </li>
        ))}
      </ul>
      {names.length > NAMES_SHOWN && (
        <button type="button" className="btn btn--sm" onClick={() => setAll(!all)}>{all ? L('ui.meet.fewer') : L('ui.meet.allNames', { n: names.length })}</button>
      )}
    </div>
  )
}

function Choice<T extends string | number>({ title, text, value, options, onPick }: { title: string; text: string; value: T; options: (readonly [T, string])[]; onPick: (v: T) => void }): ReactNode {
  return (
    <div className="key-row meet-row">
      <div className="grow">
        <strong>{title}</strong>
        <span className="muted small">{text}</span>
      </div>
      <div className="segmented" role="radiogroup" aria-label={title}>
        {options.map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'is-active' : ''} onClick={() => v !== value && onPick(v)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}
