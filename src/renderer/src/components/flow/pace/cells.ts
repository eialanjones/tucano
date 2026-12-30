// The painted week. Hours are kept as bands that may begin at any minute and go on past midnight, so painting takes the
// painted stretch out of what is there and puts the new one in: every minute nobody painted stays as it was.
import { DAY, length, strip, type Band, type Pace, type Week } from '../../../../../shared/board-hours'

export const HALF = 30
export const CELLS = DAY / HALF
export const MAX_BANDS = 12 // in one day: the core takes no more
const WEEK = 7 * DAY

interface Piece { from: number; to: number; pace: Pace } // minutes since Monday 00:00; `to` may go past Sunday
const pieces = (w: Week): Piece[] => w.flatMap((all, d) => all.map((b) => ({ from: d * DAY + b.from, to: d * DAY + b.from + length(b), pace: b.pace })))
const dayOf = (p: Piece): number => Math.floor((p.from % WEEK) / DAY)

function without(all: Piece[], from: number, to: number): Piece[] {
  // The same stretch a week before and after: Sunday's last band may end on Monday.
  return [-WEEK, 0, WEEK].reduce((list, by) => list.flatMap((p) => {
    const [a, b] = [from + by, to + by]
    if (p.to <= a || p.from >= b) return [p]
    return [...(p.from < a ? [{ ...p, to: a }] : []), ...(p.to > b ? [{ ...p, from: b }] : [])]
  }), all)
}
function weekOf(all: Piece[]): Week {
  const out: Week = Array.from({ length: 7 }, () => [])
  for (const p of [...all].sort((a, b) => (a.from % WEEK) - (b.from % WEEK))) {
    const from = p.from % DAY
    out[dayOf(p)]!.push({ from, to: (from + p.to - p.from) % DAY, pace: p.pace })
  }
  return out
}
// `from`, `to`: minutes of that day, `to` up to 1440. null: off.
export function paint(w: Week, day: number, from: number, to: number, pace: Pace | null): Week {
  const [a, b] = [day * DAY + from, day * DAY + to]
  const rest = without(pieces(w), a, b)
  if (!pace) return weekOf(rest)
  // One with the neighbours it touches at the same pace, inside the day.
  const mine: Piece = { from: a, to: b, pace }
  const kept = rest.filter((p) => {
    const joins = p.pace === pace && dayOf(p) === day && p.from < WEEK && (p.to === mine.from || (p.from === mine.to && p.from < (day + 1) * DAY)) && p.to - p.from + mine.to - mine.from <= DAY
    if (joins) (mine.from = Math.min(mine.from, p.from), mine.to = Math.max(mine.to, p.to))
    return !joins
  })
  return weekOf([...kept, mine])
}
// What one day shows, in the others too.
export function copyDay(w: Week, day: number, to: number[]): Week {
  const model = strip(w, day)
  return to.filter((d) => d !== day).reduce((week, d) => model.reduce((x, p) => paint(x, d, p.from, p.to, p.pace), paint(week, d, 0, DAY, null)), w)
}
export const tooMany = (w: Week): boolean => w.some((bands) => bands.length > MAX_BANDS)

// One day as a list of hours, for where it can't be painted: a band that comes over from the day before is part of it.
export const dayBands = (w: Week, day: number): { from: number; to: number; pace: Pace }[] => strip(w, day).sort((a, b) => a.from - b.from)
export const setDay = (w: Week, day: number, bands: { from: number; to: number; pace: Pace }[]): Week => bands.filter((b) => b.to > b.from).reduce((x, b) => paint(x, day, b.from, b.to, b.pace), paint(w, day, 0, DAY, null))
export type { Band }
