// Work an agent has on a board task (it stays in "Fazendo" while the agent works): where it stands in plain
// words (who, since when, the agent's last word, who it waits on, whether it went quiet) and the ways to push
// it along. Used on the Fazendo card, on the agent's live card and in the task's side panel.
import { useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { askPending, onClock, quietFor, stuckWait } from '../../../../shared/board-work'
import type { Task, WorkProgress } from '../../../../shared/types'
import { call } from '../../rpc'
import { navigate, openThread, toast, useStore, type Agent } from '../../store'
import { Face } from '../BoardTasks'
import { ago } from '../ui'
import { act } from './epics'

// The agent's last word, one line, without the markdown marks.
const oneLine = (text: string): string => text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean) ?? ''

// What the wait depends on, in one short line (the agent's kind/about/waitingOn). `ext`: it depends on someone outside.
// Old data without a kind keeps the plain "Esperando: …".
export function waitWords(p: WorkProgress | undefined): { text: string; ext: boolean; person?: boolean } | undefined {
  if (!p?.waitingOn) return p?.kind === 'decision' && p.about ? { text: L(`Data decidida por ${p.about}`, `Date decided by ${p.about}`), ext: false } : undefined
  const on = p.waitingOn
  switch (p.kind) {
    case 'event': return { text: L(`Espera ${on}`, `Waits for ${on}`), ext: false }
    case 'teammate': return { text: p.about ? L(`Espera ${p.about}: ${on}`, `Waits for ${p.about}: ${on}`) : L(`Espera ${on}`, `Waits for ${on}`), ext: false }
    case 'outside': return { text: p.about ? L(`Depende de fora: ${p.about} · ${on}`, `Depends on someone outside: ${p.about} · ${on}`) : L(`Depende de fora: ${on}`, `Depends on someone outside: ${on}`), ext: true }
    case 'decision': return { text: p.about ? L(`Data decidida por ${p.about}`, `Date decided by ${p.about}`) : L(`Esperando: ${on}`, `Waiting: ${on}`), ext: false }
    // A wait on a person ("Alan: responder X", written by the core): their name, in the person's violet.
    case 'task':
      if (p.about && on.startsWith(`${p.about}:`)) return { text: L(`Espera ${on}`, `Waits on ${on}`), ext: false, person: true }
      return { text: p.about ? L(`Espera “${p.about}” ser aceita`, `Waits for “${p.about}” to be accepted`) : L(`Esperando: ${on}`, `Waiting: ${on}`), ext: false }
    default: return { text: L(`Esperando: ${on}`, `Waiting: ${on}`), ext: false }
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
  if (day(at) === day(now)) return L(`às ${hm}`, `at ${hm}`)
  if (day(at) === day(now + 86_400_000)) return L(`amanhã às ${hm}`, `tomorrow at ${hm}`)
  return L(`${new Date(at).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })} às ${hm}`, `${new Date(at).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })} at ${hm}`)
}

// How long is left: "faltam 15 h 25 min", "faltam 3 dias", "falta 1 min".
function clockLeft(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000))
  if (min >= 48 * 60) return L(`faltam ${Math.round(min / 1440)} dias`, `${Math.round(min / 1440)} days left`)
  const h = Math.floor(min / 60)
  const m = min % 60
  const words = h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
  return min === 1 ? L('falta 1 min', '1 min left') : L(`faltam ${words}`, `${words} left`)
}

