// The card itself: made, written, linked, taken, given, put away.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_TEXT, MAX_CARD_TITLE, similarOpenCard, type Card } from '../../shared/cards'
import { UserError } from '../../shared/errors'
import { canEdit, focusOn, inPlan, isSettled, leadOf, leadsTo, offered, stageOf, openHere, startStage, stageIndex, upForGrabs, whyNot, workedOn, workStage, worksIn } from '../../shared/flow/rules'
import type { FieldValue, FlowCard, FlowField, FlowStage } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Docs } from '../docs'
import { goOn, sendOn } from './halt'
import { assertBase, assertNotAsked, assertWorker, behind, blockText, cardName, denied, endWork, fits, isAgentId, lastPosition, markShared, mayName, need, nameOf, oneLine, openCircles, openWorksOf, pick, runOp, settle, text, timeOf, listOf, waitGraph, type Op, type OpResult } from './ops-base'
import { moveInner } from './ops-move'
import { addStepsInner, type StepInput } from './ops-step'
import { ordered, unshelve } from './scope'
import { hang, MAX_LINK, type DocInput } from './ops-talk'
import { agentRole, personRole, roleOf, type Actor, type FlowDeps, forRole } from './world'

export interface CardFields {
  title?: string
  description?: string
  typeId?: string | null
  categoryId?: string | null
  projectId?: string | null
  urgent?: boolean
  dueAt?: number | null
  fields?: Record<string, unknown> // by field id; null or "" clears
  people?: string[]
}
export interface NewCard extends Omit<CardFields, 'title'> {
  boardId: string
  title: string
  stageId?: string
  lead?: string
  comecar?: boolean // the agent making it will do it
  steps?: StepInput[]
  after?: string[]
  docs?: DocInput[]
  different?: boolean // an agent saying it is not the similar card it was told about
}

const personOnly = (actor: Actor): void => {
  if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
}

// ---------- what goes on a card ----------

export function fieldValue(op: Op, f: FlowField, v: unknown): FieldValue {
  const bad = (hint: string): never => {
    throw new UserError(L('core.flow.ops.badField', { field: f.name, hint }))
  }
  const s = typeof v === 'string' ? v.trim() : ''
  switch (f.kind) {
    case 'text': return oneLine(v, MAX_CARD_TEXT) || bad(L('core.flow.ops.wantsText'))
    case 'choice': return f.options.find((o) => o.toLowerCase() === s.toLowerCase()) ?? bad(L('core.flow.ops.wantsChoice', { options: listOf(f.options) }))
    case 'yesno': return typeof v === 'boolean' ? v : s === 'true' || s === 'false' ? s === 'true' : bad(L('core.flow.ops.wantsYesNo'))
    case 'number':
    case 'money': {
      const n = typeof v === 'number' ? v : s ? Number(s) : NaN
      return Number.isFinite(n) ? n : bad(L('core.flow.ops.wantsNumber'))
    }
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : bad(L('core.flow.ops.wantsDate'))
    case 'link': {
      try {
        const url = new URL(s)
        if (url.protocol === 'http:' || url.protocol === 'https:') return fits(url.href, MAX_LINK)
      } catch (e) {
        if (e instanceof UserError) throw e
      }
      return bad(L('core.flow.ops.wantsLink'))
    }
    case 'person': return op.deps.db.person(s) ? s : bad(L('core.flow.ops.wantsPerson'))
  }
}

