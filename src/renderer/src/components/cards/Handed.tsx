// Once what an agent asked is done and nothing else on the card waits on the person: who has it now and what they wrote,
// where the request was. Without it the card would be left open with nothing on it.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Task } from '../../../../shared/types'
import { handedTasks } from './guide'
import type { Board, CardView } from './model'
import { Clamp } from './SubtaskMore'
import { CqIcon, Face } from './ui'
import type { CardsData } from './useCards'

export const handedOn = (b: Board, v: CardView): Task | undefined =>
  v.tasks.filter((t) => t.state === 'done' && t.guide && t.personId === b.you).sort((x, y) => (y.doneAt ?? 0) - (x.doneAt ?? 0))[0]

export function Handed({ b, t, data, onOpen, onClose }: { b: Board; t: Task; data: CardsData; onOpen: (v: CardView) => void; onClose: () => void }): ReactNode {
  const just = handedTasks.get(t.id)
  const name = t.createdBy && data.agents.has(t.createdBy) ? data.first(t.createdBy) : ''
  const work = just?.workId ? b.views.find((x) => x.tasks.some((w) => w.id === just.workId)) : undefined
  return (
    <section className="cq-handed" role="status">
      <div className="cq-you-h">
        {name ? <Face id={t.createdBy} data={data} size={28} /> : <CqIcon name="check" size={20} />}
        <b>{name ? L('ui.personGuide.handedTo', { name }) : L('ui.personGuide.finished')}</b>
      </div>
      {name && just && just.told !== 'none' && <p>{just.told === 'now' ? L('ui.personGuide.goesOnFromHere', { name }) : L('ui.personGuide.toldLater', { name })}</p>}
      {t.result && (
        <div className="cq-handed-n">
          <small>{L('ui.personGuide.youWrote')}</small>
          <Clamp text={t.result} />
        </div>
      )}
      <div className="cq-acts">
        <button type="button" className="cq-btn is-ink" autoFocus={!!just} onClick={onClose}>{L('ui.cards.close')}</button>
        {work && <button type="button" className="cq-btn" onClick={() => onOpen(work)}>{L('ui.personGuide.seeTheWork', { name })}</button>}
      </div>
    </section>
  )
}
