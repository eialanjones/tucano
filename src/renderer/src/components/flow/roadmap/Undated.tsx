// Projects with no place in time yet, over the timeline: dragged onto a day, or pressed for the dates.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { StateMark, colorOf } from './state'
import { DatesPop } from './DatesPop'
import { setDates } from './projectActions'

export function Undated({ view, all, edits, drags, held, onOpen }: { view: FlowBoardView; all: FlowProjectRow[]; edits: boolean; drags: boolean; held?: string; onOpen: (id: string) => void }): ReactNode {
  const [menu, setMenu] = useState<{ p: FlowProjectRow; from: Element } | null>(null)
  return (
    <div className="fl-tl-undated" role="group" aria-label={L('ui.flow.board.state.noDates')}>
      <p><StateMark s={{ key: 'no_dates', tone: 'none' }} /><b>{L('ui.flow.board.state.noDates')}</b></p>
      <ul>
        {all.map((p) => (
          <li key={p.id}>
            <button type="button" className={`fl-tl-chip ${held === p.id ? 'is-held' : ''}`} style={{ ['--c' as string]: colorOf(view, p) }} {...(drags ? { 'data-grip': 'chip', 'data-of': p.id } : {})} aria-haspopup={edits ? 'dialog' : undefined} onClick={(e) => (edits ? setMenu({ p, from: e.currentTarget }) : onOpen(p.id))}>
              <i className="fl-dot" /><span>{p.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {drags && <small>{L('ui.flow.road.dragToDate')}</small>}
      {menu && <DatesPop from={menu.from} title={L('ui.flow.road.datesOf', { name: menu.p.name })} start={menu.p.start} end={menu.p.end} onPick={(s) => void setDates(view, menu.p, s)} onClose={() => setMenu(null)} />}
    </div>
  )
}
