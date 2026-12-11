// The card of a video the person attached: the same card as any file, with where its preparation
// stands in one plain line (and the one thing that can be done about it). The status comes from the
// core's artifact events; a card that opens without one asks for it once.
import { useEffect, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { VideoStatus } from '../../../shared/video'
import { amAdmin, loadVideoStatus, openPanel, videoRetry, useStore, type Artifact } from '../store'
import { bytes } from './FileViewer'
import { Icon } from './ui'
import { needGeminiText, openSettingsAt } from './VideoAttach'
import { useVoice } from './VoiceSetup'

// `percent` is drawn beside the text but kept out of the live region: a screen reader isn't told every step.
type Line = { text: string; percent?: string; hint?: string; action?: { label: string; run: () => void } }

const WORKING: Record<string, () => string> = {
  copying: () => L('ui.videoCard.gettingTheVideoReady'),
  frames: () => L('ui.videoCard.lookingAtTheScenes'),
  listening: () => L('ui.videoCard.listeningToTheAudio'),
  'gemini-upload': () => L('ui.videoCard.sendingToGemini'),
  'gemini-watching': () => L('ui.videoCard.geminiIsWatching')
}

// What a failed or unfinished state says, and its one action. Never the core's own error text.
// A video refused before its file was copied (`kept` false) has nothing to prepare again, so it is never offered "Try again".
function failedLine(reason: 'format' | 'too-big' | 'no-engine' | 'other', ctx: { admin: boolean; gemini: boolean; id: string; kept: boolean }): Line {
  const retry = { label: L('ui.videoCard.tryAgain'), run: () => videoRetry(ctx.id) }
  const connect = { label: L('ui.videoCard.connectGemini'), run: () => openSettingsAt('app-video') }
  if (reason === 'other') return ctx.kept ? { text: L('ui.videoCard.iCouldntGetThisVideoReady'), action: retry } : { text: L('ui.videoCard.iCouldntTakeThisVideoInAttach') }
  // Without an admin to connect Gemini, trying again can't change the answer, so there is no button.
  if (reason === 'format' && !ctx.admin && !ctx.gemini) return { text: L('ui.videoCard.iCantOpenThisFormatHereAsk') }
  if (reason === 'format') {
    const action = ctx.admin && !ctx.gemini ? connect : ctx.kept ? retry : undefined
    return { text: L('ui.videoCard.iCantOpenThisFormatHere'), ...(action ? { action } : {}) }
  }
  // Too big for this computer, or a server that can't open videos itself: Gemini is the way, and once it is connected, trying again is.
  if (ctx.gemini) return ctx.kept ? { text: L('ui.videoCard.geminiIsConnectedNow'), action: retry } : { text: L('ui.videoCard.geminiIsConnectedNowAttach') }
  const text = reason === 'too-big' ? needGeminiText(ctx.admin) : ctx.admin ? L('ui.videoCard.thisServerCantOpenVideos') : needGeminiText(false)
  return { text, ...(ctx.admin ? { action: connect } : {}) }
}

function lineOf(status: VideoStatus, ctx: { admin: boolean; gemini: boolean; id: string; voiceReady: boolean; kept: boolean }): Line {
  if (status.phase === 'failed') return failedLine(status.reason, ctx)
  if (status.phase !== 'ready') {
    const base = (WORKING[status.phase] ?? WORKING.copying!)()
    // A 0% says nothing the phase doesn't, so the number waits until there is progress to show.
    const percent = status.pct !== undefined && status.pct > 0 ? `${Math.round(status.pct)}%` : undefined
    return { text: base, ...(percent ? { percent } : {}), hint: L('ui.videoCard.agentAnswersAsSoonAsTheVideo') }
  }
  if (status.noVoice) {
    const text = L('ui.videoCard.iCouldntHearWhatsSaidInThe')
    if (ctx.voiceReady) return { text, action: { label: L('ui.videoCard.transcribeNow'), run: () => videoRetry(ctx.id) } }
    return { text, ...(ctx.admin ? { action: { label: L('ui.videoCard.downloadTheVoiceModel'), run: () => openSettingsAt('app-dictation') } } : {}) }
  }
  const text = L('ui.videoCard.readyForTheAgents')
  if (status.fellBack) return { text, hint: L('ui.videoCard.geminiDidntAnswerIPrepared') }
  return { text, ...(status.engine === 'gemini' ? { hint: L('ui.videoCard.byGemini') } : {}) }
}

export function VideoCard({ a, open, save }: { a: Artifact; open: boolean; save: ReactNode }): ReactNode {
  const status = useStore((s) => s.videos[a.id])
  const admin = useStore(amAdmin)
  const gemini = useStore((s) => !!s.settings.videoGemini)
  // Only a video with no speech transcript needs to know whether dictation's model has arrived.
  const needVoice = status?.phase === 'ready' && !!status.noVoice
  useEffect(() => loadVideoStatus(a.id), [a.id])
  const show = (): void => openPanel({ kind: 'artifact', id: a.id })
  const working = status && status.phase !== 'ready' && status.phase !== 'failed' ? status : null
  const pct = working?.pct
  const kept = a.size > 0
  return (
    <div className={`artifact-card video-card ${open ? 'is-open' : ''}`}>
      <div className="video-card__body">
        <button className="artifact-card__main" onClick={show}>
          <span className="artifact-card__icon">
            <Icon name="play" size={16} />
          </span>
          <span className="artifact-card__text">
            <strong>{a.title}</strong>
            <span className="muted small">
              {L('ui.videoCard.video')}
              {kept && ` · ${bytes(a.size)}`}
            </span>
          </span>
        </button>
        {status && (needVoice ? <VoiceLine id={a.id} status={status} admin={admin} gemini={gemini} kept={kept} /> : <StatusLine line={lineOf(status, { admin, gemini, id: a.id, voiceReady: false, kept })} />)}
        {working && (
          <div
            className={`video-card__bar ${pct === undefined ? 'is-indeterminate' : ''}`}
            role="progressbar"
            aria-label={L('ui.videoCard.gettingTheVideoReady2')}
            aria-valuemin={0}
            aria-valuemax={100}
            {...(pct === undefined ? {} : { 'aria-valuenow': Math.round(pct) })}
          >
            <i style={pct === undefined ? undefined : { width: `${Math.min(100, Math.max(0, pct))}%` }} />
          </div>
        )}
      </div>
      <button className="artifact-card__open" onClick={show}>
        {L('ui.videoCard.open')}
      </button>
      {save}
    </div>
  )
}

// Split out so dictation's state is read only for the card that has a use for it.
function VoiceLine({ id, status, admin, gemini, kept }: { id: string; status: VideoStatus; admin: boolean; gemini: boolean; kept: boolean }): ReactNode {
  const voiceReady = !!useVoice()?.ready
  return <StatusLine line={lineOf(status, { admin, gemini, id, voiceReady, kept })} />
}

// One line, announced when it changes; its action (at most one) sits at the end of it.
function StatusLine({ line }: { line: Line }): ReactNode {
  return (
    <div className="video-card__state small">
      <span>
        <span role="status" aria-live="polite">
          {line.text}
        </span>
        {line.percent && <span aria-hidden="true"> {line.percent}</span>}
        {line.hint && <span className="muted"> · {line.hint}</span>}
      </span>
      {line.action && (
        <button type="button" className="link" onClick={line.action.run}>
          {line.action.label}
        </button>
      )}
    </div>
  )
}
