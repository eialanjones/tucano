// One project on the timeline: its name, and why it needs someone, on the left; its bar on the right. Every place is in
// days (--at, --len) and only the ruler (--px) turns them into pixels, so walking and zooming draw no row again.
import { memo, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowProjectRow } from '../../../../../shared/flow/view'
import { Face, type Who } from '../Face'
import { dayNo, lengthOf } from './scale'
import { dayText, spanText, StateMark, type Standing } from './state'

export const days = (o: Record<string, number>): CSSProperties => Object.fromEntries(Object.entries(o).map(([k, v]) => [`--${k}`, v])) as CSSProperties

export interface RowProps {
  p: FlowProjectRow
  s: Standing
  lead?: Who
  color: string
  from: number // the day the canvas begins on
  today: number
  now: number // to the day: it only changes the words of the dates
  dues: string // days its open cards are due, `day:how many`
  edits: boolean
  held: boolean
  moved: boolean // pushed by what is held
  aim?: 'yes' | 'no' // a link is over it
  shut: boolean // no room for the name's second line of facts
  onDate?: (id: string, from: Element) => void // for who may give it dates
  onOpen: (id: string) => void
  onKey: (id: string, e: KeyboardEvent) => void
  onLeave: () => void
}
const same = (a: RowProps, b: RowProps): boolean =>
  (Object.keys(a) as (keyof RowProps)[]).every((k) => a[k] === b[k] || (k === 's' && a.s.key === b.s.key && a.s.short === b.s.short && a.s.done === b.s.done) || (k === 'lead' && a.lead?.id === b.lead?.id && a.lead?.name === b.lead?.name))

export const Row = memo(function Row({ p, s, lead, color, from, today, now, dues, edits, held, moved, aim, shut, onDate, onOpen, onKey, onLeave }: RowProps): ReactNode {
  const has = p.start && p.end ? { start: p.start, end: p.end } : undefined
  const at = has ? dayNo(has.start) - from : 0
  const len = has ? lengthOf(has) : 0
  const over = has && !p.doneAt ? Math.max(0, today - dayNo(has.end)) : 0 // days past its end
  // What has no dates says so in the days, so here it says how far it is.
  const short = has || p.start || p.end || p.doneAt ? s.short : p.sum.cards ? L('ui.flow.board.percent', { n: s.done }) : L('ui.flow.board.state.empty')
  const dateless = p.start || p.end ? L('ui.flow.road.dates') : L('ui.flow.board.state.noDates') // with one of the two, the name says which
  const marks = dues ? dues.split(' ').map((x) => x.split(':').map(Number) as [number, number]) : []
  return (
    <div className={`fl-tl-row is-project ${aim ? `is-aim-${aim}` : ''}`} data-row-of={p.id} style={{ ['--c' as string]: color }}>
      <div className="fl-tl-name">
        <StateMark s={s} />
        <button type="button" className="fl-tl-open" onClick={() => onOpen(p.id)}>
          <b>{p.name}</b>
          <small className={`is-${s.tone}`}>{(s.tone === 'warn' || s.tone === 'bad') && <span className="sr-only">{s.label}: </span>}{short}</small>
        </button>
        {lead && !shut && <Face who={lead} size={24} />}
      </div>
      <div className={`fl-tl-lane ${held ? 'is-held' : ''} ${moved ? 'is-moved' : ''}`} data-ground {...(edits && !has && !p.doneAt ? { 'data-grip': 'draw', 'data-of': p.id } : {})}>
        {!has && !p.doneAt && (
          <div className="fl-tl-dateless">
            {onDate ? <button type="button" data-still aria-haspopup="dialog" aria-label={`${dateless}: ${p.name}`} onClick={(e) => onDate(p.id, e.currentTarget)}>{dateless}</button> : <span>{dateless}</span>}
            {edits && <small>{L('ui.flow.road.drawHere')}</small>}
          </div>
        )}
        {has && (
          <>
            {over > 0 && <i className="fl-tb-late" style={days({ at: at + len, len: over })} />}
            <button
              type="button" className={`fl-tb is-${s.key}`} style={days({ at, len, done: p.doneAt ? 100 : s.done })} data-grip="move" data-of={p.id} data-bar={p.id}
              aria-label={L('ui.flow.road.barLabel', { name: p.name, dates: spanText(p, now), done: s.done })} aria-describedby={edits ? 'fl-tl-keys' : undefined}
              onClick={() => onOpen(p.id)} onKeyDown={(e) => edits && onKey(p.id, e)} onBlur={onLeave}
            >
              <i />
              {edits && <><span className="fl-tb-edge is-start" data-grip="start" data-of={p.id} /><span className="fl-tb-edge is-end" data-grip="end" data-of={p.id} /></>}
            </button>
            {p.milestones.map((m) => {
              const late = !m.done && dayNo(m.date) < today
              const words = L('ui.flow.road.milestone', { name: m.name, day: dayText(m.date, now) })
              return <span key={m.id} className={`fl-tb-mile ${m.done ? 'is-done' : late ? 'is-late' : ''}`} style={days({ at: dayNo(m.date) - from })} role="img" aria-label={words} data-tip={words} {...(edits && !m.done ? { 'data-grip': 'mile', 'data-of': p.id, 'data-mile': m.id } : {})}><i /></span>
            })}
            {marks.map(([d, n]) => <u key={d} className={!p.doneAt && d < today ? 'is-late' : undefined} style={days({ at: d - from, n: Math.min(n, 4) })} />)}
            {edits && !p.doneAt && <span className="fl-tb-link" style={days({ at: at + len + over })} data-grip="link" data-of={p.id} data-tip={L('ui.flow.road.linkHint')} />}
            <span className="fl-tb-end" style={days({ at: at + len + over })} aria-hidden="true">{p.doneAt ? null : <>{p.sum.cards > 0 && <b>{s.done}%</b>} {L('ui.flow.road.until', { day: dayText(has.end, now) })}</>}</span>
          </>
        )}
      </div>
    </div>
  )
}, same)
