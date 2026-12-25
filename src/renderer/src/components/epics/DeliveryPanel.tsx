// A delivery that waits for the person's ok, at the side: who handed it in, what they said, the files
// themselves (shown, not just named), what the reviewing agent thought, what opens up if it is approved, and
// the two ways out: "Aprovar", or "Pedir ajuste" with a few words about what to change.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_REVIEW_ROUNDS, type Epic } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { artifactUrl, toast, useStore, type Agent } from '../../store'
import { Face } from '../BoardTasks'
import { ReplyText } from '../Conversation'
import { Later } from '../Later'
import { bytes, FileViewer } from '../FileViewer'
import { act } from './epics'
import { LeaveAsk, useLeaveAsk } from './LeaveAsk'

function Files({ ids, who }: { ids: string[]; who: string }): ReactNode {
  const artifacts = useStore((s) => s.artifacts)
  const [at, setAt] = useState(0)
  const coming = useStore((s) => s.later.artifacts)
  if (!ids.length) return null
  const list = ids.flatMap((id) => artifacts.find((a) => a.id === id) ?? [])
  const a = list[Math.min(at, list.length - 1)]
  return (
    <div className="rv-view">
      <div className="rv-view-top">
        {list.length > 1 ? (
          <div className="bd-seg" role="group" aria-label={L('ui.epics.deliveryPanel.filesOfTheDelivery')}>
            {list.map((x, i) => <button key={x.id} aria-pressed={i === at} onClick={() => setAt(i)}>{x.title || x.name}</button>)}
          </div>
        ) : a ? <b style={{ fontSize: 13 }}>{a.title || a.name}</b> : null}
        {a && <small>{bytes(a.size)}</small>}
      </div>
      {!a && coming ? (
        <div className="rv-gone"><Later part="artifacts" /></div>
      ) : a ? (
        <div className="rv-body">
          <FileViewer key={a.id} url={artifactUrl(a)} kind={a.kind} name={a.name} title={a.title} size={a.size} loadText={() => call('artifactText', { id: a.id })} />
        </div>
      ) : (
        <div className="rv-gone">{L('ui.epics.deliveryPanel.fileIsntHereAnymoreAskFor', { who })}</div>
      )}
      {!coming && list.length > 0 && list.length < ids.length && <div className="rv-gone">{L('ui.epics.deliveryPanel.oneOfTheFilesIsntHereAnymore')}</div>}
    </div>
  )
}

