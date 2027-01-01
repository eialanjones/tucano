// An agent's ask answered where it is shown: an approval, a question, or work that stopped. Shared by the card
// ("needs you") and by "Com os agentes".
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { canContinue } from '../../../../shared/run-progress'
import type { Approval, Inbox } from '../../../../shared/types'
import type { BoardCard } from '../../board'
import { ownClick } from '../../repeat-click'
import { continueRun, navigate, openThread, retryRun, sendMessage, stopRun, teamMode, toast, useStore } from '../../store'
import { ApprovalCard, QuestionCard } from '../Conversation'
import { Clamp } from './SubtaskMore'
import { CqIcon } from './ui'
import type { CardsData } from './useCards'

const RETRYABLE = new Set(['failed', 'stopped', 'interrupted', 'limit_reached'])

export function seeConversation(card: BoardCard): void {
  navigate({ kind: 'conversation', id: card.conversationId, message: card.threadId ?? card.requestId ?? card.last?.id })
  if (card.threadId) openThread(card.threadId)
}

export function AskBody({ card, approval, question: q, stuck, data }: { card?: BoardCard; approval?: Approval; question?: Inbox['questions'][number]; stuck?: boolean; data: CardsData }): ReactNode {
  const [answer, setAnswer] = useState('')
  const team = useStore(teamMode)
  const people = useStore((s) => s.people)
  const agent = data.agents.get(card?.agentId ?? approval?.agentId ?? '')
  const last = card?.last
  const id = last?.id ?? q?.id
  const conversationId = q?.conversationId ?? card?.conversationId
  const stuckRun = stuck ? last?.run : undefined
  // Alone here, a plain question is answered by the next message in its conversation (the card above only says so).
  const byMessage = !!q && !q.decisions?.length && !!conversationId && (!team || !people.some((p) => p.id === q.askedTo))
  const reply = (): void => {
    const words = answer.trim()
    if (!words || !conversationId) return
    sendMessage(conversationId, words, [], card?.threadId ?? q?.threadId)
    setAnswer('')
    toast(L('ui.cards.answerSent'))
  }
  if (approval) return <ApprovalCard approval={approval} />
  if (q && id)
    return (
      <>
        <QuestionCard key={id} id={id} agentName={agent?.name} {...(agent ? { agentId: agent.id } : {})} {...(q.conversationId ? { conversationId: q.conversationId } : {})} {...(q.context ? { context: q.context } : {})} askedTo={q.askedTo} question={q.text} {...(q.decisions ? { decisions: q.decisions, ...(q.answers ? { answers: q.answers } : {}) } : {})} answered={false} inbox />
        {byMessage && (
          <form className="cq-compose cq-answer" onSubmit={(e) => (e.preventDefault(), reply())}>
            <textarea rows={1} value={answer} placeholder={L('ui.cards.yourAnswer')} aria-label={L('ui.cards.yourAnswer')} onChange={(e) => setAnswer(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), reply())
            }} />
            <button className="cq-send" aria-label={L('ui.cards.send')} disabled={!answer.trim()}><CqIcon name="send" /></button>
          </form>
        )}
      </>
    )
  if (stuckRun && card && last)
    return (
      <>
        {stuckRun.error && <Clamp text={stuckRun.error} />}
        <div className="cq-acts">
          {card.state === 'paused' || canContinue(stuckRun) ? (
            <button className="cq-btn is-ink" onClick={ownClick(() => continueRun(last.id))}>{L('ui.cards.continue')}</button>
          ) : (
            RETRYABLE.has(stuckRun.status) && <button className="cq-btn is-ink" onClick={ownClick(() => retryRun(last.id))}>{L('ui.cards.tryAgain')}</button>
          )}
          {card.state === 'paused' && <button className="cq-btn is-ghost" onClick={() => stopRun(last.id)}>{L('ui.cards.stop')}</button>}
        </div>
      </>
    )
  if (!card) return null
  return (
    <div className="cq-acts">
      <button className="cq-btn is-ink" onClick={() => seeConversation(card)}>{L('ui.cards.seeConversation')}</button>
    </div>
  )
}
