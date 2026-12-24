// The card side of a new card: everything on it, to be checked and changed by hand before it exists.
import { useEffect, useRef, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../../../shared/cards'
import { dueWords, projectColor } from './model'
import type { FormCard } from './newCardModel'
import { Steps } from './NewCardSteps'
import { dayOf } from './useNewCard'
import { CqIcon, fit, PriorityMenu } from './ui'
import type { CardsData } from './useCards'

export function Check({ data, now, card, flashed, onChange }: { data: CardsData; now: number; card: FormCard; flashed: number[]; onChange: (c: Partial<FormCard>) => void }): ReactNode {
  const title = useRef<HTMLTextAreaElement>(null)
  const why = useRef<HTMLTextAreaElement>(null)
  useEffect(() => (fit(title.current), fit(why.current)))
  const project = data.epics.find((e) => e.id === card.epicId)
  return (
    <div className="cq-nc-check">
      <textarea ref={title} className="cq-title" rows={1} autoFocus={!card.title} value={card.title} maxLength={MAX_CARD_TITLE} data-field="title" placeholder={L('ui.newCard.titleHint')} aria-label={L('ui.newCard.title')} onChange={(e) => onChange({ title: e.target.value.replace(/\n/g, ' ') })} />
      <textarea ref={why} className="cq-nc-why" rows={1} value={card.description} maxLength={MAX_CARD_TEXT} data-field="description" placeholder={L('ui.cards.descriptionHint')} aria-label={L('ui.cards.descriptionOptional')} onChange={(e) => onChange({ description: e.target.value })} />
      <div className="cq-nc-props">
        <label className="cq-prop">
          <span className="cq-label" style={{ ['--l' as string]: projectColor(project?.id) }}>{project?.title ?? L('ui.cards.noProject')}</span>
          <CqIcon name="chev" size={13} />
          <select value={card.epicId} aria-label={L('ui.cards.project')} onChange={(e) => onChange({ epicId: e.target.value })}>
            <option value="">{L('ui.cards.noProject')}</option>
            {data.epics.filter((e) => e.state !== 'done' || e.id === card.epicId).map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </label>
        <PriorityMenu className="is-full" value={card.priority} title={L('ui.cards.cardPriority')} onPick={(priority) => onChange({ priority })} />
        <label className="cq-prop">
          <CqIcon name="clock" size={14} />
          <span>{card.due ? dueWords(new Date(`${card.due}T18:00:00`).getTime(), now) : L('ui.newCard.noDue')}</span>
          <input type="date" value={card.due} min={dayOf(new Date())} aria-label={L('ui.newCard.due')} onClick={(e) => e.currentTarget.showPicker?.()} onChange={(e) => onChange({ due: e.target.value })} />
        </label>
      </div>
      <Steps data={data} rows={card.rows} flashed={flashed} onRows={(rows) => onChange({ rows })} />
    </div>
  )
}
