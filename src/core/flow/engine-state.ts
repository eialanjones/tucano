// What the engine is doing, per card and per agent, for a screen: who is at work, waiting, resting or stuck, and what
// comes next. Read-only.
import { paceFor } from '../../shared/board-now'
import { goingWork, isHalted, isSettled, leadOf, openHere, startable, upForGrabs, whyNot, workStage, type FlowTurn, type FlowWorld } from '../../shared/flow/rules'
import type { FlowAgentState, FlowCard, FlowCardState, FlowState, FlowWork } from '../../shared/flow/types'
import { inQuietHours, type Settings } from '../../shared/types'
import type { Db } from '../db'
import { dueOf } from './engine-due'
import { isIts } from './halt'
import { loadWorld } from './world'

const MIN = 60_000

// `ready`: the agents that could start each card now by themselves, the one idle longest first, as the engine picks them.
// `nextAt`: the earliest an agent is sent a new card.
export interface BoardState extends FlowState {
  quiet: boolean
  ready: Map<string, string[]>
  turn: (cardId: string) => FlowTurn // where the card stands in its stage
  nextAt: (agentId: string) => number
}

// The agents a stopped card names: whoever would be on it, so the screen says who is held and has whom to tell to go on.
function heldOn(w: FlowWorld, c: FlowCard, there: Set<string>): string[] {
  if (!c.halt) return []
  const named = openHere(w, c).flatMap((s) => (s.who && w.isAgent(s.who) && w.canWork(s.who) && isHalted(c, s.who) ? [s.who] : []))
  if (named.length || !c.halt.all || leadOf(w, c) || [...there].some((id) => isIts(w, c, id))) return named
  // With no one on it whose it still is, the first that could go on if told.
  const stage = workStage(w.board, c)
  const could = [...c.halt.agents, ...(stage?.people.length ? stage.people : stage?.other ? w.agents : [])].filter((id) => w.isAgent(id) && w.canWork(id))
  const first = could.find((id) => !whyNot(w, c, id, { byHand: true })) ?? could.find((id) => isIts(w, c, id)) ?? (there.size ? undefined : could[0])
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
    // The lead gone, telling one with nothing left to do would free nothing: only whoever can free the card is shown.
    if (c.halt?.all && !leadOf(w, c)) {
      const can = [...agents].filter((id) => isIts(w, c, id))
      if (can.length) for (const id of agents) if (!can.includes(id) && !goingWork(w, c.id, id)) agents.delete(id)
    }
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
        const due = work && !block ? dueOf({ db }, w, c, work) : undefined
        if (block) row(work ? 'waiting' : 'held', { why: block })
        else if (quiet && (!work || due || work.state === 'back')) row('held', { why: { why: 'quiet' } })
        else if (!work) row('next', { at: nextAt(agentId) })
        else if (due) row('next', { at: now })
        else if (work.state === 'back') row('next', { at: Math.max(now, (work.turnAt ?? now) + paceFor(w.now, agentId).speed.nudge * MIN) })
        else row('waiting')
      }
    }
  }
  // Its place doesn't hang on the pace nor on who is busy: those hold every card alike.
  const working = new Set(cards.filter((x) => x.state === 'working').map((x) => x.cardId))
  const inLine = new Set<string>()
  for (const id of w.agents) {
    if (!w.canWork(id)) continue
    const own = startable(w, id, { inLine: true }).filter((c) => {
      const work = sessions.get(c.id)?.filter((x) => x.agentId === id).at(-1)
      return !work || work.state === 'back' || !!dueOf({ db }, w, c, work)
    })
    // With nothing of its own, it takes what a colleague hasn't begun.
    const takes = own.length ? own : w.cards.filter((c) => upForGrabs(w, c, id) && !whyNot(w, c, id, { colleague: true, inLine: true }))
    for (const c of takes) inLine.add(c.id)
  }
  const turn = (id: string): FlowTurn => (working.has(id) ? 'now' : inLine.has(id) ? 'next' : 'wait')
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
  return { cards, agents, quiet, ready, turn, nextAt }
}

export function flowState(db: Db, settings: Settings, boardId: string, now = Date.now()): FlowState {
  const board = db.flow.board(boardId)
  if (!board || board.archivedAt) return { cards: [], agents: [] }
  const { cards, agents } = stateOf(db, settings, loadWorld(db, board, settings, now))
  return { cards, agents }
}
