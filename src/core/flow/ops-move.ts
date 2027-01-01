// A card going from stage to stage, and the ok of the person who asked for it.
import { UserError } from '../../shared/errors'
import { arrival, isFull, leadOf, missingFields, openHere, stageIndex, stageOf, stepsOf, whyNotMove, workedOn, worksIn, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowStage, FlowWait } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { rememberLive } from '../prs-live'
import { endsWithRelease, releasedWith } from './changes'
import { endWork, GAP, lastPosition, MAX_REASON, moveBlockText, openCircles, openWorksOf, pick, runOp, settle, text, type Op, type OpResult } from './ops-base'
import { writeNote } from './ops-talk'
import { setLead } from './ops-card'
import { closeReleased, dropLateWaits } from './ops-step'
import { publishStep } from './scope'
import { personRole, type Actor, type FlowDeps } from './world'

export const UNDO_MS = 10 * 60_000 // how long a move can be undone; the notice that offers it is gone long before

export interface Place { above?: string; below?: string } // the neighbours it is dropped between

const stageGiven = (op: Op, id: string): FlowStage => pick(op.board.stages, id, (valid) => L('core.flow.ops.noSuchStage', { valid }))

// Last in the stage, or between the two it was dropped between.
function positionIn(op: Op, card: FlowCard, stageId: string, place?: Place): number {
  const inside = (): FlowCard[] => op.world().cards.filter((c) => c.stageId === stageId && c.id !== card.id).sort((a, b) => a.position - b.position)
  const find = (id?: string): FlowCard | undefined => (id ? inside().find((c) => c.id === id) : undefined)
  let above = find(place?.above)
  let below = find(place?.below)
  // With one neighbour only, the other is whoever is on its other side.
  const at = (c: FlowCard, by: number): FlowCard | undefined => inside()[inside().findIndex((x) => x.id === c.id) + by]
  if (above && !below) below = at(above, 1)
  else if (below && !above) above = at(below, -1)
  // Two with the same place leave no room between them: the stage is numbered again.
  if (above && below && !(below.position - above.position > 1e-6)) {
    inside().forEach((c, i) => op.saveCard({ ...c, position: (i + 1) * GAP }))
    above = find(above.id)
    below = find(below.id)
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
  const { you, doneAt: _doneAt, lead: _lead, maker: _maker, pinned, reseat: _reseat, noLead: _noLead, ...kept } = op.card(cardId)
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
  // Marked on the card too, so the admins hear of it even if the app restarts first.
  const adrift = a.nobody || (back && !next && !!(card.lead || card.maker))
  op.saveCard(adrift ? { ...moved, noLead: 'new' } : moved)
  if (adrift) op.out.noLead = cardId
  if (to.done) {
    for (const s of stepsOf(op.world(), cardId)) if (s.wait) {
      const { wait: _w, ...rest } = s
      op.saveStep(rest)
    }
    const left = stepsOf(op.world(), cardId).filter((s) => !s.doneAt).length
    if (left) op.out.openSteps = left
  }
  if (from?.done && !to.done) openCircles(op, cardId)
  if (back) dropLateWaits(op, cardId)
  const here = to.done ? [] : openHere(op.world(), moved)
  for (const work of openWorksOf(op, cardId)) if (to.done || (work.agentId !== next && !here.some((s) => s.who === work.agentId))) endWork(op, work)
  publishStep(op, cardId, from, to)
  settle(op, cardId)
}

// Who works in a stage, or whether it is a check, changed: its cards are seated again. A lead at work keeps the card
// until its session ends (`reseat` on the card: the engine calls seatOwed).
export function reseat(op: Op, was: FlowStage, to: FlowStage): string[] {
  const noLeads: string[] = []
  // Who did the work is told by the stage as it was: in one that now is a check, the steps done there would not count.
  const before: FlowWorld = { ...op.world(), board: { ...op.board, stages: op.board.stages.map((s) => (s.id === was.id ? was : s)) } }
  // A lead that never began did nothing: neither made the card nor is kept from checking it.
  const idle = (c: FlowCard): boolean => !!c.lead && !op.deps.db.flow.works(c.id).some((x) => x.agentId === c.lead) && !stepsOf(before, c.id).some((s) => s.doneAt && s.doneBy === c.lead)
  const did = new Map(before.cards.filter((c) => c.stageId === to.id).map((c) => [c.id, [...workedOn(before, c, idle(c))]]))
  for (const { id } of op.world().cards.filter((c) => c.stageId === to.id && !c.suggestedBy)) {
    const card = op.card(id)
    const a = arrival(op.world(), { ...card, did: did.get(id)! }, to, was, idle(card))
    const { lead: _lead, maker: _maker, pinned, reseat: _reseat, ...kept } = card
    // Who did the work is written now: the stage as it was is gone later.
    const busy = !!card.lead && a.lead !== card.lead && openWorksOf(op, id).some((x) => x.agentId === card.lead && x.state === 'going')
    const lead = busy ? card.lead : a.lead
    op.saveCard({
      ...kept, did: a.did,
      ...(lead ? { lead, people: kept.people.filter((x) => x !== lead), noLead: undefined } : {}),
      ...(a.maker ? { maker: a.maker } : {}),
      ...(pinned && lead === card.lead ? { pinned: true as const } : {}),
      ...(busy ? { reseat: true as const } : {}),
      ...(card.lead && !lead ? { noLead: 'new' as const } : {})
    })
    if (card.lead && !lead) noLeads.push(id)
  }
  return noLeads
}

// The session that kept a lead on a card it no longer fits has ended.
export function seatOwed(deps: FlowDeps, cardId: string, now = Date.now()): OpResult {
  return runOp(deps, { id: deps.db.ownerId(), kind: 'person', app: true }, { cardId }, now, (op) => {
    const { reseat, ...c } = op.card(cardId)
    if (!reseat) return
    const stage = stageOf(op.board, c.stageId)!
    const a = arrival(op.world(), c, stage, stage)
    if (c.lead && a.lead !== c.lead) {
      setLead(op, c, a.lead, false, true)
      if (!a.lead) {
        op.saveCard({ ...op.card(cardId), noLead: 'new' })
        op.out.noLead = cardId
      }
    } else op.saveCard(c)
    op.out.card = c
    op.event = { what: 'reseated', cardId }
  }, { role: 'none' })
}

// An agent takes a card to the end. From a stage after the last check that is the release: other cards that wait for the
// same changes hear they are out. What only waited for it on this one is done.
function release(op: Op, card: FlowCard, by: string): void {
  const { stages } = op.board
  const check = stages.findLastIndex((s) => s.other)
  if (check >= 0 && stageIndex(op.board, card.stageId) > check) rememberLive(op.deps.db, releasedWith(op.deps.db, op.board, card.id, op.now), op.now)
  closeReleased(op, card, by)
}
// The board as it would be then: whether the card may go is asked before anything is closed.
const released = (w: FlowWorld): FlowWorld => ({ ...w, steps: w.steps.map((s) => (endsWithRelease(s) ? { ...s, doneAt: w.at } : s)) })

export function moveCard(deps: FlowDeps, actor: Actor, input: { cardId: string; to: string; reason?: string } & Place, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const card = op.card(input.cardId)
    const to = stageGiven(op, input.to)
    const i = stageIndex(op.board, card.stageId)
    const j = stageIndex(op.board, to.id)
    const reason = text(input.reason, MAX_REASON)
    // Where it sits inside a stage is a person's to choose.
    if (actor.kind === 'agent' && to.id === card.stageId) {
      op.out.card = card
      if (card.you?.for !== 'ok') return
      // It takes the card back from the person who was deciding, to change it.
      const block = whyNotMove(op.world(), card, to.id, actor.id)
      if (block) throw new UserError(moveBlockText(op, card, block))
      const { you: _you, ...rest } = card
      op.saveCard(rest)
      if (reason) writeNote(op, { cardId: card.id }, reason)
      settle(op, card.id)
      op.out.okWithdrawn = true
      op.event = { what: 'ok_withdrawn', cardId: card.id }
      return
    }
    if (actor.kind === 'agent') {
      if (j > i && card.you?.for === 'ok') throw new UserError(L('core.flow.ops.alreadyWaitsOk'))
      const block = whyNotMove(to.done ? released(op.world()) : op.world(), card, to.id, actor.id)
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
      if (to.done) release(op, card, actor.id)
    }
    // A person is held by nothing, only told what the stage asked for.
    const goes = actor.kind === 'person' && i !== j
    const waits = goes ? stepsOf(op.world(), card.id).flatMap((s) => (s.wait ? [[s.id, s.wait] as const] : [])) : []
    if (goes && j > i) {
      const missing = missingFields(op.board, card, op.board.stages[i]!)
      if (missing.length) op.out.missing = missing
    }
    if (goes && isFull(op.world(), to)) op.out.full = true
    moveInner(op, card.id, to, input)
    if (reason) writeNote(op, { cardId: card.id }, reason)
    op.out.card = card
    op.event = { what: j < i ? 'sent_back' : 'moved', cardId: card.id, data: { from: card.stageId, to: to.id, ...(op.out.unlinked ? { unlinked: op.out.unlinked } : {}), ...(goes ? { was: before(card, waits) } : {}), ...(op.published ? { published: op.published } : {}) } }
  })
}

