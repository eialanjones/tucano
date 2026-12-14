// What the board's cards say about epic work: which epic a task belongs to, what it waits on, who is reviewing
// its delivery, that it needs the person's ok, that it finished without handing in, and who accepted it.
// Board.tsx places them; they keep the same data-card / focus / open behaviour as the board's other cards.
import { useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { MAX_REVIEW_ROUNDS, type Epic } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { navigate, toast, type Agent } from '../../store'
import { Check, Face } from '../BoardTasks'
import { ago } from '../ui'
import { act } from './epics'
import { minutes } from './BoardRhythm'
import { clockLabel, ClockLine, useOpenWork, WaitChip, WorkStatus } from './WorkStatus'
import { onHold, stuckWait } from '../../../../shared/board-work'

interface CardProps {
  t: Task
  focus: boolean
  onOpen: () => void
  agents: Map<string, Agent>
  tag?: ReactNode
}

const stop = (e: ReactMouseEvent): void => e.stopPropagation()
const openOnKey = (onOpen: () => void) => (e: ReactKeyboardEvent): void => {
  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault()
    onOpen()
  }
}
const Lock = (): ReactNode => <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>

// The small label with the epic a task is part of; it opens that epic's page.
export function EpicTag({ epic }: { epic: Epic }): ReactNode {
  return (
    <button className="ep-tag" title={epic.title} aria-label={L('ui.epics.epicCards.openTheEpicTitle', { title: epic.title })} onClick={(e) => (stop(e), navigate({ kind: 'board', tab: 'epics', epic: epic.id }))} onPointerDown={stop}>
      <span>{epic.title}</span>
    </button>
  )
}

// Under a to-do or a card: the epic it belongs to and what it waits on.
export function EpicExtras({ epic, blocker, showTag }: { epic: Epic | undefined; blocker: Task | undefined; showTag: boolean }): ReactNode {
  return (
    <>
      {epic && showTag && <EpicTag epic={epic} />}
      {blocker && <div className="ep-lock"><Lock /><span>{L('ui.epics.epicCards.waitsForTitleToBeAccepted', { title: blocker.title })}</span></div>}
    </>
  )
}

// On an agent's card that is the work of an epic task: its epic, and that it is being redone after an adjustment.
export function WorkExtras({ t, epic, showTag, agents, now }: { t: Task; epic: Epic | undefined; showTag: boolean; agents: Map<string, Agent>; now: number }): ReactNode {
  const redo = (t.reviewRound ?? 0) > 0 && !!t.reviewNote
  return (
    <>
      {epic && showTag && <EpicTag epic={epic} />}
      {t.startedBy && <WorkStatus t={t} agents={agents} now={now} withAgent={false} onCard />}
      {redo && <div className="ep-rv warm">{L('ui.epics.epicCards.adjustmentWasAskedRoundMin', { min: Math.min((t.reviewRound ?? 0) + 1, MAX_REVIEW_ROUNDS), maxReviewRounds: MAX_REVIEW_ROUNDS })}</div>}
    </>
  )
}

// Handed in, in Revisão: what waits for the person's decision (`mine`), and the calm cards of what the reviewing agent
// has: being checked now, or `queued` (still to be sent to the reviewer). Those have no button; opening one still lets the
// person decide.
export function ReviewCard({ t, focus, onOpen, agents, tag, queued }: CardProps & { queued?: { reviewer?: Agent } }): ReactNode {
  const maker = t.agentId ? agents.get(t.agentId) : undefined
  const reviewer = t.reviewerAgentId ? agents.get(t.reviewerAgentId) : undefined
  const mine = t.reviewStage === 'person' && !queued
  const waitName = queued?.reviewer?.name
  const label = mine ? L('ui.epics.epicCards.titleHandedInNeedsYourDecision', { title: t.title }) : queued ? L('ui.epics.epicCards.titleHandedInInTheReviewers', { title: t.title, hasWaitName: !!waitName, waitName }) : L('ui.epics.epicCards.titleHandedInTheReviewer', { title: t.title, name: reviewer?.name, hasName: reviewer?.name != null })
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card ${mine ? 'wait' : 'calm'} ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={label}>
      <div className="bd-c-top"><Face agent={maker} /><span className="nm">{maker?.name ?? L('ui.epics.epicCards.agent')}</span>{mine ? <span className="st">{L('ui.epics.epicCards.needsYourDecision')}</span> : <span className="time">{t.delivery ? ago(t.delivery.at) : ''}</span>}</div>
      <div className="bd-c-title">{t.title}</div>
      {tag}
      {mine ? (
        <>
          {reviewer && t.reviewNote && <div className="ep-rv"><Face agent={reviewer} size={18} /><span><b>{reviewer.name}</b> {L('ui.epics.epicCards.reviewedItAndLeftANote')}</span></div>}
          <div className="bd-acts" onClick={stop}><button className="bd-btn ink sm" onClick={onOpen}>{L('ui.epics.epicCards.seeAndDecide')}</button></div>
        </>
      ) : queued ? (
        <div className="ep-rv quiet">{waitName ? L('ui.epics.epicCards.inWaitnameSQueue', { waitName }) : L('ui.epics.epicCards.inTheReviewersQueue')}</div>
      ) : (
        <div className="ep-rv">
          {reviewer ? <><Face agent={reviewer} size={18} /><span>{t.delivery?.unfinished ? L('ui.epics.epicCards.stoppedWithoutHandingInName', { name: reviewer.name }) : <><b>{reviewer.name}</b> {L('ui.epics.epicCards.isCheckingIt')}</>}</span></> : <span>{L('ui.epics.epicCards.deliveryIsBeingChecked')}</span>}
        </div>
      )}
    </div>
  )
}

