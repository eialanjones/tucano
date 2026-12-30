// What the engine is doing, per card and per agent, for a screen: who is at work, waiting, resting or stuck, and what
// comes next. Read-only.
import { paceFor } from '../../shared/board-now'
import { isHalted, isSettled, leadOf, openHere, startable, whyNot, workStage, type FlowWorld } from '../../shared/flow/rules'
import type { FlowAgentState, FlowCard, FlowCardState, FlowState, FlowWork } from '../../shared/flow/types'
import { inQuietHours, type Settings } from '../../shared/types'
import type { Db } from '../db'
import { loadWorld } from './world'

const MIN = 60_000

// `ready`: the agents that could start each card now by themselves, the one idle longest first, as the engine picks them.
// `nextAt`: the earliest an agent is sent a new card.
export interface BoardState extends FlowState {
  quiet: boolean
  ready: Map<string, string[]>
  nextAt: (agentId: string) => number
}

// The agents a stopped card names: whoever would be on it, so the screen says who is held and has whom to tell to go on.
function heldOn(w: FlowWorld, c: FlowCard, there: Set<string>): string[] {
  if (!c.halt) return []
  const named = openHere(w, c).flatMap((s) => (s.who && w.isAgent(s.who) && w.canWork(s.who) && isHalted(c, s.who) ? [s.who] : []))
  if (named.length || there.size || !c.halt.all || leadOf(w, c)) return named
  // With no one on it any more, the first that could go on if told.
  const stage = workStage(w.board, c)
  const could = [...c.halt.agents, ...(stage?.people.length ? stage.people : stage?.other ? w.agents : [])].filter((id) => w.isAgent(id) && w.canWork(id))
  const first = could.find((id) => !whyNot(w, c, id, { byHand: true })) ?? could[0]
  return first ? [first] : []
}

export function stateOf(db: Db, settings: Settings, w: FlowWorld): BoardState {
  const now = w.at
  const turns = db.flow.turns()
  const quiet = inQuietHours(settings.quietHours, new Date(now))
  const nextAt = (agentId: string): number => Math.max(now, (turns.get(agentId) ?? 0) + paceFor(w.now, agentId).speed.next * MIN)
  const sessions = new Map<string, FlowWork[]>()
  for (const x of w.works) sessions.set(x.cardId, [...(sessions.get(x.cardId) ?? []), x])
  const cards: FlowCardState[] = []
  for (const c of w.cards) {
    if (isSettled(w.board, c)) continue
    const works = sessions.get(c.id) ?? []
    const agents = new Set([...works.map((x) => x.agentId), ...(c.lead && w.isAgent(c.lead) ? [c.lead] : [])])
    for (const id of heldOn(w, c, agents)) agents.add(id)
    for (const agentId of agents) {
      const work = works.filter((x) => x.agentId === agentId).at(-1)
      const row = (state: FlowCardState['state'], more: Partial<FlowCardState> = {}): void => void cards.push({ cardId: c.id, agentId, state, ...more })
      const rest = Math.max(w.rests?.get(agentId) ?? 0, work?.restUntil ?? 0)
      if (work?.stuck) row('stuck', { stuck: work.stuck.why, at: work.stuck.at })
      else if (isHalted(c, agentId) && work?.state !== 'going') row('stuck', { stuck: 'stopped', at: c.halt!.at })
      else if (work?.asked) row('asked')
      else if (work?.state === 'going') row('working', { at: work.sent?.at ?? work.startedAt })
      else if (rest > now) row('resting', { at: rest })
      else {
        const block = whyNot(w, c, agentId)
        if (block) row(work ? 'waiting' : 'held', { why: block })
        else if (quiet && (!work || work.state === 'back')) row('held', { why: { why: 'quiet' } })
        else if (!work) row('next', { at: nextAt(agentId) })
        else if (work.state === 'back') row('next', { at: Math.max(now, (work.turnAt ?? now) + paceFor(w.now, agentId).speed.nudge * MIN) })
        else row('waiting')
      }
    }
  }
  const ready = new Map<string, string[]>()
  const can = new Map<string, FlowCard[]>()
  const longestIdle = w.agents.filter((id) => w.canWork(id)).sort((a, b) => (turns.get(a) ?? 0) - (turns.get(b) ?? 0))
  for (const agentId of longestIdle) {
    can.set(agentId, startable(w, agentId))
    for (const c of can.get(agentId)!) ready.set(c.id, [...(ready.get(c.id) ?? []), agentId])
  }
  const byAgent = new Map<string, FlowCardState[]>()
  for (const x of cards) byAgent.set(x.agentId, [...(byAgent.get(x.agentId) ?? []), x])
  const agents = [...can].map(([agentId, open]): FlowAgentState => {
    const mine = byAgent.get(agentId) ?? []
    // A stopped card it never began on doesn't hold the agent itself.
    const said = mine.filter((x) => x.state !== 'stuck' || sessions.get(x.cardId)?.some((q) => q.agentId === agentId))
    const at = (['working', 'stuck', 'resting', 'asked', 'waiting'] as const).find((s) => said.some((x) => x.state === s))
    const next = open.find((c) => !mine.some((x) => x.cardId === c.id && x.state !== 'next'))
    return {
      agentId,
      state: !at ? 'free' : at === 'asked' ? 'waiting' : at,
      ...(at ? { cardId: said.find((x) => x.state === at)!.cardId } : {}),
      ...(next ? { nextCardId: next.id, ...(quiet ? {} : { nextAt: nextAt(agentId) }) } : {})
    }
  })
  return { cards, agents, quiet, ready, nextAt }
}

export function flowState(db: Db, settings: Settings, boardId: string, now = Date.now()): FlowState {
  const board = db.flow.board(boardId)
  if (!board || board.archivedAt) return { cards: [], agents: [] }
  const { cards, agents } = stateOf(db, settings, loadWorld(db, board, settings, now))
  return { cards, agents }
}
