// A person stopped the work on a card. It is written on the card, not only on the sessions: those end when the card moves
// or is put away, and the stop has to be there when it comes back. Only being told to go on lifts it, and only for who
// was told; giving the card to an agent sends the whole of it on, so nothing is left of the stop. Given to a person, it stays.
import { isHalted, leadOf, whyNot, type Block, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowWork } from '../../shared/flow/types'
import type { Db } from '../db'

// `all`: no agent begins on it either, until one of them is told to go on.
export function haltCard(db: Db, cardId: string, agents: string[], now: number, all: boolean): void {
  const card = db.flow.card(cardId)!
  const had = card.halt
  db.flow.saveCard({ ...card, halt: { at: now, agents: [...new Set([...(had?.agents ?? []), ...agents])], ...(all || had?.all ? { all: true as const } : {}) } })
}

// The card isn't this agent's to do: telling it to go on says nothing about the card.
const NOT_ITS: Block['why'][] = ['done', 'suggested', 'person', 'lead', 'role', 'not_here', 'did_it', 'no_steps', 'asker_out', 'no_reach']
// Whether it is, whatever else holds the card or the agent just now: a pause, what comes first, a rest.
export function isIts(w: FlowWorld, c: FlowCard, agentId: string): boolean {
  if (leadOf(w, c) === agentId) return true
  const board = { ...w.board, stages: w.board.stages.map(({ paused: _p, ...s }) => s) }
  const free: FlowWorld = { ...w, board, now: { ...w.now, doing: 'normal' }, rests: new Map(), works: w.works.filter((x) => x.agentId !== agentId) }
  const block = whyNot(free, { ...c, after: [] }, agentId, { byHand: true })
  return !block || !NOT_ITS.includes(block.why)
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

// The card was given to this agent: it goes on for everyone who was on it. True when something was held.
export function sendOn(db: Db, cardId: string, agentId: string): boolean {
  const held = db.flow.works(cardId).flatMap((x) => (x.stuck?.why === 'stopped' ? [x.agentId] : []))
  return [...new Set([agentId, ...(db.flow.card(cardId)?.halt?.agents ?? []), ...held])].map((id) => goOn(db, cardId, id)).some(Boolean)
}
