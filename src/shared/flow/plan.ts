// The board's plan (FlowBoard.focus): which fronts are worked now and next, and what is parked. One version is active; every
// change of it is a new one, so it can be undone. Pure: what a card's lane means on the board is rules.ts (laneOf).
import type { FlowReady } from './types'

// 'first': goes ahead of the plan. 'out': led by an agent outside it.
export type FlowLane = 'first' | 'now' | 'dated' | 'later' | 'shelf' | 'out'
export interface FlowFront { projectId: string; level: 'now' | 'next'; lead?: string; why: string; cardIds: string[]; doneWhen?: string }
export interface FlowCleanUp { kind: 'archive' | 'merge'; cardId: string; into?: string; why: string } // into: the card that stays
export interface FlowPlanAsk { text: string; cardIds: string[]; answer?: string }
// What the plan puts on a card when it is approved. `at`: placed by a later adjustment.
export interface FlowPlanCard { ready?: FlowReady; projectId?: string; lead?: string; at?: number } // lead: chosen by the planner
export interface FlowPlan {
  id: string
  boardId: string
  state: 'proposed' | 'active' | 'old'
  createdAt: number
  by: string
  why: string
  approvedAt?: number
  approvedBy?: string
  fronts: FlowFront[]
  shelf: { cardId: string; why: string }[]
  dated: { cardId: string; until: number; why: string }[]
  cleanUp: FlowCleanUp[]
  asks: FlowPlanAsk[]
  cards: Record<string, FlowPlanCard>
  // The version before it, and what this one changed on each card: [as it was, as it was written].
  was?: { plan?: string; cards: Record<string, Record<string, [unknown, unknown]>> }
  applied?: true // written on the cards: turning the board off leaves them, so turning on again writes nothing
  small?: true // an adjustment of the version before
  seenAt?: number // when the planner read the board for it: what a person did since counts over it. Kept by adjustments
  saw?: Record<string, string | null> // the project of each placed card then
}

export interface FlowPlanPlace { lane: 'now' | 'dated' | 'later' | 'shelf'; front?: number; spot?: number; projectId?: string; why?: string; until?: number }

// Where the plan puts each card it names. Made once per plan: the rules ask about every card for every agent.
const places = new WeakMap<FlowPlan, Map<string, FlowPlanPlace>>()
export function placesOf(plan: FlowPlan): Map<string, FlowPlanPlace> {
  const had = places.get(plan)
  if (had) return had
  const out = new Map<string, FlowPlanPlace>()
  plan.fronts.forEach((f, front) => f.cardIds.forEach((id, spot) => out.set(id, { lane: f.level === 'now' ? 'now' : 'later', front, spot, projectId: f.projectId, why: f.why })))
  for (const x of plan.shelf) out.set(x.cardId, { lane: 'shelf', why: x.why })
  for (const x of plan.dated) out.set(x.cardId, { lane: 'dated', why: x.why, until: x.until })
  places.set(plan, out)
  return out
}

// A card's place in the plan's order. A card of a board with none, and one outside the plan, stand with 'now', after the fronts'.
export interface FlowSpot { lane?: FlowLane; front?: number; spot?: number }
const LANES: Record<FlowLane, number> = { first: 0, now: 1, out: 1, later: 2, dated: 3, shelf: 4 }
const LAST = Number.MAX_SAFE_INTEGER
export const byLane = (a: FlowSpot, b: FlowSpot): number =>
  LANES[a.lane ?? 'now'] - LANES[b.lane ?? 'now'] || (a.front ?? LAST) - (b.front ?? LAST) || (a.spot ?? LAST) - (b.spot ?? LAST)

// What makes no sense on the board, whoever wrote it: the rest of a plan's rules are checked before it is proposed.
// `cards`: the open ones; `projects`: the board's.
export function planProblem(plan: FlowPlan, cards: Set<string>, projects: Set<string>): { why: 'card' | 'twice' | 'project'; id: string } | undefined {
  const placed = new Set<string>()
  const fronts = new Set<string>()
  for (const id of [...plan.fronts.flatMap((f) => f.cardIds), ...plan.shelf.map((x) => x.cardId), ...plan.dated.map((x) => x.cardId)]) {
    if (placed.has(id)) return { why: 'twice', id }
    placed.add(id)
  }
  for (const f of plan.fronts) {
    if (!projects.has(f.projectId) || fronts.has(f.projectId)) return { why: 'project', id: f.projectId }
    fronts.add(f.projectId)
  }
  for (const c of Object.values(plan.cards)) if (c.projectId && !projects.has(c.projectId)) return { why: 'project', id: c.projectId }
  const named = [...placed, ...Object.keys(plan.cards), ...plan.asks.flatMap((a) => a.cardIds), ...plan.cleanUp.flatMap((x) => [x.cardId, ...(x.kind === 'merge' ? [x.into ?? ''] : [])])]
  const bad = named.find((id) => !cards.has(id)) ?? plan.cleanUp.find((x) => x.into === x.cardId)?.cardId
  return bad === undefined ? undefined : { why: 'card', id: bad }
}
