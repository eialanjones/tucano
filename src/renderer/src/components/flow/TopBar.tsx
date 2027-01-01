// The bar over the board, its plan and its roadmap: which board, which of them, the search, and the one filled button.
// The plan has no search, filter or new card: its page has its own one action.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { canEdit } from '../../../../shared/flow/rules'
import type { FlowBoardView } from '../../../../shared/flow/view'
import { Icon } from '../ui'
import { BoardSwitch } from './BoardSwitch'
import { PaceButton } from './pace/PaceButton'
import { BoardMark, FlIcon } from './symbols'
import { Btn, Menu, menuFrom, type MenuAt } from './ui'

export type Tab = 'board' | 'road' | 'plan'
export type Size = 'wide' | 'tight' | 'small' | 'phone' // of the page, not of the window
export const sizeOf = (width: number): Size => (width < 760 ? 'phone' : width < 900 ? 'small' : width < 1100 ? 'tight' : 'wide')

export function TopBar({ view, none, name, tab, inProject, size, q, finding, filters, filtersOpen, editing, onTab, onQ, onFinding, onFilters, onEditing, onNew, onPick, onNewBoard, onEditBoard, onArchive, onPace }: {
  view: FlowBoardView | null
  none: boolean // no board for this person: nothing to search, filter or make
  name: string // of the board being opened, while it isn't here yet
  tab: Tab
  inProject: boolean // a project's page is open: what is made there is a card of it
  size: Size
  q: string
  finding: number // the search was asked for: goes up each time, 0 when it is put away
  filters: number // how many are on
  filtersOpen: boolean
  editing: boolean
  onTab: (t: Tab) => void
  onQ: (q: string) => void
  onFinding: (on: boolean) => void
  onFilters: () => void
  onEditing: () => void
  onNew: () => void
  onPick: (boardId: string) => void
  onNewBoard: () => void
  onEditBoard: () => void
  onArchive: () => void
  onPace: () => void
}): ReactNode {
  const search = useRef<HTMLInputElement>(null)
  const [boards, setBoards] = useState<Element | null>(null)
  const [more, setMore] = useState<MenuAt | null>(null)
  const phone = size === 'phone'
  const admin = view?.role === 'admin'
  const edits = !!view && canEdit(view.role)
  const road = tab === 'road'
  const planning = tab === 'plan'
  const finds = !planning && (finding > 0 || !!q) // where there is no room for the field, it opens from its icon
  // Seen once the board has a plan switched on, or by who can switch it.
  const planned = admin || (!!view?.board.focus && view.board.focus.mode !== 'off')
  useEffect(() => {
    if (finding) search.current?.focus()
  }, [finding])
  const filterWords = filters ? L('ui.flow.board.filtersOn', { n: filters }) : L('ui.flow.board.filter')

  const newWords = road && !inProject ? L('ui.flow.board.newProject') : L('ui.flow.board.newCard')

  const field = (
    <label className="fl-find fl-top-find">
      <Icon name="search" size={16} />
      <input ref={search} type="search" enterKeyHint="search" value={q} placeholder={L('ui.flow.common.search')} aria-label={road ? L('ui.flow.board.searchProjects') : L('ui.flow.board.searchCards')} onChange={(e) => onQ(e.target.value)} onBlur={() => !q && !phone && onFinding(false)} onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        if (q) onQ('')
        else (e.currentTarget.blur(), onFinding(false))
      }} />
    </label>
  )
  const tabs = (
    <nav className="fl-tabs" aria-label={L('ui.flow.board.views')}>
      {([...(planned ? [['plan', L('ui.flow.plan.tab')]] : []), ['board', L('ui.flow.board.board')], ['road', L('ui.flow.board.roadmap')]] as [Tab, string][]).map(([id, label]) => (
        <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => tab !== id && onTab(id)}>{label}</button>
      ))}
    </nav>
  )
  const switcher = (
    <button type="button" className="fl-top-name" aria-haspopup="dialog" aria-expanded={!!boards} title={L('ui.flow.board.changeBoard')} onClick={(e) => setBoards(e.currentTarget)}>
      <BoardMark icon={view?.board.icon} stages={view?.board.stages} size={30} />
      <h1>{view?.board.name ?? name}</h1>
      <FlIcon name="down" size={16} />
    </button>
  )
  return (
    <header className={`fl-top is-${size}`}>
      {phone && finds ? (
        <div className="fl-top-l is-finding">
          {field}
          <Btn kind="quiet" icon={<FlIcon name="x" />} label={L('ui.flow.board.closeSearch')} run={() => (onQ(''), onFinding(false))} />
        </div>
      ) : (
        <div className="fl-top-l">
          {switcher}
          {phone && !none && (
            <>
              <span className="fl-gap" />
              {!planning && <Btn kind="quiet" icon={<Icon name="search" size={19} />} label={L('ui.flow.common.search')} disabled={!view} run={() => onFinding(true)} />}
              <Btn kind="quiet" menu open={!!more} icon={<FlIcon name="dots" size={20} />} label={L('ui.flow.board.more')} disabled={!view} run={(el) => setMore(menuFrom(el, view?.board.name ?? '', [
                ...(road || planning ? [] : [{ key: 'filters', label: filterWords, icon: <FlIcon name="filter" />, run: onFilters }]),
                { key: 'pace', label: L('ui.flow.board.pace'), icon: <Icon name="clock" size={18} />, run: onPace },
                ...(admin ? [{ key: 'edit', label: L('ui.flow.board.customize'), icon: <FlIcon name="brush" />, run: onEditing }] : [])
              ]))} />
            </>
          )}
        </div>
      )}
      {!none && !(size === 'small' && finds) && tabs}
      {!phone && !none && (
        <div className="fl-top-r">
          {!planning && (size === 'wide' || finds ? field : <Btn kind="quiet" icon={<Icon name="search" size={19} />} label={L('ui.flow.common.search')} disabled={!view} run={() => onFinding(true)} />)}
          {view && <PaceButton key={view.board.id} view={view} />}
          {!road && !planning && <span className="fl-top-f"><Btn kind={filtersOpen ? 'plain' : 'quiet'} icon={<FlIcon name="filter" />} label={filterWords} disabled={!view} run={onFilters}>{size === 'wide' && L('ui.flow.board.filter')}</Btn>{filters > 0 && <b aria-hidden="true">{filters}</b>}</span>}
          {admin && <Btn kind={editing ? 'plain' : 'quiet'} icon={<FlIcon name={editing ? 'check' : 'brush'} />} label={editing ? L('ui.flow.common.done') : L('ui.flow.board.customize')} run={onEditing}>{size === 'wide' && (editing ? L('ui.flow.common.done') : L('ui.flow.board.customize'))}</Btn>}
          {edits && !planning && <Btn kind="main" icon={<FlIcon name="plus" />} label={newWords} run={onNew}>{size !== 'small' && newWords}</Btn>}
        </div>
      )}
      {boards && <BoardSwitch from={boards} view={view} onPick={onPick} onNew={onNewBoard} onEdit={onEditBoard} onArchive={onArchive} onClose={() => setBoards(null)} />}
      {more && <Menu at={more} onClose={() => setMore(null)} />}
    </header>
  )
}
