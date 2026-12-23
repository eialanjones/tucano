// Work an agent has on a board task (it stays in "Fazendo" while the agent works): where it stands in plain
// words (who, since when, the agent's last word, who it waits on, whether it went quiet) and the ways to push
// it along. Used on the Fazendo card, on the agent's live card and in the task's side panel.
import { useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { askPending, onClock, quietFor, stuckWait } from '../../../../shared/board-work'
import type { Message, Task, WorkProgress } from '../../../../shared/types'
import { call } from '../../rpc'
import { getState, loadThread, messageById, navigate, openThread, toast, useStore, type Agent } from '../../store'
import { useThread } from '../../opening-rest'
import { Face } from '../BoardTasks'
import { ago } from '../ui'
import { act } from './epics'

// The agent's last word, one line, without the markdown marks.
const oneLine = (text: string): string => text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean) ?? ''

// What the wait depends on, in one short line (the agent's kind/about/waitingOn). `ext`: it depends on someone outside.
// Old data without a kind keeps the plain "Esperando: …".
export function waitWords(p: WorkProgress | undefined): { text: string; ext: boolean; person?: boolean } | undefined {
  if (!p?.waitingOn) return p?.kind === 'decision' && p.about ? { text: L('ui.epics.workStatus.dateDecidedByAbout', { about: p.about }), ext: false } : undefined
  const on = p.waitingOn
  switch (p.kind) {
    case 'event': return { text: L('ui.epics.workStatus.waitsForOn', { on }), ext: false }
    case 'teammate': return { text: p.about ? L('ui.epics.workStatus.waitsForAboutOn', { about: p.about, on }) : L('ui.epics.workStatus.waitsForOn', { on }), ext: false }
    case 'outside': return { text: p.about ? L('ui.epics.workStatus.dependsOnSomeoneOutsideAbout', { about: p.about, on }) : L('ui.epics.workStatus.dependsOnSomeoneOutsideOn', { on }), ext: true }
    case 'decision': return { text: p.about ? L('ui.epics.workStatus.dateDecidedByAbout', { about: p.about }) : L('ui.epics.workStatus.waitingOn', { on }), ext: false }
    // A wait on a person ("Alan: responder X", written by the core): their name, in the person's violet.
    case 'task':
      if (p.about && on.startsWith(`${p.about}:`)) return { text: L('ui.epics.workStatus.waitsOnOn', { on }), ext: false, person: true }
      return { text: p.about ? L('ui.epics.workStatus.waitsForAboutToBeAccepted', { about: p.about }) : L('ui.epics.workStatus.waitingOn', { on }), ext: false }
    default: return { text: L('ui.epics.workStatus.waitingOn', { on }), ext: false }
  }
}

// The reason chip. `after`: it sits under the clock line.
export function WaitChip({ p, after = false }: { p: WorkProgress | undefined; after?: boolean }): ReactNode {
  const w = waitWords(p)
  return w ? <span className={`wk-chip${w.ext ? ' ext' : ''}${w.person ? ' person' : ''}${after ? ' after' : ''}`} title={w.text}>{w.text}</span> : null
}

// ---------- the clock ----------
// A task on the clock (src/shared/board-work.ts onClock) waits only for a time: the ring fills as that time nears.

// When it comes back, in plain words: "às 16:35", "amanhã às 09:00", "sex., 5 de dez. às 09:00".
function clockWhen(at: number, now: number): string {
  const hm = new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  const day = (d: number): string => new Date(d).toDateString()
  if (day(at) === day(now)) return L('ui.epics.workStatus.atHm', { hm })
  if (day(at) === day(now + 86_400_000)) return L('ui.epics.workStatus.tomorrowAtHm', { hm })
  return L('ui.epics.workStatus.tolocaledatestringAtHm', { toLocaleDateString: new Date(at).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' }), hm })
}

// How long is left: "faltam 15 h 25 min", "faltam 3 dias", "falta 1 min".
function clockLeft(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000))
  if (min >= 48 * 60) return L('ui.epics.workStatus.roundDaysLeft', { round: Math.round(min / 1440) })
  const h = Math.floor(min / 60)
  const m = min % 60
  const words = h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
  return min === 1 ? L('ui.epics.workStatus.n1MinLeft') : L('ui.epics.workStatus.wordsLeft', { words })
}