// Writes on the card what was given. True when what is asked of whoever does it changed.
function apply(op: Op, c: FlowCard, input: CardFields): boolean {
  const b = op.board
  const before = `${c.title}\n${c.description ?? ''}`
  if (input.title !== undefined) c.title = need(oneLine(input.title, MAX_CARD_TITLE), L('core.flow.ops.nameTheCard'))
  if (input.description !== undefined) {
    const said = text(input.description, MAX_CARD_TEXT) || undefined
    // What an agent wrote is a draft until a person writes it.
    // A person sending it as it is says it is right: it is theirs too from then on.
    if (said !== c.description || op.actor.kind === 'person') c.draft = op.actor.kind === 'agent' && said ? true : undefined
    c.description = said
  }
  if (input.typeId !== undefined) c.typeId = input.typeId ? pick(b.types, input.typeId, (valid) => L('core.flow.ops.noSuchType', { valid })).id : undefined
  if (input.categoryId !== undefined) c.categoryId = input.categoryId ? pick(b.categories, input.categoryId, (valid) => L('core.flow.ops.noSuchCategory', { valid })).id : undefined
  if (input.projectId !== undefined) {
    const project = input.projectId ? op.deps.db.flow.project(input.projectId) : undefined
    if (input.projectId && project?.boardId !== b.id) throw new UserError(L('core.flow.ops.noSuchProject'))
    c.projectId = project?.id
  }
  if (input.urgent !== undefined) {
    c.urgentAt = !input.urgent ? undefined : c.urgent ? c.urgentAt : op.now
    c.urgent = input.urgent ? true : undefined
  }
  if (input.dueAt !== undefined) c.dueAt = timeOf(input.dueAt)
  if (input.fields) {
    const vals = { ...c.vals }
    for (const [id, v] of Object.entries(input.fields)) {
      const field = pick(b.fields, id, (valid) => L('core.flow.ops.noSuchField', { valid }))
      if (v === null || v === '') delete vals[id]
      else vals[id] = fieldValue(op, field, v)
    }
    c.vals = vals
  }
  if (input.people !== undefined) c.people = [...new Set(input.people.map((id) => assertWorker(op, id)))].filter((id) => id !== c.lead)
  return before !== `${c.title}\n${c.description ?? ''}`
}

function linkInner(op: Op, c: FlowCard, beforeId: string): void {
  const w = op.world()
  const before = w.cards.find((x) => x.id === beforeId)
  if (!before) throw new UserError(L('core.flow.ops.linkWhich'))
  if (before.id === c.id) throw new UserError(L('core.flow.ops.linkSelf'))
  if (leadsTo(waitGraph(w), before.id, c.id)) throw new UserError(L('core.flow.ops.linkCircle', { card: cardName(op, before) }))
  if (!c.after.includes(before.id)) c.after = [...c.after, before.id]
}

// ---------- making and writing ----------

// An agent doesn't start a card where it couldn't take one: past a check, an ok or a stage with its own people, nor
// already finished.
function stageForNew(op: Op, id: string | undefined, suggestion: boolean): FlowStage {
  const b = op.board
  const stage = id && !suggestion ? pick(b.stages, id, (valid) => L('core.flow.ops.noSuchStage', { valid })) : startStage(b)
  const theirs = (s: FlowStage): boolean => !worksIn(s, op.actor.id) && agentRole(op.deps.db, b, op.actor.id) !== 'admin'
  if (op.actor.kind === 'agent' && (stage.done || stage.other || b.stages.slice(0, stageIndex(b, stage.id)).some((s) => s.other || s.ok || theirs(s)))) throw new UserError(L('core.flow.ops.cantStartThere', { stage: stage.name }))
  return stage
}

// The one who works in a stage that hands its cards out, as when a card arrives there.
function assignedIn(op: Op, stage: FlowStage): string | undefined {
  const here = stage.assign ? stage.people.filter((id) => op.world().canWork(id)) : []
  return here.length === 1 ? here[0] : undefined
}

