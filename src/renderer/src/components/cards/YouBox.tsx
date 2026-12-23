// The one thing the card asks of the person now, answered right there.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { gaveUp, stuckWait } from '../../../../shared/board-work'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { WorkActions, WorkStatus } from '../epics/WorkStatus'
import { PersonActions } from '../PersonTask'
import { acceptSuggestion, dismissSuggestion, run } from './actions'
import { AskBody } from './AskBody'
import { standing, type Board, type CardView } from './model'
import { Clamp } from './SubtaskMore'
import { Face } from './ui'
import type { CardsData } from './useCards'

// Everything waiting on the person in this card; a batch one agent took shows its question once.
export function waitingOnYou(b: Board, v: CardView): Task[] {
  const seen = new Set<string>()
  return v.tasks.filter((t) => {
    if (standing(b, t) !== 'you') return false
    const asked = b.asked.get(t.id)
    const key = asked ? (asked.approval?.id ?? asked.question?.id ?? asked.card.id) : t.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function YouBox({ b, v, data, onDecide }: { b: Board; v: CardView; data: CardsData; onDecide: (t: Task) => void }): ReactNode {
  const [at, setAt] = useState(0)
  const list = waitingOnYou(b, v)
  if (!list.length) return null
  const t = list[at % list.length]!
  const asked = b.asked.get(t.id)
  const agent = data.agents.get(asked?.card.agentId ?? t.agentId ?? '')
  const q = asked?.question
  const last = asked?.card.last
  const review = t.state === 'review' && t.reviewStage !== 'agent'
  const mine = !!b.you && t.personId === b.you
  const heading = asked && !asked.stuck && agent ? L('ui.cards.nameWaitsForYou', { name: agent.name }) : L('ui.cards.thisIsWithYou')
  const stuckRun = asked?.stuck ? last?.run : undefined
  return (
    <section className="cq-you" aria-label={heading}>
      <div className="cq-you-h">
        <Face id={agent?.id ?? b.you} data={data} size={28} />
        <b>{heading}</b>
        {list.length > 1 && (
          <button className="cq-link" onClick={() => setAt(at + 1)}>{L('ui.cards.oneOfMany', { at: (at % list.length) + 1, n: list.length })}</button>
        )}
      </div>
      <p className="cq-you-t">{t.title}</p>
      {asked && (asked.approval || (q && last) || stuckRun || !asked.stuck) ? (
        <AskBody key={asked.card.id} card={asked.card} {...(asked.approval ? { approval: asked.approval } : {})} {...(q ? { question: q } : {})} stuck={!!asked.stuck} data={data} />
      ) : review ? (
        <>
          {(t.delivery?.text ?? t.result) && <Clamp text={t.delivery?.text ?? t.result ?? ''} />}
          <div className="cq-acts">
            <button className="cq-btn is-ink" onClick={() => void run(() => call('decideDelivery', { taskId: t.id, decision: 'accepted' }), { say: L('ui.cards.approved') })}>{L('ui.cards.approve')}</button>
            <button className="cq-btn" onClick={() => onDecide(t)}>{L('ui.cards.seeAndAskForChange')}</button>
          </div>
        </>
      ) : t.suggestedBy ? (
        <>
          {t.notes && <Clamp text={t.notes} />}
          <div className="cq-acts">
            <button className="cq-btn is-ink" onClick={() => acceptSuggestion(t)}>{L('ui.cards.accept')}</button>
            <button className="cq-btn" onClick={() => dismissSuggestion(t)}>{L('ui.cards.dismiss')}</button>
          </div>
        </>
      ) : mine ? (
        <>
          {t.notes && <Clamp text={t.notes} />}
          <div className="bd cq-bd"><PersonActions key={t.id} t={t} /></div>
        </>
      ) : gaveUp(t) || stuckWait(t) ? (
        <div className="bd cq-bd">
          <WorkStatus t={t} agents={data.agents} now={b.now} />
          {!stuckWait(t) && <WorkActions t={t} agents={data.agents} epic={!!t.epicId} />}
        </div>
      ) : null}
    </section>
  )
}
