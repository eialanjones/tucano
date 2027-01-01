// A card as the plan lists it: its title, one line on how it is, and who leads it.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowTile } from '../../../../../shared/flow/view'
import { useNow } from '../../../store/flow'
import { tokens } from '../../ui'
import { Face, type Who } from '../Face'
import { runWords, whyWords } from '../words'

export interface Rows {
  view: FlowBoardView
  tiles: Map<string, FlowTile>
  who: (id: string) => Who
  onOpen: (cardId: string) => void
}

function stateWords({ view, who }: Rows, t: FlowTile, now: number): string | undefined {
  const working = t.runs?.find((r) => r.state === 'working')
  if (working) return runWords(working, { who, now })
  if (t.you) return L('ui.flow.why.withPerson', { who: who(t.you.who).me ? L('ui.flow.common.you') : who(t.you.who).name })
  if (t.waits) return L('ui.flow.plan.waitsFor', { what: t.waits.text })
  if (t.runs?.[0]) return runWords(t.runs[0], { who, now, view, tile: t })
  return t.why && whyWords(t.why, { view, tile: t, who })
}

// `note`: said instead of how the card is (why it is parked, what a person is asked).
export function CardRow({ x, id, note }: { x: Rows; id: string; note?: string }): ReactNode {
  const now = useNow()
  const t = x.tiles.get(id)
  if (!t) return null
  const state = note ?? stateWords(x, t, now)
  const facts = [
    t.steps && L('ui.flow.common.doneOf', { done: t.steps[0], total: t.steps[1] }),
    t.tokens && L('ui.flow.plan.tokens', { tokens: tokens(t.tokens) })
  ].filter(Boolean).join(' · ')
  return (
    <li>
      <button type="button" className="fl-pl-card" onClick={() => x.onOpen(id)}>
        <span>
          <b>{t.title}</b>
          {state && <small>{state}</small>}
          {facts && <small>{facts}</small>}
        </span>
        {t.lead && <Face who={x.who(t.lead)} size={24} />}
      </button>
    </li>
  )
}

// The first few; the rest on asking.
export function CardList({ x, ids, shown, notes, more, onMore }: { x: Rows; ids: string[]; shown?: number; notes?: Map<string, string>; more?: boolean; onMore?: () => void }): ReactNode {
  const cut = shown !== undefined && !more
  return (
    <>
      <ul className="fl-pl-cards">{(cut ? ids.slice(0, shown) : ids).map((id) => <CardRow key={id} x={x} id={id} note={notes?.get(id)} />)}</ul>
      {shown !== undefined && ids.length > shown && <button type="button" className="fl-link" aria-expanded={!!more} onClick={onMore}>{more ? L('ui.flow.plan.less') : L('ui.flow.plan.more', { n: ids.length - shown })}</button>}
    </>
  )
}
