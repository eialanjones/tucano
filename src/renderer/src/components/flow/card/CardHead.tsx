// The top of the card: where it is, what it is called, and who asked for it.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../../shared/cards'
import { isPaused } from '../../../../../shared/flow/rules'
import { viewToHash } from '../../../address'
import { windowless } from '../../../store'
import { card as act, cardMenu, copyLink, openMove } from '../cardActions'
import { menuFrom, openMenu, type MenuAt } from '../Pop'
import { FlIcon, Glyph, StageMark } from '../symbols'
import { Btn } from '../ui'
import { agoWords } from '../when'
import { LineText } from './bits'
import { lastBy, type Cx } from './cx'

const TRAIL = 9 // more stages than this don't fit as dashes

// In the window's own bar, beside its close button.
export function HeadBar({ x }: { x: Cx }): ReactNode {
  const { view, t, card } = x
  const stages = view.board.stages
  const at = stages.findIndex((s) => s.id === t.stageId)
  const stage = stages[at]
  const mark = stage && <StageMark index={at} of={stages.length} done={stage.done} paused={isPaused(stage, x.now)} color={stage.color} />
  // Put away, it can only be brought back or deleted; and deleting is offered only to who may.
  const items = (): MenuAt['items'] => {
    const may = !!card?.can.delete
    const gone = { key: 'delete', label: L('ui.flow.common.delete'), danger: true, run: () => void act.remove(view, t) }
    if (!card?.away) {
      // The menu goes by the role in the board; who may delete this very card is the core's to say.
      const all = cardMenu(t, view, { open: x.onOpen, place: 'window' })
      const has = all.some((i) => i !== 'line' && i.key === 'delete')
      return may ? (has ? all : [...all, gone]) : all.filter((i) => i === 'line' || i.key !== 'delete')
    }
    return [
      ...(windowless() ? [{ key: 'link', label: L('ui.flow.common.copyLink'), run: () => copyLink(viewToHash({ kind: 'board', card: t.id }, true)) }] : []),
      ...(may ? [gone] : [])
    ]
  }
  return (
    <>
      <span className="fl-cx-where" style={{ ['--c' as string]: stage?.color ?? 'var(--text-3)' }}>
        {stage && (x.edits ? (
          <button type="button" className="fl-cx-stage" aria-haspopup="menu" aria-label={L('ui.flow.card.stageChange', { stage: stage.name, i: at + 1, n: stages.length })} onClick={(e) => openMove(view, t, menuFrom(e.currentTarget, L('ui.flow.card.moveTo'), []))}>
            {mark}<b>{stage.name}</b><FlIcon name="down" size={14} />
          </button>
        ) : (
          <span className="fl-cx-stage">{mark}<b>{stage.name}</b></span>
        ))}
        {stages.length > 1 && stages.length <= TRAIL && <span className="fl-cx-trail" aria-hidden="true">{stages.map((s, i) => <i key={s.id} className={i <= at ? 'is-on' : undefined} />)}</span>}
      </span>
      {items().length > 0 && <Btn kind="quiet" menu icon={<FlIcon name="dots" />} label={L('ui.flow.card.more', { title: t.title })} run={(el) => openMenu(menuFrom(el, L('ui.flow.card.thisCard'), items()))} />}
    </>
  )
}

// The same mark as on the card's front.
const Bang = (): ReactNode => <svg width={11} height={12} viewBox="0 0 11 12" aria-hidden="true"><path d="M1.5 6 5.5 2l4 4M1.5 10.5l4-4 4 4" /></svg>

export function Heading({ x }: { x: Cx }): ReactNode {
  const { view, t, card, who, now } = x
  const type = view.board.types.find((y) => y.id === t.typeId)
  return (
    <header className="fl-cx-head">
      {x.edits ? (
        <LineText className="fl-cx-title" value={t.title} label={L('ui.flow.card.title')} max={MAX_CARD_TITLE} keep={`card:${t.id}:title`} by={lastBy(x)} onSave={(title) => act.edit(view, t, { title })} />
      ) : (
        <h2 className="fl-cx-title">{t.title}</h2>
      )}
      <p className="fl-cx-meta">
        {type && <Glyph icon={type.icon} size={22} label={type.name} />}
        {t.urgent && (x.edits && !x.settled ? <button type="button" className="fl-cx-urgent" aria-haspopup="menu" onClick={(e) => openMenu(menuFrom(e.currentTarget, L('ui.flow.card.urgent'), [{ key: 'off', label: L('ui.flow.card.notUrgent'), run: () => void act.edit(view, t, { urgent: false }) }]))}><Bang />{L('ui.flow.card.urgent')}</button> : <span className="fl-cx-urgent"><Bang />{L('ui.flow.card.urgent')}</span>)}
        <span>{L('ui.flow.card.askedBy', { name: who(t.askedBy).name, ago: agoWords(t.createdAt, now) })}</span>
        {card?.createdBy && <span>{L('ui.flow.card.madeBy', { agent: who(card.createdBy).name })}</span>}
      </p>
    </header>
  )
}
