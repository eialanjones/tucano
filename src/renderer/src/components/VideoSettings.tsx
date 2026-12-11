// Settings > General > Video: how an attached video gets understood, and the Gemini key that lets
// the bigger ones through. Drawn as one of the page's own groups (a lead, then rows in one box).
import { useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { amAdmin, openExternal, setVideoKey, useStore } from '../store'
import { openSettingsAt } from './VideoAttach'
import { useVoice } from './VoiceSetup'

const KEY_URL = 'https://aistudio.google.com/apikey'

export function VideoSettings(): ReactNode {
  const gemini = useStore((s) => !!s.settings.videoGemini)
  const admin = useStore(amAdmin)
  const voice = useVoice()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = (value: string | null): void => {
    setBusy(true)
    setError('')
    setVideoKey(value)
      .then(() => setKey(''))
      .catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))
      .finally(() => setBusy(false))
  }
  return (
    <div className="settings-group">
      <p className="settings-group__lead">
        {L('ui.videoSettings.attachAVideoToTheConversation')}
      </p>
      <div className="settings-group__box">
        {gemini ? (
          <>
            <div className="row">
              <span className="tag tag--ok">{L('ui.videoSettings.geminiConnected')}</span>
              <div className="grow">
                <div>
                  <strong>{L('ui.videoSettings.geminiWatchesYourVideos')}</strong> <span className="muted">· {L('ui.videoSettings.upTo1Gb')}</span>
                </div>
                <div className="muted small">{L('ui.videoSettings.attachedVideosAndThoseThat')}</div>
              </div>
              {admin && (
                <button className="btn btn--sm btn--ghost" disabled={busy} onClick={() => save(null)}>
                  {L('ui.videoSettings.disconnect')}
                </button>
              )}
            </div>
            <div className="row">
              <span className="tag">{L('ui.videoSettings.planB')}</span>
              <div className="grow muted small">{L('ui.videoSettings.ifGeminiDoesntAnswerVideos')}</div>
            </div>
            {error && <p className="note note--error">{error}</p>}
          </>
        ) : (
          <>
            <div className="row">
              <span className="tag tag--ok">{L('ui.videoSettings.working')}</span>
              <div className="grow">
                <div>
                  <strong>{L('ui.videoSettings.onThisComputer')}</strong> <span className="muted">· {L('ui.videoSettings.videosUpTo100Mb')}</span>
                </div>
                <div className="muted small">{L('ui.videoSettings.agentsSeeTheScenesAndRead')}</div>
              </div>
            </div>
            {voice && !voice.ready && (
              <div className="row">
                <span className="tag tag--warn">{L('ui.videoSettings.noSpeech')}</span>
                <div className="grow muted small">{L('ui.videoSettings.voiceModelHasntBeenDownloaded')}</div>
                {admin && (
                  <button className="btn btn--sm" onClick={() => openSettingsAt('app-dictation')}>
                    {L('ui.videoSettings.turnOnDictation')}
                  </button>
                )}
              </div>
            )}
            {admin ? (
              <div>
                <label className="field">
                  <span className="field__label">{L('ui.videoSettings.biggerVideosConnectGemini')}</span>
                  {/* Said before the key is pasted: where the videos go is the first thing to know, not a footnote. */}
                  <span className="hint hint--warn">{L('ui.videoSettings.withGeminiYourVideosAlso')}</span>
                  <div className="row">
                    <input className="grow" type="password" autoComplete="off" spellCheck={false} value={key} placeholder={L('ui.videoSettings.pasteTheKeyHere')} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && save(key)} />
                    <button className="btn" disabled={busy || !key.trim()} onClick={() => save(key)}>
                      {busy ? L('ui.videoSettings.checking') : L('ui.videoSettings.save')}
                    </button>
                  </div>
                  <span className="hint hint--flow">
                    {L('ui.videoSettings.videosUpTo1Gb')}
                    <a className="link" href={KEY_URL} target="_blank" rel="noreferrer" onClick={(e) => (e.preventDefault(), openExternal(KEY_URL))}>
                      {L('ui.videoSettings.getAFreeKey')}
                    </a>
                    {L('ui.videoSettings.appChecksTheKeyBeforeSaving')}
                  </span>
                </label>
                {error && <p className="note note--error">{error}</p>}
              </div>
            ) : (
              <p className="muted small">{L('ui.videoSettings.askAnAdminToConnectGemini')}</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