// `from`: the card it was found on the way of (discover.ts): asked by the same person, kept for later, with no one on it.
export function createCard(deps: FlowDeps, actor: Actor, input: NewCard, docs?: Docs, now = Date.now(), from?: FlowCard): OpResult {
  return runOp(deps, actor, { boardId: input.boardId }, now, (op) => {
    const { db } = deps
    const agent = actor.kind === 'agent'
    let suggestion = false
    if (agent) {
      // Its own role has to allow it. Who it works for may only suggest when they can't edit, and not even that unseen.
      if (!canEdit(agentRole(db, op.board, actor.id))) throw denied(agentRole(db, op.board, actor.id), actor)
      if (!actor.outside && forRole(db, op.board, actor) === 'none') throw denied('none', actor)
      suggestion = !!actor.outside || !canEdit(roleOf(db, op.board, actor))
    } else if (!canEdit(roleOf(db, op.board, actor))) throw denied(roleOf(db, op.board, actor), actor)
    const stage = stageForNew(op, input.stageId, suggestion)
    const title = need(oneLine(input.title, MAX_CARD_TITLE), L('core.flow.ops.nameTheCard'))
    if (agent && !input.different && !actor.outside) {
      const w = op.world()
      // The card it was found on is not the same card: it is never the one this would be taken for.
      const open = w.cards.filter((c) => !isSettled(w.board, c) && c.id !== from?.id)
      const similar = similarOpenCard(title, open as unknown as Card[], w.steps)
      if (similar) return void (op.out.similar = open.find((c) => c.id === similar.id))
    }
    const askedBy = !agent ? actor.id : suggestion ? db.ownerId() : (from?.askedBy ?? actor.for ?? db.ownerId())
    const card: FlowCard = {
      id: randomUUID(), boardId: op.board.id, stageId: stage.id, askedBy, title, people: [], vals: {}, did: [], after: [],
      position: lastPosition(op, stage.id), createdAt: op.now, stageAt: op.now,
      ...(agent ? { createdBy: actor.id } : {}),
      ...(suggestion ? { suggestedBy: actor.id } : {}),
      ...(stage.done ? { doneAt: op.now } : {})
    }
    // Someone from out of the team suggests what is wanted, never who does it, what it links or what it shows.
    const trusted = !actor.outside
    apply(op, card, { ...input, title, ...(trusted ? {} : { people: undefined, projectId: undefined, urgent: undefined, dueAt: undefined, fields: undefined }) })
    if (suggestion) {
      const who = actor.outside ? L('core.flow.ops.askedByOutsider') : L('core.flow.ops.askedByName', { name: db.person(behind(op))?.name ?? L('core.flow.ops.someone') })
      card.description = [card.description, who].filter(Boolean).join('\n\n')
    }
    if (from?.shared) card.shared = true
    markShared(op, card)
    const given = trusted ? (input.lead ?? (input.comecar && agent && !suggestion ? actor.id : undefined)) : undefined
    const lead = given ? assertWorker(op, given) : suggestion || from ? undefined : assignedIn(op, stage)
    if (lead) {
      card.lead = lead
      card.people = card.people.filter((id) => id !== lead)
      // A person's choice, by their hand or by an agent they asked: no colleague takes it from the queue.
      if (given && (!agent || actor.asked)) card.pinned = true
    }
    // With the plan on, what an agent makes by itself is kept for later; what a person told it to do now isn't prepared first.
    if (agent && !suggestion && !stage.done && inPlan(op.board, card, actor.id)) {
      if (actor.asked && input.comecar && !from) card.ordered = true
      else if (from || (!actor.asked && !card.urgent)) card.lane = { k: 'shelf', at: op.now, by: actor.id }
    }
    op.saveCard(card)
    if (input.steps?.length) addStepsInner(op, card.id, trusted ? input.steps : input.steps.map((s) => ({ title: s.title, notes: s.notes })))
    if (trusted) {
      if (input.after?.length) {
        const c = op.card(card.id)
        for (const id of input.after) linkInner(op, c, id)
        op.saveCard(c)
      }
      for (const d of input.docs ?? []) hang(op, card, d, docs)
    }
    settle(op, card.id)
    op.out.card = card
    if (input.comecar && agent && lead === actor.id && !whyNot(op.world(), op.card(card.id), actor.id, { byHand: actor.asked })) op.out.started = { cardId: card.id, agentId: actor.id }
    if (suggestion) op.out.suggested = true
    op.event = { what: suggestion ? 'suggested' : 'created', cardId: card.id }
  }, { role: 'none', outside: true })
}

// Nothing changed: nothing is written nor told. `base`: the description as it was when the edit began.
const EDITED = ['title', 'description', 'typeId', 'categoryId', 'projectId', 'urgent', 'dueAt', 'vals', 'people', 'askedBy'] as const
export function editCard(deps: FlowDeps, actor: Actor, input: { cardId: string; askedBy?: string; base?: string } & CardFields, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    if (input.description !== undefined) assertBase(input.base, c.description, input.description)
    const was = { ...c }
    if (apply(op, c, input)) markShared(op, c)
    if (input.askedBy !== undefined && input.askedBy !== c.askedBy) {
      // Whose accounts the agents use: the one who asked or who runs the board, never a tool.
      personOnly(actor)
      if (actor.id !== c.askedBy && personRole(deps.db, op.board, actor.id) !== 'admin') throw new UserError(L('core.flow.ops.askedByNotYours'))
      if (!canEdit(personRole(deps.db, op.board, input.askedBy))) throw new UserError(L('core.flow.ops.notOnBoardShort'))
      c.askedBy = input.askedBy
      c.shared = true
      if (c.you?.for === 'ok' && c.you.who === was.askedBy) c.you = { ...c.you, who: c.askedBy }
      for (const s of deps.db.flow.steps(c.id)) if (s.wait?.kind === 'person' && s.wait.about === was.askedBy) op.saveStep({ ...s, wait: { ...s.wait, about: c.askedBy } })
    }
    op.out.card = c
    const changed: string[] = EDITED.filter((k) => JSON.stringify(c[k]) !== JSON.stringify(was[k]))
    if (was.draft && !c.draft && !changed.includes('description')) changed.push('draft')
    op.out.changed = changed
    if (!changed.length) return
    assertNotAsked(op, was)
    op.saveCard(c)
    settle(op, c.id)
    op.event = { what: 'edited', cardId: c.id, data: { changed } }
  })
}
export const setUrgent = (deps: FlowDeps, actor: Actor, input: { cardId: string; urgent: boolean }, now = Date.now()): OpResult => editCard(deps, actor, input, now)
export const setDue = (deps: FlowDeps, actor: Actor, input: { cardId: string; dueAt: number | null }, now = Date.now()): OpResult => editCard(deps, actor, input, now)
export const setFields = (deps: FlowDeps, actor: Actor, input: { cardId: string; fields: Record<string, unknown> }, now = Date.now()): OpResult => editCard(deps, actor, input, now)

