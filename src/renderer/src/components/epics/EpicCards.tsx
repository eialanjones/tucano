// What the board's cards say about epic work: which epic a task belongs to, what it waits on, who is reviewing
// its delivery, that it needs the person's ok, that it finished without handing in, and who accepted it.
// Board.tsx places them; they keep the same data-card / focus / open behaviour as the board's other cards.
import { useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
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
import { onClock, stuckWait } from '../../../../shared/board-work'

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
    <button className="ep-tag" title={epic.title} aria-label={L(`Abrir o épico ${epic.title}`, `Open the epic ${epic.title}`)} onClick={(e) => (stop(e), navigate({ kind: 'board', tab: 'epics', epic: epic.id }))} onPointerDown={stop}>
      <span>{epic.title}</span>
    </button>
  )
}

// Under a to-do or a card: the epic it belongs to and what it waits on.
export function EpicExtras({ epic, blocker, showTag }: { epic: Epic | undefined; blocker: Task | undefined; showTag: boolean }): ReactNode {
  return (
    <>
      {epic && showTag && <EpicTag epic={epic} />}
      {blocker && <div className="ep-lock"><Lock /><span>{L(`Espera “${blocker.title}” ser aceita`, `Waits for “${blocker.title}” to be accepted`)}</span></div>}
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
      {redo && <div className="ep-rv warm">{L(`Pediram um ajuste · rodada ${Math.min((t.reviewRound ?? 0) + 1, MAX_REVIEW_ROUNDS)} de ${MAX_REVIEW_ROUNDS}`, `An adjustment was asked · round ${Math.min((t.reviewRound ?? 0) + 1, MAX_REVIEW_ROUNDS)} of ${MAX_REVIEW_ROUNDS}`)}</div>}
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
  const label = mine ? L(`${t.title}, entregue, precisa da sua decisão`, `${t.title}, handed in, needs your decision`) : queued ? L(`${t.title}, entregue, na fila ${waitName ? `de ${waitName}` : 'do revisor'}`, `${t.title}, handed in, in ${waitName ? `${waitName}'s` : 'the reviewer’s'} queue`) : L(`${t.title}, entregue, ${reviewer?.name ?? 'o revisor'} está conferindo`, `${t.title}, handed in, ${reviewer?.name ?? 'the reviewer'} is checking it`)
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card ${mine ? 'wait' : 'calm'} ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={label}>
      <div className="bd-c-top"><Face agent={maker} /><span className="nm">{maker?.name ?? L('Agente', 'Agent')}</span>{mine ? <span className="st">{L('precisa da sua decisão', 'needs your decision')}</span> : <span className="time">{t.delivery ? ago(t.delivery.at) : ''}</span>}</div>
      <div className="bd-c-title">{t.title}</div>
      {tag}
      {mine ? (
        <>
          {reviewer && t.reviewNote && <div className="ep-rv"><Face agent={reviewer} size={18} /><span><b>{reviewer.name}</b> {L('revisou e deixou uma nota', 'reviewed it and left a note')}</span></div>}
          <div className="bd-acts" onClick={stop}><button className="bd-btn ink sm" onClick={onOpen}>{L('Ver e decidir', 'See and decide')}</button></div>
        </>
      ) : queued ? (
        <div className="ep-rv quiet">{waitName ? L(`Na fila de ${waitName}`, `In ${waitName}'s queue`) : L('Na fila do revisor', 'In the reviewer’s queue')}</div>
      ) : (
        <div className="ep-rv">
          {reviewer ? <><Face agent={reviewer} size={18} /><span>{t.delivery?.unfinished ? L(`Parou sem entregar. ${reviewer.name} está conferindo.`, `Stopped without handing in. ${reviewer.name} is checking it.`) : <><b>{reviewer.name}</b> {L('está conferindo', 'is checking it')}</>}</span></> : <span>{L('A entrega está sendo conferida', 'The delivery is being checked')}</span>}
        </div>
      )}
    </div>
  )
}

// Started, but the agent's own card isn't on the board: it was only just handed over, the person just asked for the
// delivery (`ask.asking`: the card glows and the ask can't be sent twice), the agent answered that ask without handing
// in (`ask.answer`), or it came to rest without handing anything in. Every one of these is this same card: asking
// never opens another.
export function UnfinishedCard({ t, focus, onOpen, agents, tag, starting, now, ask, auto }: CardProps & { starting: boolean; now: number; ask: { asking: boolean; answer?: string }; auto?: { askedAt?: number; nudgeAt?: number } }): ReactNode {
  const [busy, setBusy] = useState(false)
  const openWork = useOpenWork(t)
  const a = t.agentId ? agents.get(t.agentId) : undefined
  const name = a?.name ?? L('O agente', 'The agent')
  // Started by one agent and passed to another: the ask goes to the one who holds it now.
  const first = t.startedBy && t.agentId && t.startedBy !== t.agentId ? agents.get(t.startedBy) : undefined
  const asking = !starting && ask.asking
  // On the clock: done for now, it only waits for its time. Small and quiet: the details are in the task's panel.
  const stuck = !starting && !asking && stuckWait(t)
  const clocked = !starting && !asking && !stuck && onClock(t, now)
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
      {auto?.askedAt ? L(`O app pediu a entrega ${ago(auto.askedAt, now)}. ${name} está respondendo.`, `The app asked for the delivery ${ago(auto.askedAt, now)}. ${name} is answering.`)
        : auto?.nudgeAt && auto.nudgeAt > now ? L(`Parou sem entregar. O app pede a entrega em ${minutes(auto.nudgeAt)}.`, `Stopped without handing in. The app asks for it in ${minutes(auto.nudgeAt)}.`)
        : L('Parou sem entregar. O app pede a entrega agora.', 'Stopped without handing in. The app asks for it now.')}
    </div>
  )
  const askBtn = (cls: string, label: string): ReactNode => <button className={`bd-btn ${cls} sm`} disabled={busy} onClick={() => void run(() => call('askDelivery', { taskId: t.id }), L(`Pedido enviado. ${name} vai entregar.`, `Asked. ${name} will hand it in.`), L('Não consegui pedir a entrega.', "I couldn't ask for the delivery."))}>{label}</button>
  const countBtn = (cls: string): ReactNode => <button className={`bd-btn ${cls} sm`} disabled={busy} onClick={() => void run(() => call('deliverTask', { taskId: t.id }), L('Entrega registrada.', 'Delivery recorded.'), L('Não consegui registrar a entrega.', "I couldn't record the delivery."))}>{L('Contar como entregue', 'Count as handed in')}</button>
  if (clocked)
    return (
      <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card clock ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L(`${t.title}, no relógio, ${clockLabel(t, now)}`, `${t.title}, on the clock, ${clockLabel(t, now)}`)}>
        <div className="bd-c-top"><Face agent={a} /><span className="nm">{name}</span></div>
        <div className="bd-c-title">{t.title}</div>
        {tag}
        <ClockLine t={t} now={now} />
        <WaitChip p={t.progress} after />
      </div>
    )
  const label = starting ? L(`${t.title}, começando`, `${t.title}, starting`) : asking ? L(`${t.title}, entrega pedida`, `${t.title}, delivery asked`) : stuck ? L(`${t.title}, parou de conferir`, `${t.title}, stopped checking`) : L(`${t.title}, terminou sem entregar`, `${t.title}, finished without handing in`)
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card ${starting || asking ? 'live' : ''} ${stuck ? 'stuck' : ''} ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={label}>
      <div className="bd-c-top"><Face agent={a} busy={starting || asking} /><span className="nm">{name}</span>{(starting || asking) && <span className="time"><span className="bd-typing" aria-hidden="true"><i /><i /><i /></span></span>}</div>
      <div className="bd-c-title">{t.title}</div>
      {tag}
      {first && !starting && <div className="ep-hand"><Face agent={first} size={16} /><span>{L(`${first.name} começou, agora está com ${name}`, `${first.name} started it, now ${name} has it`)}</span></div>}
      {!starting && !asking && !answer && (t.startedBy || stuck) && <WorkStatus t={t} agents={agents} now={now} withAgent={false} onCard showQuiet={false} />}
      {starting ? (
        <div className="ep-rv">{L('Começando…', 'Starting…')}</div>
      ) : asking ? (
        <>
          <div className="ep-rv" role="status">{L(`Você pediu a entrega ${ago(t.askedAt!, now)}. ${name} está entregando.`, `You asked for the delivery ${ago(t.askedAt!, now)}. ${name} is handing it in.`)}</div>
          <div className="bd-acts" onClick={stop}><button className="bd-btn soft sm" onClick={openWork}>{L('Ver a conversa', 'See the conversation')}</button></div>
        </>
      ) : stuck ? null : answer ? (
        <>
          {auto ? autoLine() : <div className="ep-rv warm">{L('Respondeu, mas não entregou', 'Answered, but did not hand it in')}</div>}
          <div className="ep-said" title={answer}>{answer}</div>
          {!auto && <div className="bd-acts" onClick={stop}>{countBtn('ink')}{askBtn('soft', L('Pedir de novo', 'Ask again'))}</div>}
        </>
      ) : (
        <>
          {!t.progress?.waitingOn && (auto ? autoLine() : <div className="ep-rv warm">{L('Terminou sem entregar', 'Finished without handing in')}</div>)}
          {!auto && (
            <div className="bd-acts" onClick={stop}>
              {t.startedBy ? <>{askBtn('ink', L('Pedir a entrega', 'Ask for the delivery'))}{countBtn('soft')}</> : <>{countBtn('ink')}{askBtn('soft', L('Pedir a entrega', 'Ask for the delivery'))}</>}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// Accepted: small, with who said yes.
export function AcceptedCard({ t, focus, onOpen, agents, you, tag }: CardProps & { you: string }): ReactNode {
  const by = !t.acceptedBy ? undefined : t.acceptedBy === you ? L('Aceito por você', 'Accepted by you') : agents.has(t.acceptedBy) ? L(`Aceito por ${agents.get(t.acceptedBy)!.name}`, `Accepted by ${agents.get(t.acceptedBy)!.name}`) : L('Aceito por outra pessoa', 'Accepted by someone else')
  const said = t.result || t.delivery?.text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean)
  const at = t.acceptedAt ?? t.doneAt
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card done acc ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L(`${t.title}, aceita`, `${t.title}, accepted`)}>
      <div className="bd-done-row"><Check /><div className="bd-c-title">{t.title}</div>{!!at && <span className="time">{new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>}</div>
      {said && <div className="bd-res"><span>{said}</span></div>}
      <div className="bd-made"><span className="ep-acc">{by ?? L('Aceito ao ser entregue', 'Accepted on delivery')}</span></div>
      {tag}
    </div>
  )
}
