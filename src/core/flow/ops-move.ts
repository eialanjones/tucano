// A card going from stage to stage, and the ok of the person who asked for it.
import { UserError } from '../../shared/errors'
import { arrival, leadOf, openHere, stageIndex, stageOf, stepsOf, whyNotMove } from '../../shared/flow/rules'
import type { FlowCard, FlowStage } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { endWork, GAP, lastPosition, MAX_REASON, moveBlockText, openWorksOf, pick, runOp, settle, text, type Op, type OpResult } from './ops-base'
import { writeNote } from './ops-talk'
import { personRole, type Actor, type FlowDeps } from './world'

export interface Place { above?: string; below?: string } // the neighbours it is dropped between

const stageGiven = (op: Op, id: string): FlowStage => pick(op.board.stages, id, (valid) => L('core.flow.ops.noSuchStage', { valid }))

// Last in the stage, or between the two it was dropped between.
function positionIn(op: Op, card: FlowCard, stageId: string, place?: Place): number {
  const inside = (): FlowCard[] => op.world().cards.filter((c) => c.stageId === stageId && c.id !== card.id).sort((a, b) => a.position - b.position)
  const find = (id?: string): FlowCard | undefined => (id ? inside().find((c) => c.id === id) : undefined)
  let above = find(place?.above)
  let below = find(place?.below)
  // Two with the same place leave no room between them: the stage is numbered again.
  if (above && below && !(below.position - above.position > 1e-6)) {
    inside().forEach((c, i) => op.saveCard({ ...c, position: (i + 1) * GAP }))
    above = find(place?.above)
    below = find(place?.below)
  }
  if (above && below) return (above.position + below.position) / 2
  if (above) return above.position + GAP
  if (below) return below.position - GAP
  return lastPosition(op, stageId, card.id)
}

// The move itself, without permission, event or emit: the board ops move cards with it too.
export function moveInner(op: Op, cardId: string, to: FlowStage, place?: Place): void {
  const card = op.card(cardId)
  if (card.stageId === to.id) {
    op.saveCard({ ...card, position: positionIn(op, card, to.id, place) })
    return
  }
  const w = op.world()
  const from = stageOf(op.board, card.stageId)
  const back = !!from && stageIndex(op.board, to.id) < stageIndex(op.board, from.id)
  const a = arrival(w, card, to)
  const next = a.lead
  const position = positionIn(op, card, to.id, place)
  const { you, doneAt: _doneAt, lead: _lead, maker: _maker, pinned, ...kept } = op.card(cardId)
  // An ok or "all that is left is yours" is about where it was; a question asked of someone goes with it.
  const moved: FlowCard = {
    ...kept, stageId: to.id, did: a.did, position, stageAt: op.now,
    people: kept.people.filter((id) => id !== next),
    ...(next ? { lead: next } : {}),
    ...(a.maker ? { maker: a.maker } : {}),
    ...(pinned && next === card.lead ? { pinned: true as const } : {}),
    ...(you && !you.for && !to.done ? { you } : {}),
    ...(to.done ? { doneAt: op.now } : {})
  }
  op.saveCard(moved)
  if (back && !next && (card.lead || card.maker)) op.out.noLead = cardId
  if (to.done) {
    for (const s of stepsOf(op.world(), cardId)) if (s.wait) {
      const { wait: _w, ...rest } = s
      op.saveStep(rest)
    }
    const left = stepsOf(op.world(), cardId).filter((s) => !s.doneAt).length
    if (left) op.out.openSteps = left
  }
  const here = to.done ? [] : openHere(op.world(), moved)
  for (const work of openWorksOf(op, cardId)) if (to.done || (work.agentId !== next && !here.some((s) => s.who === work.agentId))) endWork(op, work)
  settle(op, cardId)
}

export function moveCard(deps: FlowDeps, actor: Actor, input: { cardId: string; to: string; reason?: string } & Place, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const card = op.card(input.cardId)
    const to = stageGiven(op, input.to)
    const i = stageIndex(op.board, card.stageId)
    const j = stageIndex(op.board, to.id)
    const reason = text(input.reason, MAX_REASON)
    // Where it sits inside a stage is a person's to choose.
    if (actor.kind === 'agent' && to.id === card.stageId) return void (op.out.card = card)
    if (actor.kind === 'agent') {
      if (j > i && card.you?.for === 'ok') throw new UserError(L('core.flow.ops.alreadyWaitsOk'))
      const block = whyNotMove(op.world(), card, to.id, actor.id)
      if (block?.why === 'ok') {
        op.saveCard({ ...card, you: { who: block.who, what: L('core.flow.ops.okToMove', { stage: to.name }), at: op.now, for: 'ok', to: to.id } })
        for (const work of openWorksOf(op, card.id)) endWork(op, work)
        op.out.card = card
        op.out.waitingOk = true
        op.event = { what: 'ok_asked', cardId: card.id, data: { to: to.id } }
        return
      }
      if (block) throw new UserError(moveBlockText(op, card, block))
      if (j < i && !reason) throw new UserError(L('core.flow.ops.sayWhyBack'))
    }
    moveInner(op, card.id, to, input)
    if (reason) writeNote(op, { cardId: card.id }, reason)
    op.out.card = card
    op.event = { what: j < i ? 'sent_back' : 'moved', cardId: card.id, data: { from: card.stageId, to: to.id } }
  })
}

// The answer to the ok a stage asks: yes takes it where it was going, no leaves it for the lead to go on.
export function answerCard(deps: FlowDeps, actor: Actor, input: { cardId: string; ok: boolean; reason?: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const card = op.card(input.cardId)
    const { you, ...rest } = card
    if (you?.for !== 'ok') throw new UserError(L('core.flow.ops.noOkAsked'))
    if (actor.kind !== 'person' || (actor.id !== card.askedBy && personRole(deps.db, op.board, actor.id) !== 'admin')) throw new UserError(L('core.flow.ops.okNotYours'))
    op.out.card = card
    if (input.ok) {
      const to = stageOf(op.board, you.to ?? '') ?? op.board.stages[stageIndex(op.board, card.stageId) + 1]
      op.saveCard(rest)
      if (to) moveInner(op, card.id, to)
      op.event = { what: 'ok_given', cardId: card.id, data: { to: to?.id } }
      return
    }
    const reason = text(input.reason, MAX_REASON)
    if (!reason) throw new UserError(L('core.flow.ops.sayWhyNo'))
    op.saveCard(rest)
    writeNote(op, { cardId: card.id }, reason)
    settle(op, card.id)
    const lead = leadOf(op.world(), card)
    if (lead && op.world().isAgent(lead)) op.out.resume = { cardId: card.id, agentId: lead }
    op.event = { what: 'ok_refused', cardId: card.id }
  }, { role: 'none' })
}
