// The five indicators, from the board's history as numbers (boardStats). Pure. Days are calendar days where the
// person is, counted as whole numbers so a clock change never drops or doubles one. null is "no data", never 0.
import type { Metric, StatRow } from '../../../../shared/cards'

export function dayNumber(at: number): number {
  const d = new Date(at)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}
// The moment at noon of a day number, to write its date with.
export function dayDate(n: number): Date {
  const d = new Date(n * 86_400_000)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12)
}

export interface Row {
  agentId?: string | undefined
  made: number // day numbers
  done?: number | undefined
  hours?: number | undefined // from made to done
  reviewed: boolean
  back: number
  repeated: boolean
}
export const toRows = (rows: StatRow[]): Row[] =>
  rows.map((r) => ({
    agentId: r.agentId,
    made: dayNumber(r.made),
    ...(r.done ? { done: dayNumber(r.done), hours: Math.max(0, r.done - r.made) / 3_600_000 } : {}),
    reviewed: !!r.reviewed,
    back: r.back,
    repeated: !!r.repeated
  }))

// The first day anything was closed: before it there is no history to read.
export function firstDay(rows: Row[]): number | undefined {
  let first: number | undefined
  for (const r of rows) if (r.done !== undefined && (first === undefined || r.done < first)) first = r.done
  return first
}

export interface Span {
  from: number
  to: number
  n: number
  before: [number, number] | null // the period of the same length right before, only when history covers it
}
// days 0: everything there is.
export function span(first: number, today: number, days: number): Span {
  const from = days ? Math.max(first, today - days + 1) : first
  const n = today - from + 1
  return { from, to: today, n, before: from - n >= first ? [from - n, from - 1] : null }
}

export const closedIn = (rows: Row[], from: number, to: number): Row[] => rows.filter((r) => r.done !== undefined && r.done >= from && r.done <= to)

function median(list: number[]): number | null {
  if (!list.length) return null
  const s = [...list].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const share = (n: number, of: number): number | null => (of ? (n / of) * 100 : null)

export interface Kpi {
  id: Metric
  up: boolean // more is better
  bars?: true
  max?: number
  calc: (rows: Row[], from: number, to: number) => number | null
}

export const KPIS: Kpi[] = [
  // Deliveries a day: tasks closed, repeated ones left out, over the days of the stretch.
  { id: 'out', up: true, bars: true, calc: (l, a, b) => closedIn(l, a, b).filter((r) => !r.repeated).length / (b - a + 1) },
  // Time to deliver, in hours: the median from creation to closing.
  { id: 'time', up: false, calc: (l, a, b) => median(closedIn(l, a, b).flatMap((r) => (r.repeated || r.hours === undefined ? [] : [r.hours]))) },
  // Approved the first time: of the reviewed ones closed, those never sent back.
  {
    id: 'first',
    up: true,
    max: 100,
    calc: (l, a, b) => {
      const reviewed = closedIn(l, a, b).filter((r) => r.reviewed)
      return share(reviewed.filter((r) => !r.back).length, reviewed.length)
    }
  },
  // Open at the end of the stretch's last day.
  { id: 'open', up: false, calc: (l, _a, b) => l.filter((r) => r.made <= b && !(r.done !== undefined && r.done <= b)).length },
  // Of everything closed, how much repeated another task.
  {
    id: 'rep',
    up: false,
    bars: true,
    calc: (l, a, b) => {
      const closed = closedIn(l, a, b)
      return share(closed.filter((r) => r.repeated).length, closed.length)
    }
  }
]

// The next round number above the biggest value, for the top of the scale.
export function niceTop(max: number): number {
  const p = 10 ** Math.floor(Math.log10(max || 1))
  return [1, 2, 3, 4, 5, 6, 8, 10].map((x) => x * p).find((x) => x >= max) ?? max
}

// Who delivered, biggest first: the top ones by agent, the rest (and work with no agent) together under ''.
export function byAgent(rows: Row[], from: number, to: number, known: (id: string) => boolean, top = 6): [string, number][] {
  const by = new Map<string, number>()
  for (const r of closedIn(rows, from, to)) {
    if (r.repeated) continue
    const id = r.agentId && known(r.agentId) ? r.agentId : ''
    by.set(id, (by.get(id) ?? 0) + 1)
  }
  const named = [...by].filter(([id]) => id).sort((a, b) => b[1] - a[1])
  const rest = named.slice(top).reduce((n, x) => n + x[1], by.get('') ?? 0)
  return [...named.slice(0, top), ...(rest ? [['', rest] as [string, number]] : [])]
}
