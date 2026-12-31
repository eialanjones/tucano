// A WhatsApp voice call in the conversation (Message.call): a green card while it is on, with who is
// speaking and a way to hang up; after it, what it was about, what was agreed and, folded, what was said.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import type { CallCard as Call, CallTurn } from '../../../shared/calls'
import type { Message } from '../../../shared/types'
import { call } from '../rpc'
import { useStore } from '../store'
import { Icon } from './ui'
import { errText } from './WhatsAppParts'

// How long after a call ended its summary may still be on the way.
const SUMMARY_WAIT_MS = 10 * 60_000

const spoken = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m === 0) return L('ui.calls.seconds', { s })
  return s === 0 ? L('ui.calls.minutes', { m }) : L('ui.calls.minutesSeconds', { m, s })
}

// The running time, on its own so that only it redraws each second. Not announced.
function Clock({ since }: { since: number }): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const total = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="wa-call__clock">{`${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`}</span>
}

function Turns({ turns, person }: { turns: CallTurn[]; person: string }): ReactNode {
  return turns.map((t, i) => (
    <div key={i} className={`wa-call__turn ${t.who === 'agent' ? 'wa-call__turn--agent' : ''}`}>
      <span>{t.who === 'agent' ? L('ui.calls.agent') : person}</span>
      <div>{t.text}</div>
    </div>
  ))
}

// Closed until asked, so a long call doesn't push the conversation away.
function Said({ turns, person }: { turns: CallTurn[]; person: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className="wa-call__fold">
      <button type="button" className="wa-call__fold-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <Icon name="chevron" size={13} />
        {open ? L('ui.calls.hideSaid') : L('ui.calls.seeSaid')}
      </button>
      {open && (
        <div id={id} className="wa-call__turns">
          <Turns turns={turns} person={person} />
        </div>
      )}
    </div>
  )
}

// A call the agent placed names the person; one nobody picked up only carries a note when it was cancelled.
const titleOf = (c: Call): string => {
  if (c.state === 'ringing') return L('ui.calls.calling', { person: c.person })
  if (c.state === 'live') return L('ui.calls.live')
  if (c.state === 'done') return L('ui.calls.done')
  if (c.state === 'failed') return L('ui.calls.failed')
  if (c.direction !== 'out') return L('ui.calls.missed')
  return c.note ? L('ui.calls.cancelled') : L('ui.calls.noAnswer', { person: c.person })
}

function Items({ title, items, icon }: { title: string; items: string[]; icon: 'check' | 'clock' }): ReactNode {
  if (!items.length) return null
  return (
    <div className="wa-call__agreed">
      <strong>{title}</strong>
      <ul>
        {items.map((item, i) => (
          <li key={i}>
            <Icon name={icon} size={13} />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function CallMessage({ message }: { message: Message }): ReactNode {
  const c = message.call!
  const ringing = c.state === 'ringing' // the agent's own call, not picked up yet
  const live = c.state === 'live'
  const done = c.state === 'done'
  const [ending, setEnding] = useState(false)
  const [error, setError] = useState('')
  // Whose voice it is: the agent whose message or conversation this is.
  const agent = useStore((s) => {
    const conv = s.conversations.find((x) => x.id === message.conversationId)
    const id = message.author.kind === 'agent' ? message.author.id : conv?.kind === 'dm' ? conv.members[0] : undefined
    return s.agents.find((a) => a.id === id)?.name
  })
  const turns = (c.turns ?? []).filter((t) => t.text.trim())
  const changed = (c.done ?? []).filter(Boolean)
  const toConfirm = (c.toConfirm ?? []).map((x) => x.summary).filter(Boolean)
  const agreed = (c.agreed ?? []).filter(Boolean)
  const waiting = done && !c.summary && !c.note && Date.now() - (c.startedAt + (c.seconds ?? 0) * 1000) < SUMMARY_WAIT_MS
  // A summary that never comes stops being waited for, even on a screen left open.
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => redraw((x) => x + 1), c.startedAt + (c.seconds ?? 0) * 1000 + SUMMARY_WAIT_MS - Date.now())
    return () => clearTimeout(t)
  }, [waiting, c.startedAt, c.seconds])

  const hangUp = async (): Promise<void> => {
    setEnding(true)
    setError('')
    try {
      await call('callHangup', { id: c.id })
    } catch (e) {
      setError(errText(e))
      setEnding(false)
    }
  }

  const hangButton = (label: string, busy: string): ReactNode => (
    <>
      <button type="button" className="btn btn--danger btn--sm wa-call__hang" disabled={ending} onClick={() => void hangUp()}>
        {ending && <span className="spinner wa-inline-spinner" />}
        {ending ? busy : label}
      </button>
      {error && <p className="note note--error" role="alert">{error}</p>}
    </>
  )
  const reason = c.reason && <p className="muted small wa-call__note">{L('ui.calls.reason', { reason: c.reason })}</p>

  return (
    <div className="wa-call-row" data-id={message.id}>
      <div className={`wa-call ${live || ringing ? 'wa-call--live' : ''}`}>
        <div className="wa-call__head">
          {live ? <span className="wa-call__live" aria-hidden /> : ringing ? <span className="spinner wa-inline-spinner" aria-hidden /> : <Icon name="phone" size={15} />}
          <strong role="status">{titleOf(c)}</strong>
          <span className="muted wa-call__person">
            {ringing ? c.numberName : (
              <>
                {c.person}
                {live ? <> · <Clock since={c.startedAt} /></> : done && c.seconds ? ` · ${spoken(c.seconds)}` : ''}
                {c.numberName && ` · ${c.numberName}`}
              </>
            )}
          </span>
          <span className="muted small wa-call__at">{new Date(c.startedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>
        </div>
        {ringing ? (
          <div className="wa-call__body">
            {reason}
            {hangButton(L('ui.calls.cancel'), L('ui.calls.cancelling'))}
          </div>
        ) : live ? (
          <div className="wa-call__body">
            {reason}
            {c.speaking && (
              <p className="small wa-call__note">{L('ui.calls.speaking', { name: c.speaking === 'person' ? c.person : (agent ?? L('ui.calls.agent')) })}</p>
            )}
            {turns.length > 0 && (
              <div className="wa-call__last">
                <Turns turns={turns.slice(-2)} person={c.person} />
              </div>
            )}
            {hangButton(L('ui.calls.hangUp'), L('ui.calls.hangingUp'))}
          </div>
        ) : (
          (c.reason || c.summary || changed.length > 0 || toConfirm.length > 0 || agreed.length > 0 || c.note || waiting) && (
            <div className="wa-call__body">
              {reason}
              {c.summary && <p className="wa-call__summary">{c.summary}</p>}
              {waiting && (
                <p className="muted small wa-call__note">
                  <span className="spinner wa-inline-spinner" />
                  {L('ui.calls.summaryComing')}
                </p>
              )}
              <Items title={L('ui.calls.changed')} items={changed} icon="check" />
              <Items title={L('ui.calls.toConfirm')} items={toConfirm} icon="clock" />
              <Items title={L('ui.calls.agreed')} items={agreed} icon="check" />
              {c.note && <p className="muted small wa-call__note">{c.note}</p>}
            </div>
          )
        )}
        {!live && !ringing && turns.length > 0 && <Said turns={turns} person={c.person} />}
      </div>
    </div>
  )
}
