// What the engine is doing, per card and per agent, for a screen: who is at work, waiting, resting or stuck, and what
// comes next. Read-only.
import { paceFor } from '../../shared/board-now'
import { isSettled, startable, whyNot } from '../../shared/flow/rules'
import type { FlowAgentState, FlowCardState, FlowState } from '../../shared/flow/types'
import { inQuietHours, type Settings } from '../../shared/types'
import type { Db } from '../db'
import { loadWorld } from './world'

const MIN = 60_000

export function flowState(db: Db, settings: Settings, boardId: string, now = Date.now()): FlowState {
  const board = db.flow.board(boardId)
  if (!board || board.archivedAt) return { cards: [], agents: [] }
  const w = loadWorld(db, board, settings, now)
  const turns = db.flow.turns()
  const quiet = inQuietHours(settings.quietHours, new Date(now))
  const nextAt = (agentId: string): number => Math.max(now, (turns.get(agentId) ?? 0) + paceFor(w.now, agentId).speed.next * MIN)
  const cards: FlowCardState[] = []
  for (const c of w.cards) {
    if (isSettled(board, c)) continue
    const works = w.works.filter((x) => x.cardId === c.id)
    const agents = new Set([...works.map((x) => x.agentId), ...(c.lead && w.isAgent(c.lead) ? [c.lead] : [])])
    for (const agentId of agents) {
      const work = works.filter((x) => x.agentId === agentId).at(-1)
      const row = (state: FlowCardState['state'], more: Partial<FlowCardState> = {}): void => void cards.push({ cardId: c.id, agentId, state, ...more })
      const rest = Math.max(w.rests?.get(agentId) ?? 0, work?.restUntil ?? 0)
      if (work?.stuck) row('stuck')
      else if (work?.asked) row('asked')
      else if (work?.state === 'going') row('working')
      else if (rest > now) row('resting', { at: rest })
      else {
        const block = whyNot(w, c, agentId)
        if (block) row(work ? 'waiting' : 'held', { why: block.why })
        else if (quiet && (!work || work.state === 'back')) row('held', { why: 'quiet' })
        else if (!work) row('next', { at: nextAt(agentId) })
        else if (work.state === 'back') row('next', { at: Math.max(now, (work.turnAt ?? now) + paceFor(w.now, agentId).speed.nudge * MIN) })
        else row('waiting')
      }
    }
  }
  const agents = w.agents.filter((id) => w.canWork(id)).map((agentId): FlowAgentState => {
    const mine = cards.filter((x) => x.agentId === agentId)
    const at = (['working', 'stuck', 'resting', 'asked', 'waiting'] as const).find((s) => mine.some((x) => x.state === s))
    const next = startable(w, agentId).find((c) => !mine.some((x) => x.cardId === c.id && x.state !== 'next'))
    return {
      agentId,
      state: !at ? 'free' : at === 'asked' ? 'waiting' : at,
      ...(at ? { cardId: mine.find((x) => x.state === at)!.cardId } : {}),
      ...(next ? { nextCardId: next.id, ...(quiet ? {} : { nextAt: nextAt(agentId) }) } : {})
    }
  })
  return { cards, agents }
}