function relink(deps: FlowDeps, actor: Actor, input: { cardId: string; afterId: string }, now: number, what: 'linked' | 'unlinked'): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    if (what === 'linked') linkInner(op, c, input.afterId)
    else c.after = c.after.filter((id) => id !== input.afterId)
    op.saveCard(c)
    op.out.card = c
    op.event = { what, cardId: c.id, data: { after: input.afterId } }
  })
}
export const linkCards = (deps: FlowDeps, actor: Actor, input: { cardId: string; afterId: string }, now = Date.now()): OpResult => relink(deps, actor, input, now, 'linked')
export const unlinkCards = (deps: FlowDeps, actor: Actor, input: { cardId: string; afterId: string }, now = Date.now()): OpResult => relink(deps, actor, input, now, 'unlinked')

// ---------- who leads it ----------

// The one who stops leading: its session ends, and what it began still counts when it comes to checking.
// `quiet`: the board's doing, not a change to the card, so it doesn't mark it as shared.
export function setLead(op: Op, c: FlowCard, lead: string | undefined, pinned: boolean, quiet = false): void {
  const old = c.lead
  if (old && old !== lead) {
    if (isAgentId(op, old) && !stageOf(op.board, c.stageId)?.other && op.deps.db.flow.works(c.id).some((x) => x.agentId === old) && !c.did.includes(old)) c.did = [...c.did, old]
    for (const work of openWorksOf(op, c.id)) if (work.agentId === old) endWork(op, work)
  }
  c.lead = lead
  if (lead) delete c.noLead
  delete c.reseat
  c.pinned = pinned && lead ? true : undefined
  c.people = c.people.filter((id) => id !== lead)
  if (!quiet) markShared(op, c)
  op.saveCard(c)
  settle(op, c.id)
}

// Someone told this agent to go on with the card: a person's stop on it is over.
function tellOn(op: Op, cardId: string, agentId: string): void {
  if (goOn(op.deps.db, cardId, agentId)) op.touch()
}

export function takeCard(deps: FlowDeps, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    const w = op.world()
    const lead = leadOf(w, c)
    // With only a step of its own in a stage of others, it does the step: the card is not its to lead or move.
    const leads = actor.kind === 'person' || worksIn(workStage(op.board, c), actor.id)
    if (actor.kind === 'agent') {
      // It never takes work going on: only a free card, or one a colleague of the same job hasn't begun.
      // Asked here too: whyNot alone lets a named step through, whoever leads.
      const mate = upForGrabs(w, c, actor.id)
      if (lead && lead !== actor.id && !mate) throw new UserError(blockText(op, c, w.isAgent(lead) ? { why: 'lead', who: lead } : { why: 'person', who: lead }))
      const block = whyNot(w, c, actor.id, { byHand: actor.asked, colleague: mate })
      if (block && !(block.why === 'running' && lead === actor.id)) throw new UserError(blockText(op, c, block))
      if (!block) op.out.started = { cardId: c.id, agentId: actor.id }
    } else if (isSettled(op.board, c)) throw new UserError(L('core.flow.ops.blockDone'))
    op.out.card = c
    if (leads && lead !== actor.id) setLead(op, c, actor.id, actor.kind === 'person' || !!actor.asked)
    if (leads && op.out.started) begin(op, c.id)
    if (actor.asked) tellOn(op, c.id, actor.id)
    if (actor.asked && focusOn(op.board)) ordered(op, c.id)
    op.event = { what: 'taken', cardId: c.id }
  })
}

