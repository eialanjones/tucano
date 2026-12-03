// Work an agent has on a board task (it stays in "Fazendo" while the agent works): where it stands in plain
// words (who, since when, the agent's last word, who it waits on, whether it went quiet) and the ways to push
// it along. Used on the Fazendo card, on the agent's live card and in the task's side panel.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { askPending, quietFor } from '../../../../shared/board-work'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { navigate, openThread, toast, useStore, type Agent } from '../../store'
import { Face } from '../BoardTasks'
import { ago } from '../ui'
import { act } from './epics'

// The agent's last word, one line, without the markdown marks.
const oneLine = (text: string): string => text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean) ?? ''

// On a card (onCard) it is light: one muted line, the agent's last word and one state (waiting, else quiet).
// showQuiet=false hides the quiet note when another warning already shows.
export function WorkStatus({ t, agents, now, withAgent = true, onCard = false, showQuiet = true }: { t: Task; agents: Map<string, Agent>; now: number; withAgent?: boolean; onCard?: boolean; showQuiet?: boolean }): ReactNode {
  const a = t.agentId ? agents.get(t.agentId) : undefined
  const quiet = quietFor(t, now)
  const word = t.progress?.text ? oneLine(t.progress.text) : ''
  const days = quiet ? Math.max(1, Math.floor(quiet / 86_400_000)) : 0
  const quietNote = showQuiet && quiet !== undefined ? <div className="wk-quiet">{days === 1 ? L('Sem notícia há 1 dia', 'No news for 1 day') : L(`Sem notícia há ${days} dias`, `No news for ${days} days`)}</div> : null
  if (onCard) {
    const when = t.startedAt !== undefined ? ago(t.startedAt, now) : undefined
    const started = t.startedBy ? L(`começou sozinho${when ? ` ${when}` : ''}`, `started on its own${when ? ` ${when}` : ''}`) : when ? L(`começou ${when}`, `started ${when}`) : undefined
    return (
      <div className="wk">
        {started && <div className="wk-top wk-muted">{started}</div>}
        {word && <div className="wk-word" title={t.progress?.text}>{word}</div>}
        {t.progress?.waitingOn ? <span className="wk-chip">{L(`Esperando: ${t.progress.waitingOn}`, `Waiting: ${t.progress.waitingOn}`)}</span> : quietNote}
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
      {t.progress?.waitingOn && <span className="wk-chip">{L(`Esperando: ${t.progress.waitingOn}`, `Waiting: ${t.progress.waitingOn}`)}</span>}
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
  const run = async (job: () => Promise<unknown>, done: string, failed: string): Promise<void> => {
    setBusy(true)
    const r = await act(job, failed)
    setBusy(false)
    setSure(false)
    if (r) toast(done)
  }
  return (
    <div className="wk-acts">
      {asking ? (
        <span className="wk-asked" role="status"><span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>{L(`Você pediu a entrega ${ago(t.askedAt!, now)}. ${name} está entregando.`, `You asked for the delivery ${ago(t.askedAt!, now)}. ${name} is handing it in.`)}</span>
      ) : (
        <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => call('askDelivery', { taskId: t.id }), L(`Pedido enviado. ${name} vai entregar.`, `Asked. ${name} will hand it in.`), L('Não consegui pedir a entrega. Tente de novo.', "I couldn't ask for the delivery. Try again."))}>{answeredAt !== undefined ? L('Pedir de novo', 'Ask again') : L('Pedir a entrega', 'Ask for the delivery')}</button>
      )}
      <button className="bd-btn soft" disabled={busy} onClick={openWork}>{L('Ver a conversa', 'See the conversation')}</button>
      <button className="bd-btn soft" disabled={busy} title={L('Usa a última resposta do agente como a entrega', "Uses the agent's last reply as the delivery")} onClick={() => void run(() => call('deliverTask', { taskId: t.id }), L('Entrega registrada. Agora é com você decidir.', 'Delivery recorded. It is up to you now.'), L('Não consegui registrar a entrega. Tente de novo.', "I couldn't record the delivery. Try again."))}>{L('Contar como entregue', 'Count as handed in')}</button>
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