// When a task on the clock comes back, for a card's label: "volta às 16:35".
export const clockLabel = (t: Task, now: number): string => L('ui.epics.workStatus.comesBackClockwhen', { clockWhen: clockWhen(t.progress?.until ?? now, now) })

// The ring and when the task comes back. `todo`: it hasn't started yet, so the time is when it may start.
export function ClockLine({ t, now, todo = false }: { t: Task; now: number; todo?: boolean }): ReactNode {
  const until = t.progress?.until ?? now
  const from = t.progress?.at ?? now
  const done = until > from ? Math.min(1, Math.max(0, (now - from) / (until - from))) : 1
  const r = 11
  const len = 2 * Math.PI * r
  return (
    <>
    <div className="wk-clock">
      <svg className="wk-ring" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="3" className="track" />
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="3" className="arc" strokeDasharray={`${(done * len).toFixed(1)} ${len.toFixed(1)}`} transform="rotate(-90 14 14)" strokeLinecap="round" />
      </svg>
      <span>
        <b>{todo ? L('ui.epics.workStatus.canStartClockwhen', { clockWhen: clockWhen(until, now) }) : L('ui.epics.workStatus.comesBackOnItsOwnClockwhen', { clockWhen: clockWhen(until, now) })}</b>
        <small>{clockLeft(until - now)}</small>
      </span>
    </div>
    {todo && (t.progress?.kind === 'decision' || t.progress?.kind === 'event') && <WaitChip p={t.progress} after />}
    </>
  )
}

// The agent stopped checking: the same wait came back WAIT_MAX_ROUNDS times. One clear state and three ways out.
// Sending it back is two steps, as in WorkActions: a question first, so one stray click does not send the task back.
function StuckWait({ t }: { t: Task }): ReactNode {
  const [pending, setPending] = useState<'extend' | 'return' | undefined>(undefined)
  const [sure, setSure] = useState(false)
  const openWork = useOpenWork(t)
  const rounds = t.progress?.rounds
  const on = t.progress?.waitingOn
  const busy = pending !== undefined
  const run = async (which: 'extend' | 'return', job: () => Promise<unknown>, done: string, failed: string): Promise<void> => {
    setPending(which)
    const r = await act(job, failed)
    setPending(undefined)
    setSure(false)
    if (r) toast(done)
  }
  return (
    <div className="wk wk-stuck">
      <div className="wk-clock">
        <span className="wk-ring-stop" aria-hidden="true" />
        <span>
          <b>{L('ui.epics.workStatus.stoppedChecking')}</b>
          {(rounds || on) && <small>{[rounds ? L('ui.epics.workStatus.roundRoundsWaiting', { rounds }) : '', on ?? ''].filter(Boolean).join(': ')}</small>}
        </span>
      </div>
      <span className="wk-chip warn after">{L('ui.epics.workStatus.needsSomeoneToUnblockIt')}</span>
      <div className="wk-acts tight" onClick={(e) => e.stopPropagation()}>
        <button className="bd-btn ink sm" disabled={busy} onClick={openWork}>{L('ui.epics.workStatus.seeWhatIsMissing')}</button>
        <button className="bd-btn soft sm" disabled={busy} onClick={() => void run('extend', () => call('extendWait', { taskId: t.id }), L('ui.epics.workStatus.doneItWaits1MoreDay'), L('ui.epics.workStatus.iCouldntGiveIt1MoreDayTry'))}>{pending === 'extend' ? L('ui.epics.workStatus.oneMoment') : L('ui.epics.workStatus.wait1MoreDay')}</button>
        {!t.epicId && (sure ? (
          <span className="wk-sure">
            <span>{L('ui.epics.workStatus.sendItBackToToDo')}</span>
            <button className="bd-btn quiet sm" disabled={busy} onClick={() => setSure(false)}>{L('ui.epics.workStatus.cancel')}</button>
            <button className="bd-btn ink sm" disabled={busy} onClick={() => void run('return', () => call('returnTask', { taskId: t.id }), L('ui.epics.workStatus.backInToDo'), L('ui.epics.workStatus.iCouldntSendTheTaskBackTry'))}>{pending === 'return' ? L('ui.epics.workStatus.oneMoment') : L('ui.epics.workStatus.yesSendItBack')}</button>
          </span>
        ) : <button className="bd-btn quiet sm" disabled={busy} onClick={() => setSure(true)}>{L('ui.epics.workStatus.sendBackToToDo')}</button>)}
      </div>
    </div>
  )
}

