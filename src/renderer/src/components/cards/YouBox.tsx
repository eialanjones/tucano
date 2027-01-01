// The one thing the card asks of the person now, answered right there.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { gaveUp, stuckWait } from '../../../../shared/board-work'
import { ownClick } from '../../repeat-click'
import type { Task } from '../../../../shared/types'
import { WorkActions, WorkStatus } from '../epics/WorkStatus'
import { PersonActions } from '../PersonTask'
import { isGuided } from './guide'
import { GuideBox } from './PersonGuide'
import { acceptSuggestion, approve, dismissSuggestion } from './actions'
import { AskBody } from './AskBody'
import { reviewWithPerson, standing, type Board, type CardView } from './model'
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

// `shown`: the task on screen, held by the card so it stays through the guide's stage.
export function YouBox({ b, v, data, onDecide, shown, onShow }: { b: Board; v: CardView; data: CardsData; onDecide: (t: Task) => void; shown: string | null; onShow: (taskId: string) => void }): ReactNode {
  const list = waitingOnYou(b, v)
  if (!list.length) return null
  const at = Math.max(0, list.findIndex((x) => x.id === shown))
  const t = list[at]!
  const asked = b.asked.get(t.id)
  const agent = data.agents.get(asked?.card.agentId ?? t.agentId ?? '')
  const q = asked?.question
  const last = asked?.card.last
  const review = reviewWithPerson(b, t)
  const mine = !!b.you && t.personId === b.you
  const heading = asked && !asked.stuck && agent ? L('ui.cards.nameWaitsForYou', { name: agent.name }) : L('ui.cards.thisIsWithYou')
  const stuckRun = asked?.stuck ? last?.run : undefined
  // On the last one the switch wraps to the first: the words say so.
  const toFirst = at + 1 === list.length
  const next = list.length > 1 && (
    <button className="cq-link" onClick={() => onShow(list[(at + 1) % list.length]!.id)}>
      {toFirst ? L('ui.personGuide.countLast', { at: at + 1, n: list.length }) : L('ui.cards.oneOfMany', { at: at + 1, n: list.length })}
    </button>
  )
  if (!asked && !review && isGuided(t, b.you)) return <GuideBox key={t.id} t={t}>{next}</GuideBox>
  return (
    <section className="cq-you" aria-label={heading}>
      <div className="cq-you-h">
        <Face id={agent?.id ?? b.you} data={data} size={28} />
        <b>{heading}</b>
        {next}
      </div>
      <p className="cq-you-t">{t.title}</p>
      {asked && (asked.approval || (q && last) || stuckRun || !asked.stuck) ? (
        <AskBody key={asked.card.id} card={asked.card} {...(asked.approval ? { approval: asked.approval } : {})} {...(q ? { question: q } : {})} stuck={!!asked.stuck} data={data} />
      ) : review ? (
        <>
          {(t.delivery?.text ?? t.result) && <Clamp text={t.delivery?.text ?? t.result ?? ''} />}
          <div className="cq-acts">
            <button className="cq-btn is-ink" onClick={ownClick(() => approve(t, b.now, L('ui.cards.approved')))}>{L('ui.cards.approve')}</button>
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
