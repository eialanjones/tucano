// What is behind the bars: the two lines of months and days, the weekends, and the lines between projects.
import { memo, type ReactNode, type RefObject } from 'react'
import { L } from '../../../../../shared/lang'
import { bands, linkPath, weekday } from './scale'

export const NAMES = { wide: 288, tight: 224, phone: 138 } // the column of names
export const ROW = { group: 40, project: 58, last: 54 } // how tall each row is: flow-roadmap.css says the same

interface Ruled { from: number; seen: [number, number]; px: number }
const inside = ({ from, seen }: Pick<Ruled, 'from' | 'seen'>): [number, number] => [Math.max(from, seen[0]), seen[1]]

// Only the part of time in sight, and a little on each side, is written.
export const Axis = memo(function Axis({ from, seen, px, today }: Ruled & { today: number }): ReactNode {
  const [a, b] = inside({ from, seen })
  const { big, small } = bands(a, b, px, today)
  const at = (d: number, len: number): { left: number; width: number } => ({ left: (d - from) * px, width: len * px })
  return (
    <div className="fl-tl-axis" aria-hidden="true">
      {big.map((x) => <div key={x.at} className="fl-tl-big" style={at(x.at, x.len)}><span>{x.text}</span></div>)}
      {small.map((x) => <div key={x.at} className={`fl-tl-small ${x.off ? 'is-off' : ''} ${x.now ? 'is-now' : ''}`} style={at(x.at, x.len)}>{x.text}</div>)}
      <b className="fl-tl-flag" style={{ left: (today - from + 0.5) * px }}>{L('ui.flow.road.today')}</b>
    </div>
  )
})

export const Grid = memo(function Grid({ from, seen, px }: Ruled): ReactNode {
  const [a, b] = inside({ from, seen })
  const months = bands(a, b, Math.max(px, 6.5), a).big
  const saturday = a + ((6 - weekday(a) + 7) % 7)
  return (
    <div className="fl-tl-grid" aria-hidden="true">
      {px >= 9 && Array.from({ length: Math.ceil((b - saturday) / 7) }, (_, i) => <i key={`w${i}`} className="is-rest" style={{ left: (saturday + i * 7 - from) * px, width: 2 * px }} />)}
      {months.map((m) => <i key={m.at} style={{ left: (m.at - from) * px }} />)}
    </div>
  )
})

export interface Line { key: string; end: number; start: number; y1: number; y2: number; bad: boolean } // bad: the next one begins before this one ends
export function Links({ all, px, height, draft }: { all: Line[]; px: number; height: number; draft?: RefObject<SVGPathElement | null> }): ReactNode {
  return (
    <svg className="fl-tl-links" height={height} aria-hidden="true">
      {all.map((l) => {
        const [x1, x2] = [l.end * px, l.start * px]
        return (
          <g key={l.key} className={l.bad ? 'is-bad' : undefined}>
            <path d={linkPath(x1, l.y1, x2, l.y2, ROW.project / 2)} />
            <path d={`M${x2 - 8} ${l.y2 - 4.5}l5.5 4.5-5.5 4.5`} />
          </g>
        )
      })}
      {draft && <path ref={draft} className="is-draft" />}
    </svg>
  )
}