// A move back is not a move the other way: arriving changes who has the card, who made it and what waits. So a person's
// move keeps the card as it was.
const KEPT = ['stageId', 'position', 'stageAt', 'lead', 'maker', 'did', 'pinned', 'people', 'noLead', 'reseat', 'you', 'doneAt', 'after', 'given', 'took'] as const
type Was = Pick<FlowCard, (typeof KEPT)[number]> & { waits?: Record<string, FlowWait> }
const before = (c: FlowCard, waits: (readonly [string, FlowWait])[]): Was => ({ ...(Object.fromEntries(KEPT.map((k) => [k, c[k]])) as unknown as Was), ...(waits.length ? { waits: Object.fromEntries(waits) } : {}) })

// By whoever moved it, while nothing else happened to it. An agent the app set to work there meanwhile doesn't count: it
// begins half a second after the move. Nor does what the app saw of the card's changes.
export function undoMove(deps: FlowDeps, actor: Actor, input: { cardId: string; eventId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const all = deps.db.flow.events({ cardId: input.cardId })
    const at = all.findIndex((e) => e.id === input.eventId)
    const event = all[at]
    const since = all.slice(at + 1)
    const was = event?.data?.['was'] as Was | undefined
    const card = op.card(input.cardId)
    if (!event || !was || actor.kind !== 'person' || event.by !== actor.id || now - event.at > UNDO_MS || since.some((e) => e.what !== 'started' && !e.what.startsWith('change_')) || (!since.length && card.stageId !== event.data!['to']) || !stageOf(op.board, was.stageId)) throw new UserError(L('core.flow.ops.undoLate'))
    // What it was asked since then is about a place the card never got to. One thread may hold several goes at it.
    for (const work of openWorksOf(op, card.id)) if ((work.sent?.at ?? work.startedAt) >= event.at) endWork(op, work)
    const { waits, ...facts } = was
    // The publishing step the move made goes with it, unless someone used it.
    const made = deps.db.flow.step(String(event.data!['published'] ?? ''))
    if (made && !made.doneAt && !made.wait) {
      deps.db.flow.dropStep(made.id)
      op.touch()
    }
    const next: FlowCard = { ...op.card(card.id) }
    for (const k of KEPT) delete (next as Partial<FlowCard>)[k]
    op.asWas = true
    op.saveCard({ ...next, ...facts })
    for (const s of stepsOf(op.world(), card.id)) if (waits?.[s.id] && !s.doneAt && !s.wait) op.saveStep({ ...s, wait: waits[s.id] })
    if (event.data!['to'] !== was.stageId && stageOf(op.board, String(event.data!['to']))?.done) openCircles(op, card.id)
    settle(op, card.id)
    op.out.card = card
    op.event = { what: 'move_undone', cardId: card.id, data: { eventId: event.id, from: card.stageId, to: was.stageId } }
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
      // The board may have changed since it was asked: never over a check, and never backwards.
      const at = stageIndex(op.board, card.stageId)
      const asked = stageOf(op.board, you.to ?? '')
      const aim = asked && stageIndex(op.board, asked.id) > at ? asked : op.board.stages[at + 1]
      const lead = leadOf(op.world(), card) ?? ''
      const to = aim && (op.board.stages.slice(at + 1, stageIndex(op.board, aim.id)).find((s) => s.other || !worksIn(s, lead)) ?? aim)
      op.saveCard(rest)
      if (to?.done) release(op, card, lead || actor.id)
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