// Started, but the agent's own card isn't on the board: it was only just handed over, the person just asked for the
// delivery (`ask.asking`: the card glows and the ask can't be sent twice), the agent answered that ask without handing
// in (`ask.answer`), or it came to rest without handing anything in. Every one of these is this same card: asking
// never opens another.
export function UnfinishedCard({ t, focus, onOpen, onDown, agents, tag, starting, now, ask, auto }: CardProps & { starting: boolean; now: number; ask: { asking: boolean; answer?: string }; auto?: { askedAt?: number; nudgeAt?: number }; onDown?: (e: ReactPointerEvent) => void }): ReactNode {
  const [busy, setBusy] = useState(false)
  const openWork = useOpenWork(t)
  const a = t.agentId ? agents.get(t.agentId) : undefined
  const name = a?.name ?? L('ui.epics.epicCards.agent2')
  // Started by one agent and passed to another: the ask goes to the one who holds it now.
  const first = t.startedBy && t.agentId && t.startedBy !== t.agentId ? agents.get(t.startedBy) : undefined
  const asking = !starting && ask.asking
  // On the clock: done for now, it only waits for its time. Small and quiet: the details are in the task's panel.
  const stuck = !starting && !asking && stuckWait(t)
  const clocked = !starting && !asking && !stuck && onHold(t, now)
  const answer = !starting && !asking && !clocked && !stuck ? ask.answer : undefined
  const run = async (job: () => Promise<unknown>, done: string, failed: string): Promise<void> => {
    setBusy(true)
    const r = await act(job, failed)
    setBusy(false)
    if (r) toast(done)
  }
  // The app follows up by itself: one quiet line, and no buttons on the card.
  const autoLine = (): ReactNode => (
    <div className="ep-rv" role="status">
      {auto?.askedAt ? L('ui.epics.epicCards.appAskedForTheDeliveryAgo', { ago: ago(auto.askedAt, now), name })
        : auto?.nudgeAt && auto.nudgeAt > now ? L('ui.epics.epicCards.stoppedWithoutHandingInThe', { minutes: minutes(auto.nudgeAt) })
        : L('ui.epics.epicCards.stoppedWithoutHandingInThe2')}
    </div>
  )
  const askBtn = (cls: string, label: string): ReactNode => <button className={`bd-btn ${cls} sm`} disabled={busy} onClick={() => void run(() => call('askDelivery', { taskId: t.id }), L('ui.epics.epicCards.askedNameWillHandItIn', { name }), L('ui.epics.epicCards.iCouldntAskForTheDelivery'))}>{label}</button>
  const countBtn = (cls: string): ReactNode => <button className={`bd-btn ${cls} sm`} disabled={busy} onClick={() => void run(() => call('deliverTask', { taskId: t.id }), L('ui.epics.epicCards.deliveryRecorded'), L('ui.epics.epicCards.iCouldntRecordTheDelivery'))}>{L('ui.epics.epicCards.countAsHandedIn')}</button>
  if (clocked)
    return (
      <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card clock ${focus ? 'focus' : ''}`} onPointerDown={onDown} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L('ui.epics.epicCards.titleOnTheClockClocklabel', { title: t.title, clockLabel: clockLabel(t, now) })}>
        <div className="bd-c-top"><Face agent={a} /><span className="nm">{name}</span></div>
        <div className="bd-c-title">{t.title}</div>
        {tag}
        {t.progress?.until !== undefined ? <ClockLine t={t} now={now} /> : <div className="ep-rv" role="status">{L('ui.epics.epicCards.comesBackWhenTheOtherTask')}</div>}
        <WaitChip p={t.progress} after />
      </div>
    )
  const label = starting ? L('ui.epics.epicCards.titleStarting', { title: t.title }) : asking ? L('ui.epics.epicCards.titleDeliveryAsked', { title: t.title }) : stuck ? L('ui.epics.epicCards.titleStoppedChecking', { title: t.title }) : L('ui.epics.epicCards.titleFinishedWithoutHanding', { title: t.title })
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card ${starting || asking ? 'live' : ''} ${stuck ? 'stuck' : ''} ${focus ? 'focus' : ''}`} onPointerDown={onDown} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={label}>
      <div className="bd-c-top"><Face agent={a} busy={starting || asking} /><span className="nm">{name}</span>{(starting || asking) && <span className="time"><span className="bd-typing" aria-hidden="true"><i /><i /><i /></span></span>}</div>
      <div className="bd-c-title">{t.title}</div>
      {tag}
      {first && !starting && <div className="ep-hand"><Face agent={first} size={16} /><span>{L('ui.epics.epicCards.nameStartedItNowName2Has', { name: first.name, name2: name })}</span></div>}
      {!starting && !asking && !answer && (t.startedBy || stuck) && <WorkStatus t={t} agents={agents} now={now} withAgent={false} onCard showQuiet={false} />}
      {starting ? (
        <div className="ep-rv">{L('ui.epics.epicCards.starting')}</div>
      ) : asking ? (
        <>
          <div className="ep-rv" role="status">{L('ui.epics.epicCards.youAskedForTheDeliveryAgo', { ago: ago(t.askedAt!, now), name })}</div>
          <div className="bd-acts" onClick={stop}><button className="bd-btn soft sm" onClick={openWork}>{L('ui.epics.epicCards.seeTheConversation')}</button></div>
        </>
      ) : stuck ? null : answer ? (
        <>
          {auto ? autoLine() : <div className="ep-rv warm">{L('ui.epics.epicCards.answeredButDidNotHandItIn')}</div>}
          <div className="ep-said" title={answer}>{answer}</div>
          {!auto && <div className="bd-acts" onClick={stop}>{countBtn('ink')}{askBtn('soft', L('ui.epics.epicCards.askAgain'))}</div>}
        </>
      ) : (
        <>
          {!t.progress?.waitingOn && (auto ? autoLine() : <div className="ep-rv warm">{L('ui.epics.epicCards.finishedWithoutHandingIn')}</div>)}
          {!auto && (
            <div className="bd-acts" onClick={stop}>
              {t.startedBy ? <>{askBtn('ink', L('ui.epics.epicCards.askForTheDelivery'))}{countBtn('soft')}</> : <>{countBtn('ink')}{askBtn('soft', L('ui.epics.epicCards.askForTheDelivery'))}</>}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// Accepted: small, with who said yes.
export function AcceptedCard({ t, focus, onOpen, agents, you, tag }: CardProps & { you: string }): ReactNode {
  const by = !t.acceptedBy ? undefined : t.acceptedBy === you ? L('ui.epics.epicCards.acceptedByYou') : agents.has(t.acceptedBy) ? L('ui.epics.epicCards.acceptedByName', { name: agents.get(t.acceptedBy)!.name }) : L('ui.epics.epicCards.acceptedBySomeoneElse')
  const said = t.result || t.delivery?.text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean)
  const at = t.acceptedAt ?? t.doneAt
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card done acc ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L('ui.epics.epicCards.titleAccepted', { title: t.title })}>
      <div className="bd-done-row"><Check /><div className="bd-c-title">{t.title}</div>{!!at && <span className="time">{new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>}</div>
      {said && <div className="bd-res"><span>{said}</span></div>}
      <div className="bd-made"><span className="ep-acc">{by ?? L('ui.epics.epicCards.acceptedOnDelivery')}</span></div>
      {tag}
    </div>
  )
}