// When a task on the clock comes back, for a card's label: "volta às 16:35".
export const clockLabel = (t: Task, now: number): string => L(`volta ${clockWhen(t.progress?.until ?? now, now)}`, `comes back ${clockWhen(t.progress?.until ?? now, now)}`)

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
        <b>{todo ? L(`Pode começar ${clockWhen(until, now)}`, `Can start ${clockWhen(until, now)}`) : L(`Volta sozinha ${clockWhen(until, now)}`, `Comes back on its own ${clockWhen(until, now)}`)}</b>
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
          <b>{L('Parou de conferir', 'Stopped checking')}</b>
          {(rounds || on) && <small>{[rounds ? L(`${rounds}ª volta esperando`, `Round ${rounds} waiting`) : '', on ?? ''].filter(Boolean).join(': ')}</small>}
        </span>
      </div>
      <span className="wk-chip warn after">{L('Precisa de alguém destravar', 'Needs someone to unblock it')}</span>
      <div className="wk-acts tight" onClick={(e) => e.stopPropagation()}>
        <button className="bd-btn ink sm" disabled={busy} onClick={openWork}>{L('Ver o que falta', 'See what is missing')}</button>
        <button className="bd-btn soft sm" disabled={busy} onClick={() => void run('extend', () => call('extendWait', { taskId: t.id }), L('Combinado. Espera mais 1 dia.', 'Done. It waits 1 more day.'), L('Não consegui dar mais 1 dia. Tente de novo.', "I couldn't give it 1 more day. Try again."))}>{pending === 'extend' ? L('Um instante…', 'One moment…') : L('Esperar mais 1 dia', 'Wait 1 more day')}</button>
        {!t.epicId && (sure ? (
          <span className="wk-sure">
            <span>{L('Devolver para “A fazer”?', 'Send it back to “To do”?')}</span>
            <button className="bd-btn quiet sm" disabled={busy} onClick={() => setSure(false)}>{L('Cancelar', 'Cancel')}</button>
            <button className="bd-btn ink sm" disabled={busy} onClick={() => void run('return', () => call('returnTask', { taskId: t.id }), L('Voltou para “A fazer”.', 'Back in “To do”.'), L('Não consegui devolver a tarefa. Tente de novo.', "I couldn't send the task back. Try again."))}>{pending === 'return' ? L('Um instante…', 'One moment…') : L('Sim, devolver', 'Yes, send it back')}</button>
          </span>
        ) : <button className="bd-btn quiet sm" disabled={busy} onClick={() => setSure(true)}>{L('Devolver para A fazer', 'Send back to To do')}</button>)}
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
  const quietNote = showQuiet && quiet !== undefined ? <div className="wk-quiet">{days === 1 ? L('Sem notícia há 1 dia', 'No news for 1 day') : L(`Sem notícia há ${days} dias`, `No news for ${days} days`)}</div> : null
  const clocked = onClock(t, now)
  if (stuckWait(t)) return <StuckWait t={t} />
  if (onCard && clocked) return <div className="wk"><ClockLine t={t} now={now} /><WaitChip p={t.progress} after /></div>
  if (clocked)
    return (
      <div className="wk">
        {withAgent && <div className="wk-top"><Face agent={a} size={18} /><b>{a?.name ?? L('O agente', 'The agent')}</b><span className="wk-tag">{L('no relógio', 'on the clock')}</span></div>}
        <ClockLine t={t} now={now} />
        <WaitChip p={t.progress} after />
        {t.progress?.text && <div className="wk-check"><span>{L(`O que ${a?.name ?? 'o agente'} vai conferir`, `What ${a?.name ?? 'the agent'} will check`)}</span>{t.progress.text}</div>}
      </div>
    )
  if (onCard) {
    const when = t.startedAt !== undefined ? ago(t.startedAt, now) : undefined
    const started = t.startedBy ? L(`começou sozinho${when ? ` ${when}` : ''}`, `started on its own${when ? ` ${when}` : ''}`) : when ? L(`começou ${when}`, `started ${when}`) : undefined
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
        {withAgent && <><Face agent={a} size={18} /><b>{a?.name ?? L('O agente', 'The agent')}</b></>}
        {t.startedAt !== undefined && <span>{L(`começou ${ago(t.startedAt, now)}`, `started ${ago(t.startedAt, now)}`)}</span>}
        {t.startedBy && <span className="wk-tag">{L('começou sozinho', 'started on its own')}</span>}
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
  return () => {
    const m = t.workMessageId ? Object.values(messages).flat().find((x) => x.id === t.workMessageId) : undefined
    const conversationId = m?.conversationId ?? t.conversationId
    if (!conversationId) return void toast(L('Não achei a conversa dessa tarefa.', "I couldn't find this task's conversation."))
    navigate({ kind: 'conversation', id: conversationId, message: m?.threadId ?? t.workMessageId })
    if (m?.threadId) openThread(m.threadId)
  }
}

