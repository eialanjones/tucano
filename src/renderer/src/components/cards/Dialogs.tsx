// Two small dialogs: dividing a card's free subtasks among agents, and picking a card to join with.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { Modal } from '../Modal'
import { claim, sharePlan } from './actions'
import { fold, type Board, type CardView } from './model'
import { CqIcon, Face } from './ui'
import type { CardsData } from './useCards'

export function ShareDialog({ b, v, data, onClose }: { b: Board; v: CardView; data: CardsData; onClose: () => void }): ReactNode {
  const plan = sharePlan(b, v, data.team)
  const titles = plan.reduce((n, [, l]) => n + l.length, 0)
  return (
    <Modal usage="board_card_ask" title={plan.length ? L('ui.cards.splitAmongCount', { n: plan.length }) : L('ui.cards.splitAmongAgents')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <p className="cq-hint">{plan.length ? L('ui.cards.eachTakesItsPart') : L('ui.cards.pickWhoFirst')}</p>
        {plan.map(([id, list]) => (
          <div key={id} className="cq-part">
            <Face id={id} data={data} size={28} />
            <div>
              <b>{data.name(id)}</b>
              <ul>{list.map((t) => <li key={t.id}>{t.title}</li>)}</ul>
            </div>
          </div>
        ))}
        <div className="cq-dlg-f">
          <span className="cq-gap" />
          <button className="cq-btn is-ghost" onClick={onClose}>{L('ui.cards.cancel')}</button>
          <button className="cq-btn is-ink" disabled={!titles} onClick={() => (onClose(), void claim(v, plan, data.first))}>{L('ui.cards.startNow')}</button>
        </div>
      </div>
    </Modal>
  )
}

// Which open card to join with: a search over all of them, the first twenty matches shown.
export function JoinDialog({ others, onPick, onClose }: { others: CardView[]; onPick: (v: CardView) => void; onClose: () => void }): ReactNode {
  const [q, setQ] = useState('')
  const found = others.filter((x) => fold(x.title).includes(fold(q.trim()))).slice(0, 20)
  return (
    <Modal usage="board_card_ask" title={L('ui.cards.joinWith')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <label className="cq-field">
          <CqIcon name="search" />
          <input autoFocus value={q} placeholder={L('ui.cards.searchCards')} aria-label={L('ui.cards.searchCards')} onChange={(e) => setQ(e.target.value)} />
        </label>
        {found.length ? (
          <div className="cq-doc-list">
            {found.map((x) => (
              <button key={x.key} className="cq-doc" onClick={() => onPick(x)}>
                <span className="cq-doc-t"><b>{x.title}</b></span>
              </button>
            ))}
          </div>
        ) : (
          <p className="cq-empty">{L('ui.cards.noCardFound')}</p>
        )}
      </div>
    </Modal>
  )
}