// On a card (onCard) it is light: one muted line, the agent's last word and one state (waiting, else quiet).
// showQuiet=false hides the quiet note when another warning already shows.
export function WorkStatus({ t, agents, now, withAgent = true, onCard = false, showQuiet = true }: { t: Task; agents: Map<string, Agent>; now: number; withAgent?: boolean; onCard?: boolean; showQuiet?: boolean }): ReactNode {
  const a = t.agentId ? agents.get(t.agentId) : undefined
  const quiet = quietFor(t, now)
  const word = t.progress?.text ? oneLine(t.progress.text) : ''
  const days = quiet ? Math.max(1, Math.floor(quiet / 86_400_000)) : 0
  const quietNote = showQuiet && quiet !== undefined ? <div className="wk-quiet">{days === 1 ? L('ui.epics.workStatus.noNewsFor1Day') : L('ui.epics.workStatus.noNewsForDaysDays', { days })}</div> : null
  const clocked = onClock(t, now)
  if (stuckWait(t)) return <StuckWait t={t} />
  if (onCard && clocked) return <div className="wk"><ClockLine t={t} now={now} /><WaitChip p={t.progress} after /></div>
  if (clocked)
    return (
      <div className="wk">
        {withAgent && <div className="wk-top"><Face agent={a} size={18} /><b>{a?.name ?? L('ui.epics.workStatus.agent')}</b><span className="wk-tag">{L('ui.epics.workStatus.onTheClock')}</span></div>}
        <ClockLine t={t} now={now} />
        <WaitChip p={t.progress} after />
        {t.progress?.text && <div className="wk-check"><span>{L('ui.epics.workStatus.whatTheAgentWillCheck', { name: a?.name, hasName: a?.name != null })}</span>{t.progress.text}</div>}
      </div>
    )
  if (onCard) {
    const when = t.startedAt !== undefined ? ago(t.startedAt, now) : undefined
    const started = t.startedBy ? L('ui.epics.workStatus.startedOnItsOwn', { hasWhen: !!when, when }) : when ? L('ui.epics.workStatus.startedWhen', { when }) : undefined
    return (
      <div className="wk">
        {started && <div className="wk-top wk-muted">{started}</div>}
        {word && <div className="wk-word" title={t.progress?.text}>{word}</div>}
        {waitWords(t.progress) ? <WaitChip p={t.progress} /> : quietNote}
      </div>
    )
  }
  return (
    <div className="wk">
      <div className="wk-top">
        {withAgent && <><Face agent={a} size={18} /><b>{a?.name ?? L('ui.epics.workStatus.agent')}</b></>}
        {t.startedAt !== undefined && <span>{L('ui.epics.workStatus.startedAgo', { ago: ago(t.startedAt, now) })}</span>}
        {t.startedBy && <span className="wk-tag">{L('ui.epics.workStatus.startedOnItsOwn2')}</span>}
      </div>
      {word && <div className="wk-word" title={t.progress?.text}>{word}</div>}
      <WaitChip p={t.progress} />
      {quietNote}
    </div>
  )
}

// Opens the conversation where the agent does the work, on its thread when it has one.
export function useOpenWork(t: Task): () => void {
  const messages = useStore((s) => s.messages)
  const open = (messages: Record<string, Message[]>): void => {
    const m = t.workMessageId ? Object.values(messages).flat().find((x) => x.id === t.workMessageId) : undefined
    const conversationId = m?.conversationId ?? t.conversationId
    if (!conversationId) return void toast(L('ui.epics.workStatus.iCouldntFindThisTasksConversation'))
    navigate({ kind: 'conversation', id: conversationId, message: m?.threadId ?? t.workMessageId })
    if (m?.threadId) openThread(m.threadId)
    else if (m?.board) openThread(m.id) // the Quadro's own message is a card: the work is in its thread
  }
  return () => {
    const id = t.workMessageId
    // Opened light, its message may not be here yet: its thread first.
    if (getState().partial && id && !messageById(getState(), id)) void loadThread(id).then(() => open(getState().messages))
    else open(messages)
  }
}

