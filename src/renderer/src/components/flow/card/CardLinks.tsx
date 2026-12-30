// The cards that come before this one, and the ones it frees when it is done.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowCardRef } from '../../../../../shared/flow/view'
import { card as act } from '../cardActions'
import { CardPicker } from '../pickers'
import { menuFrom, openMenu } from '../Pop'
import { FlIcon, StageMark } from '../symbols'
import { Btn } from '../ui'
import { Part } from './bits'
import type { Loaded } from './cx'
import { frees } from './stepActions'

type Way = 'before' | 'next'

export function CardLinks({ x }: { x: Loaded }): ReactNode {
  const { view, card, t } = x
  const [pick, setPick] = useState<{ way: Way; from: Element } | null>(null)
  const { before, next } = card
  const empty = !before.length && !next.length
  if (empty && !x.edits) return null
  const find = (id: string): FlowCardRef | undefined => {
    const y = view.tiles.find((z) => z.id === id)
    return y && { id: y.id, title: y.title, stageId: y.stageId }
  }
  const take = (way: Way, id: string): void => {
    const other = find(id)
    if (way === 'before') void act.link(view, t, id)
    else if (other) void frees(t, other, true)
  }
  const off = (way: Way, r: FlowCardRef): unknown => (way === 'before' ? act.unlink(view, t, r.id) : frees(t, r, false))
  // One button asks for both: which way comes first, then which card.
  const add = (from: Element): void => openMenu(menuFrom(from, L('ui.flow.card.linkCard'), [
    { key: 'before', label: L('ui.flow.card.comesAfter'), note: L('ui.flow.card.comesAfterNote'), run: () => setPick({ way: 'before', from }) },
    { key: 'next', label: L('ui.flow.card.frees'), note: L('ui.flow.card.freesNote'), run: () => setPick({ way: 'next', from }) }
  ]))
  const button = <button type="button" className="fl-cx-add" aria-haspopup="menu" onClick={(e) => add(e.currentTarget)}><FlIcon name="plus" size={16} />{L('ui.flow.card.linkCard')}</button>
  const rows = (way: Way, all: FlowCardRef[]): ReactNode => all.length > 0 && (
    <div className="fl-cx-links">
      <h4>{way === 'before' ? L('ui.flow.card.comesAfter') : L('ui.flow.card.frees')}</h4>
      <ul>{all.map((r) => <Row key={r.id} r={r} x={x} onOff={x.edits ? () => off(way, r) : undefined} />)}</ul>
      {way === 'before' && !x.settled && all.some((r) => !r.settled) && <p className="fl-hint">{L('ui.flow.card.noneBefore')}</p>}
    </div>
  )
  return (
    <Part title={L('ui.flow.card.links')} empty={empty}>
      {rows('before', before)}
      {rows('next', next)}
      {x.edits && button}
      {pick && <CardPicker from={pick.from} title={pick.way === 'before' ? L('ui.flow.card.comesAfter') : L('ui.flow.card.frees')} view={view} hide={[t.id, ...before.map((r) => r.id), ...next.map((r) => r.id)]} onPick={(id) => take(pick.way, id)} onClose={() => setPick(null)} />}
    </Part>
  )
}

function Row({ r, x, onOff }: { r: FlowCardRef; x: Loaded; onOff?: () => unknown }): ReactNode {
  const all = x.view.board.stages
  const i = all.findIndex((s) => s.id === r.stageId)
  return (
    <li className={r.settled ? 'is-done' : undefined}>
      <button type="button" onClick={() => x.onOpen(r.id)}>
        {all[i] && <StageMark index={i} of={all.length} done={all[i].done} color={all[i].color} />}
        <span>{r.title}</span>
        <small>{r.archived ? L('ui.flow.card.isArchived') : all[i]?.name}</small>
      </button>
      {onOff && <Btn kind="quiet" small icon={<FlIcon name="x" size={14} />} label={L('ui.flow.card.unlink', { title: r.title })} run={onOff} />}
    </li>
  )
}
