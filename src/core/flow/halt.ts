// A person stopped the work on a card. It is written on the card, not only on the sessions: those end when the card moves
// or is put away, and the stop has to be there when it comes back. Only being told to go on lifts it, and only for who
// was told.
import { isHalted } from '../../shared/flow/rules'
import type { FlowWork } from '../../shared/flow/types'
import type { Db } from '../db'

// `all`: no agent begins on it either, until one of them is told to go on.
export function haltCard(db: Db, cardId: string, agents: string[], now: number, all: boolean): void {
  const card = db.flow.card(cardId)!
  const had = card.halt
  db.flow.saveCard({ ...card, halt: { at: now, agents: [...new Set([...(had?.agents ?? []), ...agents])], ...(all || had?.all ? { all: true as const } : {}) } })
}

const stoppedHere = (x: FlowWork, agentId: string): boolean => x.agentId === agentId && x.stuck?.why === 'stopped'

// Told to go on: this agent may, and the card is free for the others; the ones who were stopped stay so. `all` false: it
// frees only the agent's own part. True when something was held.
export function goOn(db: Db, cardId: string, agentId: string, all = true): boolean {
  const card = db.flow.card(cardId)
  const works = db.flow.works(cardId).filter((x) => stoppedHere(x, agentId))
  const held = !!card && isHalted(card, agentId)
  if (card?.halt && held) {
    const { halt, ...rest } = card
    const agents = halt.agents.filter((id) => id !== agentId)
    const still = !!halt.all && !all
    db.flow.saveCard(agents.length || still ? { ...rest, halt: { at: halt.at, agents, ...(still ? { all: true as const } : {}) } } : rest)
  }
  for (const { stuck: _s, ...x } of works) {
    if (x.state === 'ended') db.flow.saveWork(x)
    else {
      const { broke: _b, restUntil: _r, ...free } = x
      db.flow.saveWork({ ...free, state: 'back', backs: 0, asks: 0 })
    }
  }
  return held || works.length > 0
}