// The buttons of work in progress: "Pedir a entrega" is the main one; the rest are soft.
export function WorkActions({ t, agents, epic }: { t: Task; agents: Map<string, Agent>; epic: boolean }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const openWork = useOpenWork(t)
  const messages = useStore((s) => s.messages)
  useThread(t.askedAt !== undefined ? t.workMessageId : undefined)
  const name = (t.agentId ? agents.get(t.agentId)?.name : undefined) ?? L('ui.epics.workStatus.agent')
  // The ask already sent and not answered yet: the line says so, and there's nothing to click twice.
  const now = Date.now()
  const answeredAt = t.askedAt !== undefined && t.workMessageId ? Object.values(messages).flat().filter((m) => m.author.kind === 'agent' && m.author.id === t.agentId && m.at > t.askedAt! && m.run?.status !== 'working' && (m.run?.replyTo === t.workMessageId || m.threadId === t.workMessageId)).at(-1)?.at : undefined
  const asking = askPending(t, now, answeredAt)
  const clocked = onClock(t, now)
  const run = async (job: () => Promise<unknown>, done: string, failed: string): Promise<void> => {
    setBusy(true)
    const r = await act(job, failed)
    setBusy(false)
    setSure(false)
    if (r) toast(done)
  }
  return (
    <div className="wk-acts">
      {clocked ? (
        <>
          <button className="bd-btn ink" disabled={busy} title={L('ui.epics.workStatus.doesntWaitOutTheRestTheAgent')} onClick={() => void run(() => call('wakeTask', { taskId: t.id, close: true }), L('ui.epics.workStatus.toldNameWillCheckAndHand', { name }), L('ui.epics.workStatus.iCouldntTellThemTryAgain'))}>{L('ui.epics.workStatus.handItInNow')}</button>
          <button className="bd-btn soft" disabled={busy} title={L('ui.epics.workStatus.agentChecksNowBeforeTheSet')} onClick={() => void run(() => call('wakeTask', { taskId: t.id }), L('ui.epics.workStatus.nameWillCheckNow', { name }), L('ui.epics.workStatus.iCouldntWakeTheTaskTryAgain'))}>{L('ui.epics.workStatus.checkItNow')}</button>
        </>
      ) : asking ? (
        <span className="wk-asked" role="status"><span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>{L('ui.epics.workStatus.youAskedForTheDeliveryAgo', { ago: ago(t.askedAt!, now), name })}</span>
      ) : (
        <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => call('askDelivery', { taskId: t.id }), L('ui.epics.workStatus.askedNameWillHandItIn', { name }), L('ui.epics.workStatus.iCouldntAskForTheDelivery'))}>{answeredAt !== undefined ? L('ui.epics.workStatus.askAgain') : L('ui.epics.workStatus.askForTheDelivery')}</button>
      )}
      <button className="bd-btn soft" disabled={busy} onClick={openWork}>{L('ui.epics.workStatus.seeTheConversation')}</button>
      {!clocked && <button className="bd-btn soft" disabled={busy} title={L('ui.epics.workStatus.usesTheAgentsLastReplyAs')} onClick={() => void run(() => call('deliverTask', { taskId: t.id }), L('ui.epics.workStatus.deliveryRecordedItIsUpTo'), L('ui.epics.workStatus.iCouldntRecordTheDelivery'))}>{L('ui.epics.workStatus.countAsHandedIn')}</button>}
      {!epic && (sure ? (
        <span className="wk-sure">
          <span>{L('ui.epics.workStatus.sendItBackToToDo')}</span>
          <button className="bd-btn quiet" disabled={busy} onClick={() => setSure(false)}>{L('ui.epics.workStatus.cancel')}</button>
          <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => call('returnTask', { taskId: t.id }), L('ui.epics.workStatus.backInToDo'), L('ui.epics.workStatus.iCouldntSendTheTaskBackTry'))}>{L('ui.epics.workStatus.yesSendItBack')}</button>
        </span>
      ) : <button className="bd-btn quiet" disabled={busy} onClick={() => setSure(true)}>{L('ui.epics.workStatus.sendBackToToDo')}</button>)}
    </div>
  )
}