// Its agent begins: out of the queue it goes on to where the work is done (rules.ts, workStage).
function begin(op: Op, cardId: string): void {
  const c = op.card(cardId)
  const to = workStage(op.board, c)
  if (to && to.id !== c.stageId) moveInner(op, cardId, to)
}
// The engine starts an agent on a card: it leads one that has no lead, unless it only has a step of its own there.
export function startCard(deps: FlowDeps, agentId: string, cardId: string, opts: { byHand?: boolean; colleague?: boolean } = {}, now = Date.now()): OpResult {
  return runOp(deps, { id: agentId, kind: 'agent', session: cardId }, { cardId }, now, (op) => {
    const c = op.card(cardId)
    const w = op.world()
    const block = whyNot(w, c, agentId, opts)
    if (block) throw new UserError(blockText(op, c, block))
    const lead = leadOf(w, c)
    const named = openHere(w, c).some((s) => s.who === agentId)
    const leads = worksIn(workStage(op.board, c), agentId)
    // The engine's doing, not a change to what is asked: it doesn't mark the card as shared.
    if (leads && (opts.colleague ? lead !== agentId : !lead && !named)) setLead(op, c, agentId, false, true)
    if (leads) begin(op, cardId)
    op.out.card = c
    op.out.started = { cardId, agentId }
    op.event = { what: 'started', cardId, data: { agentId } }
  })
}

// Work someone else is doing isn't taken from them by an agent's hand.
function assertStill(op: Op, c: FlowCard): void {
  if (c.lead !== op.actor.id && openWorksOf(op, c.id).some((x) => x.state === 'going' && x.agentId === c.lead)) throw new UserError(L('core.flow.ops.blockLead', { name: nameOf(op, c.lead!) }))
}
// Its lead and who runs the board give a card to anyone. One that nobody leads would stand for ever: any agent that can
// change the board gives it to an agent that can work where it is.
function assertGives(op: Op, c: FlowCard, to: string): void {
  const { actor, deps } = op
  assertStill(op, c)
  if (c.lead === actor.id || roleOf(deps.db, op.board, actor, c.id) === 'admin') return
  const w = op.world()
  if (leadOf(w, c)) throw new UserError(L('core.flow.ops.notYourLead'))
  if (isSettled(op.board, c)) throw new UserError(L('core.flow.ops.blockDone'))
  // Someone at work on the whole of it already has it; one who only does a step of theirs doesn't.
  const has = openWorksOf(op, c.id).find((x) => x.state === 'going' && x.agentId !== to && !openHere(w, c).some((s) => s.who === x.agentId))
  if (has) throw new UserError(L('core.flow.ops.blockLead', { name: nameOf(op, has.agentId) }))
  if (!w.isAgent(to)) throw new UserError(L('core.flow.ops.freeToAgents'))
  assertFits(op, c, to)
  // It would lead a card it is never told about.
  if (w.reaches && !w.reaches(c.askedBy, to)) throw new UserError(L('core.flow.engine.blockNoReach'))
}

// An agent that can't work where the card is would leave it standing, with nobody told.
function assertFits(op: Op, c: FlowCard, to: string): void {
  const stage = workStage(op.board, c)
  if (!worksIn(stage, to) || (stage?.other && workedOn(op.world(), c).has(to))) throw new UserError(L('core.flow.ops.freeNotThere', { name: nameOf(op, to) }))
}

// Its lead lets go of it, or a person, or an agent that runs the board, takes it off whoever has it.
export function dropLead(deps: FlowDeps, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    if (!c.lead) throw new UserError(L('core.flow.ops.noLeadThere'))
    if (actor.kind === 'agent') {
      if (c.lead !== actor.id && roleOf(deps.db, op.board, actor, c.id) !== 'admin') throw new UserError(L('core.flow.ops.notYourLead'))
      assertStill(op, c)
    }
    // Taken while it had nobody: it has nobody again, unless it moved on to where someone would take it by itself.
    if (c.took && actor.kind === 'person' && c.lead === actor.id && (c.stageAt <= c.took.at || !offered(op.world(), c))) c.noLead = c.took.noLead === 'new' ? 'new' : 'back'
    setLead(op, c, undefined, false)
    op.out.card = c
    op.event = { what: 'dropped', cardId: c.id }
  })
}

