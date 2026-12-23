// The five columns. A card's column comes from its work, so dragging it does what the column means.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { CardColumn } from '../../../../shared/cards'
import { TrainStrip } from '../BoardTrain'
import { onTrain } from '../../../../shared/board-work'
import { CardTile, type TileHandlers } from './CardTile'
import { archive, moveTo, place, setCardPriority } from './actions'
import { COLUMNS, matches, type Board, type CardView } from './model'
import { CqIcon, Menu, menuFrom, PRIORITY_NAMES, PriorityIcon, type MenuAt, type MenuItem } from './ui'
import { useDrag } from './useDrag'
import type { CardsData } from './useCards'

const PAGE = 8

export interface Filters {
  q: string
  project: string
  who: string
}

// Everything a drag does, for the menu and the keyboard too.
export function moveItems(b: Board, v: CardView, data: CardsData, onOpen: (v: CardView) => void): MenuItem[] {
  const column = b.views.filter((x) => x.column === v.column && !x.foreign)
  const at = column.findIndex((x) => x.key === v.key)
  const moves: MenuItem[] = (['todo', 'doing', 'done'] as CardColumn[])
    .filter((c) => c !== v.column)
    .map((c) => ({
      key: c,
      label: c === 'todo' ? L('ui.cards.moveToToDo') : c === 'doing' ? L('ui.cards.moveToDoing') : L('ui.cards.moveToDone'),
      run: () => void moveTo(b, v, c, data.team, data.first).then((r) => r === 'open' && onOpen(v))
    }))
  const order: MenuItem[] = [
    ...(at > 0 && !v.foreign ? [{ key: 'up', label: L('ui.cards.moveUp'), run: () => place(b, v, column[at - 2], column[at - 1]) }] : []),
    ...(at >= 0 && at < column.length - 1 ? [{ key: 'down', label: L('ui.cards.moveDown'), run: () => place(b, v, column[at + 1], column[at + 2]) }] : [])
  ]
  const priorities: MenuItem[] = v.foreign ? [] : PRIORITY_NAMES().map((name, i) => ({ key: `p${i}`, label: L('ui.cards.priorityName', { name }), checked: v.priority === i, icon: <span className={`cq-pri is-p${i}`}><PriorityIcon p={i as 0 | 1 | 2 | 3} /></span>, run: () => setCardPriority(v, i as 0 | 1 | 2 | 3) }))
  const put: MenuItem[] = v.card && v.column === 'done' ? [{ key: 'archive', label: L('ui.cards.archive'), run: () => archive(v) }] : []
  return [{ key: 'open', label: L('ui.cards.openCard'), run: () => onOpen(v) }, ...moves, ...order, ...priorities, ...put]
}

export function BoardView({ b, data, filters, onOpen, onNew, onClear }: { b: Board; data: CardsData; filters: Filters; onOpen: (v: CardView) => void; onNew: () => void; onClear: () => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const [limit, setLimit] = useState<Partial<Record<CardColumn, boolean>>>({})
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const filtered = !!(filters.q || filters.project || filters.who)
  const shown = filtered ? b.views.filter((v) => matches(b, v, filters.q, filters.project, filters.who, data.name)) : b.views
  const drag = useDrag(box, (d) => {
    const v = b.views.find((x) => x.key === d.key)
    if (!v) return
    const find = (key: string | undefined): CardView | undefined => b.views.find((x) => x.key === key)
    if (d.same) place(b, v, find(d.above), find(d.below))
    else void moveTo(b, v, d.column, data.team, data.first).then((r) => r === 'open' && onOpen(v))
  })
  const h: TileHandlers = {
    onOpen: (v) => !drag.justDropped() && onOpen(v),
    onPointerDown: (e, v) => drag.down(e, v.key, true),
    onMenu: (el, v) => setMenu(menuFrom(el, v.title, moveItems(b, v, data, onOpen)))
  }
  const none = filtered && !shown.length
  // The train strip lists every prepared task of the person's own cards, filters or not.
  const prepared = b.views.filter((v) => !v.foreign).flatMap((v) => v.tasks.filter((t) => onTrain(t))).map((t) => t.id)
  // The box stays in the tree with or without a filter, so its touch listener stays on it.
  return (
    <div className={`cq-cols ${none ? 'is-none' : ''}`} ref={box}>
      {none && (
        <div className="cq-none-found">
          <h2>{L('ui.cards.noCardWithFilter')}</h2>
          <button className="cq-btn" onClick={onClear}>{L('ui.cards.clearFilter')}</button>
        </div>
      )}
      {!none && COLUMNS.map((col) => {
        const list = shown.filter((v) => v.column === col.id)
        const max = limit[col.id] ? list.length : PAGE
        const name = col.name()
        return (
          <section key={col.id} className={`cq-col is-${col.id}`} data-cq-col={col.id} aria-label={name}>
            <header>
              <span className="cq-glyph" />
              <h2>{name}</h2>
              <b>{list.length}</b>
            </header>
            {col.id === 'todo' && (
              <button className="cq-add" onClick={onNew}>
                <CqIcon name="plus" />
                {L('ui.cards.newCard')}
              </button>
            )}
            {col.id === 'wait' && prepared.length > 0 && <div className="bd cq-bd"><TrainStrip taskIds={prepared} /></div>}
            {list.slice(0, max).map((v) => <CardTile key={v.key} b={b} v={v} data={data} h={h} />)}
            {list.length > max && <button className="cq-more" onClick={() => setLimit({ ...limit, [col.id]: true })}>{L('ui.cards.seeMore', { n: list.length - max })}</button>}
            {!list.length && <p className="cq-empty">{filtered ? L('ui.cards.nothingWithFilter') : col.empty()}</p>}
          </section>
        )
      })}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
