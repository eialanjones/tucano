// The projects as a list: how far each is, who has it, when, and how it stands. On a phone each one is a small card.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { Icon } from '../../ui'
import { Face, type Who } from '../Face'
import { lengthOf } from './scale'
import { byNeed, colorOf, spanText, standing, StatePill, type Standing } from './state'
import type { Group } from './Timeline'

type Sort = 'name' | 'done' | 'lead' | 'end' | 'state'
interface One { p: FlowProjectRow; s: Standing }

export function ProjectList({ view, groups, named, now, who, onOpen }: { view: FlowBoardView; groups: Group[]; named: boolean; now: number; who: (id: string) => Who; onOpen: (id: string) => void }): ReactNode {
  const [sort, setSort] = useState<[Sort, 1 | -1]>(['state', 1])
  const [by, way] = sort
  const compare: Record<Sort, (a: One, b: One) => number> = {
    name: (a, b) => a.p.name.localeCompare(b.p.name),
    done: (a, b) => a.s.done - b.s.done,
    lead: (a, b) => (a.p.lead ? who(a.p.lead).name : '\uffff').localeCompare(b.p.lead ? who(b.p.lead).name : '\uffff'),
    end: (a, b) => (a.p.end ?? '9').localeCompare(b.p.end ?? '9'),
    state: byNeed
  }
  const heads: [Sort, string][] = [['name', L('ui.flow.filter.project')], ['done', L('ui.flow.road.progress')], ['lead', L('ui.flow.new.owner')], ['end', L('ui.flow.road.dates')], ['state', L('ui.flow.road.state')]]
  return (
    <div className="fl-rm-list" role="table" aria-label={L('ui.flow.road.projects')}>
      <div className="fl-rm-tr is-head" role="row">
        {heads.map(([key, name]) => (
          <div key={key} role="columnheader" aria-sort={by === key ? (way > 0 ? 'ascending' : 'descending') : 'none'}>
            <button type="button" onClick={() => setSort([key, by === key ? (way > 0 ? -1 : 1) : 1])}>{name}{by === key && <span className={way > 0 ? 'is-up' : undefined}><Icon name="caret" size={13} /></span>}</button>
          </div>
        ))}
      </div>
      {groups.map((g) => (
        <div key={g.key} role="rowgroup">
          {named && <div className="fl-rm-gh" role="row"><h2 role="cell">{g.color && <i className="fl-dot" style={{ ['--c' as string]: g.color }} />}{g.name}<small>{g.items.length}</small></h2></div>}
          {g.items.map((p) => ({ p, s: standing(p, view.projects, now) })).sort((a, b) => compare[by](a, b) * way || a.p.name.localeCompare(b.p.name)).map(({ p, s }) => {
            const lead = p.lead ? who(p.lead) : undefined
            return (
              <div key={p.id} className="fl-rm-tr" role="row" style={{ ['--c' as string]: colorOf(view, p) }}>
                <div role="cell" className="fl-rm-n"><i className="fl-dot" /><button type="button" onClick={() => onOpen(p.id)}>{p.name}</button></div>
                <div role="cell" className="fl-rm-p"><span><i style={{ width: `${s.done}%` }} /></span><small>{p.sum.cards ? L('ui.flow.board.percent', { n: s.done }) : L('ui.flow.board.state.empty')}</small></div>
                <div role="cell" className="fl-rm-w">{lead ? <><Face who={lead} size={24} /><span>{lead.name}</span></> : <span className="fl-none">{L('ui.flow.common.nobody')}</span>}</div>
                <div role="cell" className="fl-rm-d">{p.start || p.end ? spanText(p, now) : <span className="fl-none">{L('ui.flow.board.state.noDates')}</span>}{p.start && p.end && <small>{L('ui.flow.when.days', { n: lengthOf({ start: p.start, end: p.end }) })}</small>}</div>
                <div role="cell" className="fl-rm-s"><StatePill s={s} />{s.key === 'attention' && <small>{s.short}</small>}</div>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}