export function DeliveryPanel({ t, allTasks, epic, agents, onClose }: { t: Task; allTasks: Task[]; epic: Epic | undefined; agents: Map<string, Agent>; onClose: () => void }): ReactNode {
  const [fixing, setFixing] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const maker = t.agentId ? agents.get(t.agentId) : undefined
  const reviewer = t.reviewerAgentId ? agents.get(t.reviewerAgentId) : undefined
  const who = maker?.name ?? L('ui.epics.deliveryPanel.agent')
  const unlocks = allTasks.filter((x) => x.blockedBy === t.id && x.state !== 'done')
  const round = Math.min((t.reviewRound ?? 0) + 1, MAX_REVIEW_ROUNDS)
  const delivery = t.delivery
  // Only a typed adjustment counts: a closed box holds nothing the person can lose.
  const dirty = fixing && note.trim() !== ''
  const { asking, tryClose, stay } = useLeaveAsk(dirty, busy, onClose)

  const approve = async (): Promise<void> => {
    setBusy(true)
    const r = await act(() => call('decideDelivery', { taskId: t.id, decision: 'accepted' }), L('ui.epics.deliveryPanel.iCouldntApproveItTryAgain'))
    setBusy(false)
    if (!r) return
    toast(unlocks.length ? L('ui.epics.deliveryPanel.approvedUnlockscountTasks', { unlocksCount: unlocks.length }) : L('ui.epics.deliveryPanel.approvedItCountsAsDone'))
    onClose()
  }
  const adjust = async (): Promise<void> => {
    if (!note.trim()) return setError(L('ui.epics.deliveryPanel.writeWhatNeedsToChange'))
    setError('')
    setBusy(true)
    const r = await act(() => call('decideDelivery', { taskId: t.id, decision: 'adjust', note: note.trim() }), L('ui.epics.deliveryPanel.iCouldntSendTheAdjustment'))
    setBusy(false)
    if (!r) return
    toast(L('ui.epics.deliveryPanel.whoGotTheAdjustmentAndIs', { who }))
    onClose()
  }

  return (
    <>
      <div className="rv-shade" onClick={tryClose} />
      <aside className="bd-side rv" role="dialog" aria-label={L('ui.epics.deliveryPanel.deliveryToReview')}>
        <div className="bd-side-body">
          <div className="bd-side-top">
            <Face agent={maker} size={36} />
            <div><b>{who}</b><small>{[maker?.role, L('ui.epics.deliveryPanel.handedItInForYourOk')].filter(Boolean).join(' · ')}</small></div>
            <span className="bd-grow" />
            <button className="bd-icon-btn" onClick={tryClose} aria-label={L('ui.epics.deliveryPanel.close')}>✕</button>
          </div>
          <h3 style={{ margin: '16px 0 0', fontSize: 20, lineHeight: 1.25, letterSpacing: '-0.015em', overflowWrap: 'anywhere' }}>{t.title}</h3>
          {epic && <span className="rv-chip">{L('ui.epics.deliveryPanel.epic')} · {epic.title}</span>}

          {delivery?.text.trim() ? <div className="rv-sec">{L('ui.epics.deliveryPanel.whatWasHandedIn')}</div> : null}
          {delivery?.text.trim() && <div className="rv-text"><ReplyText text={delivery.text} /></div>}
          <Files ids={delivery?.artifactIds ?? []} who={who} />
          {!delivery?.text.trim() && !delivery?.artifactIds.length && <div className="rv-note" style={{ marginTop: 16 }}><span /><span className="tx">{L('ui.epics.deliveryPanel.deliveryCameWithNoTextAnd')}</span></div>}

          {reviewer && t.reviewNote && t.reviewStage !== 'agent' && (
            <>
              <div className="rv-sec">{L('ui.epics.deliveryPanel.whatTheReviewerThought')}</div>
              <div className="rv-note"><Face agent={reviewer} size={28} /><span className="tx"><b>{reviewer.name}</b> {t.reviewNote}</span></div>
            </>
          )}
          {/* Passed to the area's head: the note is the earlier reviewer's and names them, not the one looking now. */}
          {t.reviewStage === 'agent' && t.reviewNote && <div className="rv-note" style={{ marginTop: 16 }}><span /><span className="tx">{t.reviewNote}</span></div>}
          {t.reviewStage === 'agent' && (
            <div className="rv-note" style={{ marginTop: 16 }}><span /><span className="tx">{L(t.delivery?.held ? 'ui.epics.deliveryPanel.waitsForTheHours' : 'ui.epics.deliveryPanel.reviewerHasntAnsweredYet', { name: reviewer?.name, hasName: reviewer?.name != null })}</span></div>
          )}

          <div className="rv-sec">{L('ui.epics.deliveryPanel.ifYouApprove')}</div>
          <div className="rv-next">
            {unlocks.length ? (
              <>{unlocks.length === 1 ? L('ui.epics.deliveryPanel.oneTaskUnlocks') : L('ui.epics.deliveryPanel.unlockscountTasksUnlock', { unlocksCount: unlocks.length })}{unlocks.map((x, i) => <span key={x.id}>{i > 0 && ', '}<b>{x.title}</b>{x.agentId && agents.get(x.agentId) ? ` (${agents.get(x.agentId)!.name})` : ''}</span>)}. </>
            ) : L('ui.epics.deliveryPanel.noOtherTaskWaitsOnThisOne')}
            {epic ? L('ui.epics.deliveryPanel.whatWasDecidedIsKeptInThe') : L('ui.epics.deliveryPanel.itCountsAsDone')}
          </div>

          {fixing && (
            <div className="rv-fix">
              <div className="rv-sec">{L('ui.epics.deliveryPanel.whatShouldChange')}</div>
              <textarea autoFocus value={note} maxLength={2000} placeholder={L('ui.epics.deliveryPanel.writeInYourOwnWordsWhoGets', { who })} aria-label={L('ui.epics.deliveryPanel.whatShouldChange2')} aria-invalid={!!error} onChange={(e) => setNote(e.target.value)} />
              {error && <div className="ng-err" role="alert">{error}</div>}
            </div>
          )}
        </div>
        <div className="bd-side-foot">
          {asking ? (
            <LeaveAsk onStay={stay} onLeave={onClose} />
          ) : (
            <>
              <span className="rv-foot-note">{L('ui.epics.deliveryPanel.roundRoundOfMaxreviewrounds', { round, maxReviewRounds: MAX_REVIEW_ROUNDS })}</span>
              {fixing ? (
                <>
                  <button className="bd-btn quiet" disabled={busy} onClick={() => (setFixing(false), setError(''), setNote(''))}>{L('ui.epics.deliveryPanel.cancel')}</button>
                  <button className="bd-btn ink" disabled={busy} onClick={() => void adjust()}>{L('ui.epics.deliveryPanel.sendAdjustment')}</button>
                </>
              ) : (
                <>
                  <button className="bd-btn quiet" disabled={busy} onClick={() => setFixing(true)}>{L('ui.epics.deliveryPanel.askForAnAdjustment')}</button>
                  <button className="bd-btn go" disabled={busy} onClick={() => void approve()}>{L('ui.epics.deliveryPanel.approve')}</button>
                </>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  )
}
