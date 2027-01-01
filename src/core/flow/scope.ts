// What the plan (FlowBoard.focus) writes on a card by itself: a person's order lifts what holds it back, and the step a
// publisher needs, which no agent may add once the card started.
import { randomUUID } from 'node:crypto'
import { focusOn, inPlan, laneOf, openHere, stageIndex, stepsOf } from '../../shared/flow/rules'
import type { FlowStage } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { DIRECT_DEPLOY } from '../train-prs'
import { ownOf } from './changes'
import type { Op } from './ops-base'

export function unshelve(op: Op, cardId: string): void {
  const saved = op.card(cardId)
  const { lane, ...card } = saved
  // A plan that parks it would keep it there: what is written after it wins (rules.ts, laneOf).
  const w = focusOn(op.board) ? op.world() : undefined
  if (w?.plan && ['shelf', 'dated'].includes(laneOf(w, saved))) op.saveCard({ ...card, lane: { k: 'later', at: op.now, by: op.actor.id } })
  else if (lane?.k === 'shelf') op.saveCard(card)
}

// A person told an agent to do it: it doesn't wait to be prepared, also when the app starts it elsewhere.
export function ordered(op: Op, cardId: string): void {
  unshelve(op, cardId)
  op.saveCard({ ...op.card(cardId), ordered: true })
}

// A card with changes of its own that goes past the last check to a stage with its own people gets the step where they
// record the wait for the release. Open, with no wait: they are called for it, and put the wait on it.
export function publishStep(op: Op, cardId: string, from: FlowStage | undefined, to: FlowStage): void {
  const b = op.board
  if (!focusOn(b) || !from || to.done || !to.people.length) return
  const check = b.stages.findLastIndex((s) => s.other)
  const at = stageIndex(b, to.id)
  if (check < 0 || at <= check || at <= stageIndex(b, from.id)) return
  const card = op.card(cardId)
  if (!inPlan(b, card, op.actor.id) || openHere(op.world(), card).length) return
  const { db } = op.deps
  if (!ownOf(db, b, cardId, db.flow.steps(cardId)).some((p) => !DIRECT_DEPLOY.has(p.repo))) return
  const position = Math.max(0, ...stepsOf(op.world(), cardId).map((s) => s.position)) + 1
  op.published = randomUUID()
  op.saveStep({ id: op.published, cardId, title: L('core.flow.scope.publish'), stageId: to.id, position, createdAt: op.now })
}