// The buttons of work in progress: "Pedir a entrega" is the main one; the rest are soft.
export function WorkActions({ t, agents, epic }: { t: Task; agents: Map<string, Agent>; epic: boolean }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const openWork = useOpenWork(t)
  const messages = useStore((s) => s.messages)
  const name = (t.agentId ? agents.get(t.agentId)?.name : undefined) ?? L('O agente', 'The agent')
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
          <button className="bd-btn ink" disabled={busy} title={L('Não espera o resto do tempo: o agente confere o que der agora e entrega', "Doesn't wait out the rest: the agent checks what it can now and hands it in")} onClick={() => void run(() => call('wakeTask', { taskId: t.id, close: true }), L(`Avisado. ${name} vai conferir e entregar.`, `Told. ${name} will check and hand it in.`), L('Não consegui avisar. Tente de novo.', "I couldn't tell them. Try again."))}>{L('Pode entregar já', 'Hand it in now')}</button>
          <button className="bd-btn soft" disabled={busy} title={L('O agente confere agora, antes da hora marcada', 'The agent checks now, before the set time')} onClick={() => void run(() => call('wakeTask', { taskId: t.id }), L(`${name} vai conferir agora.`, `${name} will check now.`), L('Não consegui acordar a tarefa. Tente de novo.', "I couldn't wake the task. Try again."))}>{L('Conferir agora', 'Check it now')}</button>
        </>
      ) : asking ? (
        <span className="wk-asked" role="status"><span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>{L(`Você pediu a entrega ${ago(t.askedAt!, now)}. ${name} está entregando.`, `You asked for the delivery ${ago(t.askedAt!, now)}. ${name} is handing it in.`)}</span>
      ) : (
        <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => call('askDelivery', { taskId: t.id }), L(`Pedido enviado. ${name} vai entregar.`, `Asked. ${name} will hand it in.`), L('Não consegui pedir a entrega. Tente de novo.', "I couldn't ask for the delivery. Try again."))}>{answeredAt !== undefined ? L('Pedir de novo', 'Ask again') : L('Pedir a entrega', 'Ask for the delivery')}</button>
      )}
      <button className="bd-btn soft" disabled={busy} onClick={openWork}>{L('Ver a conversa', 'See the conversation')}</button>
      {!clocked && <button className="bd-btn soft" disabled={busy} title={L('Usa a última resposta do agente como a entrega', "Uses the agent's last reply as the delivery")} onClick={() => void run(() => call('deliverTask', { taskId: t.id }), L('Entrega registrada. Agora é com você decidir.', 'Delivery recorded. It is up to you now.'), L('Não consegui registrar a entrega. Tente de novo.', "I couldn't record the delivery. Try again."))}>{L('Contar como entregue', 'Count as handed in')}</button>}
      {!epic && (sure ? (
        <span className="wk-sure">
          <span>{L('Devolver para “A fazer”?', 'Send it back to “To do”?')}</span>
          <button className="bd-btn quiet" disabled={busy} onClick={() => setSure(false)}>{L('Cancelar', 'Cancel')}</button>
          <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => call('returnTask', { taskId: t.id }), L('Voltou para “A fazer”.', 'Back in “To do”.'), L('Não consegui devolver a tarefa. Tente de novo.', "I couldn't send the task back. Try again."))}>{L('Sim, devolver', 'Yes, send it back')}</button>
        </span>
      ) : <button className="bd-btn quiet" disabled={busy} onClick={() => setSure(true)}>{L('Devolver para A fazer', 'Send back to To do')}</button>)}
    </div>
  )
}
