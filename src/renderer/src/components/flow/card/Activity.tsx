// What happened to the card, newest first, folded until someone wants it. The same thing done several times in a row by
// the same one is said once.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowEvent } from '../../../../../shared/flow/types'
import { Icon } from '../../ui'
import { Face } from '../Face'
import { agoWords } from '../when'
import { eventWords } from '../words'
import type { Loaded } from './cx'

const SHOWN = 12
const stepsIn = (e: FlowEvent): number => (Array.isArray(e.data?.['steps']) ? e.data['steps'].length : 1)

export function Activity({ x }: { x: Loaded }): ReactNode {
  const { card, view, who, now } = x
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  if (!card.events.length) return null
  const rows: { e: FlowEvent; n: number; words: string }[] = []
  for (const e of open ? card.events : []) {
    const last = rows.at(-1)
    const same = last && last.e.what === e.what && last.e.by === e.by
    // Two moves in a row went to two places, and two edits may be of two things: joined only when the words are the same.
    const n = same ? last.n + stepsIn(e) : stepsIn(e)
    const words = eventWords(e, { view, who, n: e.what === 'steps_done' ? n : undefined })
    if (!words) continue
    if (same && (e.what === 'steps_done' || words === last.words)) rows[rows.length - 1] = { e: last.e, n, words }
    else rows.push({ e, n: stepsIn(e), words })
  }
  const list = all ? rows : rows.slice(0, SHOWN)
  return (
    <section className="fl-cx-past" aria-label={L('ui.flow.card.history')}>
      <button type="button" className="fl-cx-fold" aria-expanded={open} onClick={() => setOpen(!open)}><span className={`fl-fold ${open ? 'is-open' : ''}`}><Icon name="chevron" size={14} /></span>{L('ui.flow.card.history')}</button>
      {open && (
        <ol>
          {list.map(({ e, words }) => (
            <li key={e.id}>
              <Face who={who(e.by)} size={20} />
              <p><b>{who(e.by).name}</b> {words}</p>
              <small>{agoWords(e.at, now)}</small>
            </li>
          ))}
        </ol>
      )}
      {open && rows.length > list.length && <button type="button" className="fl-link" onClick={() => setAll(true)}>{L('ui.flow.talk.earlier', { n: rows.length - list.length })}</button>}
    </section>
  )
}
