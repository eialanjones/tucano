// The agent's voice, on its profile page: the watch reads the agent's replies aloud with it.
// Rows come from the core and may be old or partial, so every field is read as if it could be missing.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { VOICE_PROVIDERS, type VoiceChoice, type VoiceOption } from '../../../shared/agent-voice'
import { call } from '../rpc'
import { navigate, toast, useStore, type Agent } from '../store'
import { Card } from './Pages'
import { Icon } from './ui'
import { errText } from './WhatsAppParts'

const VOICES_SHOWN = 30 // the list scrolls inside its own box
const SEARCH_MS = 350

type Note = { ok: boolean; text: string }

export function VoiceSection({ agent }: { agent: Agent }): ReactNode {
  const service = VOICE_PROVIDERS.elevenlabs
  // Whether the voice service's connector is connected, as the connector list says.
  const connected = useStore((s) => s.connectors.find((c) => c.url?.includes(service.connector))?.status === 'connected')
  const [choice, setChoice] = useState<VoiceChoice | null | undefined>(undefined)
  const [open, setOpen] = useState(false) // the list of voices shows only while one is being picked
  const [q, setQ] = useState('')
  const [voices, setVoices] = useState<VoiceOption[] | null>(null)
  const [voicesError, setVoicesError] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<Note | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const alive = useRef(true)
  const audio = useRef<HTMLAudioElement | null>(null)
  const seq = useRef(0)
  const name = agent.name || L('ui.callParts.agent')

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      audio.current?.pause()
      audio.current = null
    }
  }, [])

  // The voice this agent has now. A read that fails leaves it as "no voice yet", with the reason under it.
  useEffect(() => {
    let current = true
    setChoice(undefined)
    setNote(null)
    setOpen(false)
    setQ('')
    call('callsVoice', { agentId: agent.id })
      .then((v) => current && setChoice(v ?? null))
      .catch((e: unknown) => {
        if (!current) return
        setChoice(null)
        setNote({ ok: false, text: errText(e) })
      })
    return () => {
      current = false
    }
  }, [agent.id])

  // The search waits for a pause in typing; of two answers, the one asked last wins.
  useEffect(() => {
    const mine = ++seq.current
    setVoicesError('')
    setVoices(null)
    if (!open) return
    const timer = setTimeout(
      () => {
        call('callsVoices', q.trim() ? { q: q.trim() } : {})
          .then((list) => {
            if (!alive.current || mine !== seq.current) return
            setVoices(Array.isArray(list) ? list : [])
          })
          .catch((e: unknown) => {
            if (!alive.current || mine !== seq.current) return
            setVoices(null)
            setVoicesError(errText(e))
          })
      },
      q.trim() ? SEARCH_MS : 0
    )
    return () => clearTimeout(timer)
  }, [q, connected, retry, open])

  // One sample at a time: starting another stops the one playing.
  const play = (v: VoiceOption): void => {
    if (!v.preview) return
    setNote(null)
    const cur = audio.current
    if (playing === v.voiceId && cur) {
      cur.pause()
      setPlaying(null)
      return
    }
    cur?.pause()
    const next = new Audio(v.preview)
    audio.current = next
    const stop = (failed: boolean): void => {
      if (audio.current !== next || !alive.current) return
      setPlaying(null)
      if (failed) setNote({ ok: false, text: L('ui.callParts.iCouldntPlayThisSample') })
    }
    next.onended = () => stop(false)
    next.onerror = () => stop(true)
    setPlaying(v.voiceId)
    next.play().catch(() => stop(true))
  }

  const choose = async (v: VoiceOption | null): Promise<void> => {
    setBusy(v?.voiceId ?? 'clear')
    setNote(null)
    try {
      const voice: VoiceChoice | null = v ? { provider: 'elevenlabs', voiceId: v.voiceId, name: v.name } : null
      await call('callsSetVoice', { agentId: agent.id, voice })
      if (!alive.current) return
      setChoice(voice)
      setOpen(false)
      setQ('')
      audio.current?.pause()
      setPlaying(null)
      toast(v ? L('ui.callParts.doneNameAnswersWithTheVoice', { name, name2: v.name }) : L('ui.callParts.voiceRemoved'))
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: errText(e) })
    } finally {
      if (alive.current) setBusy('')
    }
  }

  const lead = L('ui.callParts.howNameSoundsOnACallWhat', { name })
  const title = L('ui.callParts.voice')

  // No voice service: the chosen voice still shows; only the search and the list give way to the core's sentence.
  const offline = Boolean(voicesError) && !connected
  const list = (voices ?? []).filter((v) => v && typeof v.voiceId === 'string' && v.voiceId && typeof v.name === 'string').slice(0, VOICES_SHOWN)
  const loading = voices === null && !voicesError
  // "Bella - Professional, Bright, Warm": the name, and what comes after it as a quieter line.
  const parts = (full: string): [string, string] => {
    const at = full.indexOf(' - ')
    return at > 0 ? [full.slice(0, at), full.slice(at + 3)] : [full, '']
  }
  const close = (): void => {
    setOpen(false)
    setQ('')
    audio.current?.pause()
    setPlaying(null)
  }
  const [chosenName, chosenStyle] = parts(choice?.name ?? '')
  return (
    <Card title={title} lead={lead}>
      {choice === undefined ? (
        <div className="wa-skeleton wa-skeleton--line" aria-hidden />
      ) : (
        <div className={`wa-voice wa-voice--now ${choice ? 'is-on' : ''}`}>
          <span className="wa-voice__play wa-voice__play--none" aria-hidden><Icon name="volume" size={15} /></span>
          <div className="grow">
            {choice ? (
              <>
                <strong>{chosenName}</strong> {chosenStyle && <span className="muted small">{chosenStyle}</span>}
              </>
            ) : (
              <span className="muted small">{L('ui.callParts.noVoiceChosenItAnswersWith')}</span>
            )}
          </div>
          {choice && !open && (
            <button className="btn btn--sm btn--ghost" disabled={busy !== ''} onClick={() => void choose(null)}>
              {busy === 'clear' ? L('ui.callParts.removing') : L('ui.callParts.remove')}
            </button>
          )}
          <button className="btn btn--sm" aria-expanded={open} disabled={busy !== ''} onClick={() => (open ? close() : setOpen(true))}>
            {open ? L('ui.callParts.close') : choice ? L('ui.callParts.change') : L('ui.callParts.chooseAVoice')}
          </button>
        </div>
      )}

      {open &&
        (offline ? (
          <div className="wa-voice__offline">
            <p className="muted small wa-voice__text">{voicesError}</p>
            <button className="btn btn--primary btn--sm" onClick={() => navigate({ kind: 'connectors' })}>{L('ui.callParts.connect')}</button>
          </div>
        ) : (
          <div className="wa-voice__picker">
            <label className="wa-voice__search">
              <Icon name="search" size={14} />
              <input autoFocus value={q} maxLength={60} placeholder={L('ui.callParts.searchAVoiceByName')} aria-label={L('ui.callParts.searchAVoiceByName')} onChange={(e) => setQ(e.target.value)} />
            </label>
            {voicesError ? (
              <div className="note note--error" role="alert">
                <p>{voicesError}</p>
                <button className="btn btn--sm" onClick={() => setRetry((r) => r + 1)}>{L('ui.callParts.tryAgain')}</button>
              </div>
            ) : loading ? (
              <div className="wa-voice__list" aria-hidden>
                <div className="wa-skeleton wa-skeleton--line" />
                <div className="wa-skeleton wa-skeleton--line" />
                <div className="wa-skeleton wa-skeleton--line" />
              </div>
            ) : list.length === 0 ? (
              <p className="muted small wa-voice__text">{q.trim() ? L('ui.callParts.noVoiceWithThatName') : L('ui.callParts.voiceServiceBroughtNoVoices')}</p>
            ) : (
              <ul className="wa-voice__list">
                {list.map((v) => {
                  const on = choice?.voiceId === v.voiceId
                  const going = playing === v.voiceId
                  const label = going ? L('ui.callParts.stopNameSSample', { name: v.name }) : L('ui.callParts.listenToTheVoiceName', { name: v.name })
                  const [head, style] = parts(v.name)
                  return (
                    <li key={v.voiceId} className={`wa-voice__row ${on ? 'is-on' : ''}`}>
                      {v.preview ? (
                        <button className="icon-btn wa-voice__play" title={label} aria-label={label} aria-pressed={going} onClick={() => play(v)}>
                          <Icon name={going ? 'pause' : 'play'} size={13} />
                        </button>
                      ) : (
                        <span className="wa-voice__play wa-voice__play--none" aria-hidden />
                      )}
                      <div className="grow">
                        <strong>{head}</strong> <span className="muted small">{[style, v.description].filter(Boolean).join(' · ')}</span>
                      </div>
                      {on ? (
                        <span className="tag tag--agent">{L('ui.callParts.chosen')}</span>
                      ) : (
                        <button className="btn btn--sm btn--ghost" disabled={busy !== ''} onClick={() => void choose(v)}>
                          {busy === v.voiceId ? L('ui.callParts.choosing') : L('ui.callParts.choose')}
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        ))}
      {choice && !open && <p className="hint wa-voice__note">{L('ui.calls.voiceHint')}</p>}
      {note && <p className={`hint wa-voice__note ${note.ok ? 'wa-voice__note--ok' : 'wa-voice__note--err'}`} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
    </Card>
  )
}