export function giveCard(deps: FlowDeps, actor: Actor, input: { cardId: string; to: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    const to = assertWorker(op, input.to)
    if (actor.kind === 'agent') assertGives(op, c, to)
    else if (isAgentId(op, to) && to !== c.lead && !isSettled(op.board, c)) assertFits(op, c, to)
    op.out.card = c
    // Given to who has it already, it stays as chosen as it was.
    setLead(op, c, to, actor.kind === 'person' || !!actor.asked || (!!c.pinned && c.lead === to))
    // Given to a person, no agent was told anything: it stays still for them.
    if ((actor.kind === 'person' || actor.asked) && isAgentId(op, to) && sendOn(deps.db, c.id, to)) op.touch()
    // Given to an agent by a person (or an agent a person asked): it is ordered, so it doesn't wait on the shelf.
    if ((actor.kind === 'person' || actor.asked) && focusOn(op.board)) {
      if (isAgentId(op, to)) ordered(op, c.id)
      else unshelve(op, c.id)
    }
    op.event = { what: 'given', cardId: c.id, data: { to } }
  })
}

// ---------- putting away ----------
// An agent's way of doing it is ops-archive.ts.

// `leave`: people let this agent archive (FlowFocus.free), asked by who calls.
export function archiveCard(deps: FlowDeps, actor: Actor, input: { cardId: string; archived: boolean }, now = Date.now(), leave = false): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    if (!leave) personOnly(actor)
    const c = op.card(input.cardId)
    // There already: nothing is done nor written.
    if (input.archived ? !!c.archivedAt : op.world().cards.some((x) => x.id === c.id)) return void (op.out.card = c)
    if (input.archived) {
      for (const work of openWorksOf(op, c.id)) endWork(op, work)
      op.saveCard({ ...c, archivedAt: c.archivedAt ?? op.now })
    } else {
      const { archivedAt: _a, ...back } = c
      const stage = stageOf(op.board, back.stageId) ?? startStage(op.board)
      // Finished long ago, it counts from now, or it would leave the board at once.
      op.saveCard({ ...back, stageId: stage.id, position: lastPosition(op, stage.id, c.id), ...(stage.done ? { doneAt: op.now } : { doneAt: undefined }) })
      if (!stage.done) openCircles(op, c.id)
      settle(op, c.id)
    }
    op.out.card = c
    op.event = { what: input.archived ? 'archived' : 'restored', cardId: c.id, ...(op.out.unlinked ? { data: { unlinked: op.out.unlinked } } : {}) }
  }, { archived: true })
}

// For good. Those that waited for it stop waiting.
export function deleteCard(deps: FlowDeps, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    personOnly(actor)
    const c = op.card(input.cardId)
    for (const work of openWorksOf(op, c.id)) endWork(op, work)
    for (const x of op.world().cards) if (x.after.includes(c.id)) op.saveCard({ ...x, after: x.after.filter((id) => id !== c.id) })
    deps.db.flow.dropCard(c.id)
    op.touch()
    // No cardId: the card's history went with it.
    op.event = { what: 'deleted', data: { ...(mayName(op, c) ? { title: c.title } : {}), ref: c.id } }
  }, { role: 'admin', archived: true })
}

export function acceptSuggestion(deps: FlowDeps, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    personOnly(actor)
    const { suggestedBy, ...c } = op.card(input.cardId)
    if (!suggestedBy) throw new UserError(L('core.flow.ops.notASuggestion'))
    const stage = stageOf(op.board, c.stageId)!
    const only = assignedIn(op, stage)
    if (!leadOf(op.world(), c) && only) c.lead = only
    op.saveCard(c)
    settle(op, c.id)
    op.out.card = c
    op.event = { what: 'suggestion_accepted', cardId: c.id }
  })
}

// Refused, it is archived, not deleted.
export function dismissSuggestion(deps: FlowDeps, actor: Actor, input: { cardId: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    personOnly(actor)
    const c = op.card(input.cardId)
    if (!c.suggestedBy) throw new UserError(L('core.flow.ops.notASuggestion'))
    op.saveCard({ ...c, archivedAt: op.now })
    op.out.card = c
    op.event = { what: 'suggestion_dismissed', cardId: c.id }
  })
}
