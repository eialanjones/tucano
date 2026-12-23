// One card in a column: project, priority, title, the one line that matters now, progress, who is on it.
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { CqIcon, Bar, Face, PriorityMenu, ProjectLabel } from './ui'
import { setCardPriority } from './actions'
import { crewOf, doneCount, dueOf, dueSoon, dueWords, lineOf, type Board, type CardView } from './model'
import type { CardsData } from './useCards'

export interface TileHandlers {
  onOpen: (v: CardView) => void
  onPointerDown: (e: PointerEvent, v: CardView) => void
  onMenu: (el: Element, v: CardView) => void
}

export function CardTile({ b, v, data, h }: { b: Board; v: CardView; data: CardsData; h: TileHandlers }): ReactNode {
  const line = lineOf(b, v, data.first)
  const crew = crewOf(b, v)
  const due = dueOf(v)
  const routine = v.tasks.some((t) => t.routineId && t.state !== 'done')
  const given = v.foreign ? v.tasks[0]?.cardTitle : undefined
  const key = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), h.onOpen(v))
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) (e.preventDefault(), h.onMenu(e.currentTarget, v))
  }
  const context = (e: MouseEvent<HTMLElement>): void => {
    e.preventDefault()
    // A long press on a touch screen is a drag, not a menu.
    if (!matchMedia('(pointer: coarse)').matches) h.onMenu(e.currentTarget, v)
  }
  return (
    <article className={`cq-card is-${v.column}`} data-cq-card={v.key} tabIndex={0} role="button" aria-label={v.title} onClick={() => h.onOpen(v)} onKeyDown={key} onContextMenu={context} onPointerDown={(e) => h.onPointerDown(e, v)}>
      <div className="cq-c-top">
        <ProjectLabel epicId={v.epicId} data={data} />
        {given && <span className="cq-given">{L('ui.cards.onCard', { title: given })}</span>}
        {!v.foreign && <PriorityMenu value={v.priority} title={L('ui.cards.cardPriority')} onPick={(p) => setCardPriority(v, p)} />}
      </div>
      <h3>{v.title}</h3>
      <div className={`cq-line is-${line.kind}`}>
        {line.kind === 'live' && <span className="cq-dots" aria-hidden="true"><i /><i /><i /></span>}
        <span>{line.text}</span>
      </div>
      {v.tasks.length > 0 && (
        <div className="cq-prog">
          <Bar b={b} v={v} />
          <b>{doneCount(v)}/{v.tasks.length}</b>
        </div>
      )}
      <div className="cq-foot">
        <span className="cq-faces">
          {crew.slice(0, 4).map((x) => <Face key={x.id} id={x.id} data={data} busy={x.busy} />)}
          {crew.length > 4 && <small>+{crew.length - 4}</small>}
        </span>
        {routine && <span className="cq-badge"><CqIcon name="repeat" size={13} />{L('ui.cards.routine')}</span>}
        <span className="cq-foot-r">
          {v.docs.length > 0 && <span className="cq-cdoc" title={L('ui.cards.documentCount', { n: v.docs.length })}><CqIcon name="doc" size={14} />{v.docs.length}</span>}
          {due !== undefined && <span className={`cq-due ${dueSoon(due, b.now) ? 'is-soon' : ''}`}><CqIcon name="clock" size={14} />{dueWords(due, b.now)}</span>}
        </span>
      </div>
    </article>
  )
}
