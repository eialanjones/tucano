// A person puts an agent to work on a card now, or stops the work on it. Both act on its sessions at once; the rest is
// the engine's (engine.ts), which reaches the same result from what is saved here.
import { UserError } from '../../shared/errors'
import { isHalted, leadOf, whyNot, workStage, type Block, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { liveRepliesOf } from './engine-live'
import { sendCard, type EngineDeps } from './engine-send'
import { giveUp } from './engine-settle'
import { goOn, haltCard } from './halt'
import { assertWorker, openWorksOf, runOp, type OpResult } from './ops-base'
import { loadWorld, type Actor } from './world'

export type StartBlock = Block | { why: 'no_lead' }
export interface StartResult extends OpResult { block?: StartBlock }

// Who starts when a person says so: its lead, or the only agent that works in its stage. A card of a person's is theirs.
export function starterOf(w: FlowWorld, c: FlowCard): string | undefined {
  const lead = leadOf(w, c)
  if (lead) return w.isAgent(lead) ? lead : undefined
  const here = (workStage(w.board, c)?.people ?? []).filter((id) => w.isAgent(id) && w.canWork(id))
  return here.length === 1 ? here[0] : undefined
}

// What the app held against it is over: it rested, was asked too often or was stopped. An open question of its isn't.
const freed = ({ stuck: _s, restUntil: _r, broke: _b, ...work }: FlowWork): FlowWork => ({ ...work, asks: 0, backs: 0, ...(work.state === 'waiting' && !work.asked ? { state: 'back' as const } : {}) })
const isHeld = (x: FlowWork): boolean => !!x.stuck || !!x.restUntil || !!x.broke
// The card isn't this agent's to do: telling it to go on says nothing about the card.
const NOT_ITS: StartBlock['why'][] = ['done', 'suggested', 'person', 'lead', 'role', 'not_here', 'did_it', 'no_steps', 'asker_out', 'no_reach']

// Why it couldn't start by hand once that is cleared: what the button says, and what pressing it finds. `works`: every
// session the card had.
export function handBlock(w: FlowWorld, c: FlowCard, agentId: string, works: FlowWork[]): StartBlock | undefined {
  const mine = (x: FlowWork): boolean => x.cardId === c.id && x.agentId === agentId
  const rests = new Map(w.rests)
  // Its rest may come from this very card; one from another card stays.
  if (works.some((x) => mine(x) && (x.restUntil ?? 0) >= (rests.get(agentId) ?? Infinity))) rests.delete(agentId)
  return whyNot({ ...w, rests, works: w.works.map((x) => (mine(x) ? freed(x) : x)) }, c, agentId, { byHand: true })
}

export function startByHand(deps: EngineDeps, actor: Actor, input: { cardId: string; agentId?: string }, now = Date.now()): StartResult {
  const { db } = deps
  let block: StartBlock | undefined
  let agentId = ''
  const out: StartResult = runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
    const c = op.card(input.cardId)
    if (input.agentId !== undefined && !op.world().isAgent(assertWorker(op, input.agentId))) throw new UserError(L('core.flow.ops.notAnAgent'))
    agentId = input.agentId ?? starterOf(op.world(), c) ?? ''
    op.out.card = c
    if (!agentId) {
      const lead = leadOf(op.world(), c)
      block = lead ? { why: 'person', who: lead } : { why: 'no_lead' }
      return
    }
    // Ended ones too: a message that got lost rests the card with no session left open.
    const held = db.flow.works(c.id).filter((x) => x.agentId === agentId && isHeld(x))
    for (const work of held) db.flow.saveWork(freed(work))
    if (held.length) op.touch()
    block = whyNot(op.world(), c, agentId, { byHand: true })
    const its = !block || !NOT_ITS.includes(block.why)
    const stopped = (its || !!c.halt?.agents.includes(agentId)) && isHalted(c, agentId)
    if (stopped) {
      goOn(db, c.id, agentId, its)
      op.touch()
    }
    // Told to go on and it can't yet: from here the app starts it by itself once it can.
    if (held.length || stopped || !block) op.event = { what: 'resumed', cardId: c.id, data: { agentId } }
  })
  if (!block && !sendCard(deps, input.cardId, agentId, db.flow.works(input.cardId).some((x) => x.agentId === agentId) ? 'again' : 'start', now, { byHand: true })) {
    const card = db.flow.card(input.cardId)!
    block = whyNot(loadWorld(db, db.flow.board(card.boardId)!, deps.settings(), now), card, agentId, { byHand: true })
  }
  return block ? { ...out, block } : out
}

// Sessions a person can stop: open, and not stopped already.
export const stoppable = (works: FlowWork[]): FlowWork[] => works.filter((x) => x.state !== 'ended' && x.stuck?.why !== 'stopped')

// The card keeps its stage and its agent. `halt` ends these replies as a person's stop, not as the app's: so they are not
// in `stopped`, which the engine would end its own way. `halted`: how many were at work.
export function stopCard(deps: EngineDeps & { halt: (replyIds: string[]) => void }, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult & { halted: number } {
  const { db } = deps
  const works: FlowWork[] = []
  const out = runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
    const card = op.card(input.cardId)
    works.push(...stoppable(openWorksOf(op, card.id)))
    if (!works.length) throw new UserError(L('core.flow.ops.notWorking'))
    for (const { asked: _a, ...work } of works) db.flow.saveWork(giveUp(deps, { ...work, state: 'waiting' }, card, 'stopped', now))
    haltCard(db, card.id, works.map((x) => x.agentId), now, true)
    op.touch()
    op.out.card = card
    op.event = { what: 'stopped', cardId: card.id, data: { agents: works.map((x) => x.agentId) } }
  })
  // Saved first: what the runner says of these replies is then read as a stop.
  for (const work of works) {
    const replies = liveRepliesOf(db, work)
    if (replies.length) deps.halt(replies)
  }
  return { ...out, halted: works.filter((x) => x.state === 'going').length }
}
