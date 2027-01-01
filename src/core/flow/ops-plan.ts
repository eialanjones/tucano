// The board's plan (src/shared/flow/plan.ts): proposed by its planner, approved by a person who runs the board, adjusted,
// undone. Approving writes the plan on the cards only with the plan on (FlowBoard.focus); in shadow nothing on a card changes.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_NOTE, MAX_CARD_TITLE } from '../../shared/cards'
import { UserError } from '../../shared/errors'
import { placesOf, planProblem, type FlowCleanUp, type FlowFront, type FlowPlan, type FlowPlanAsk, type FlowPlanCard } from '../../shared/flow/plan'
import { canEdit, focusOn, hasStarted, isSettled, worksIn, workStage } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowFocus, FlowReady } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam } from '../../shared/types'
import { denied, MAX_REASON, need, oneLine, runOp, text, type Op, type OpResult } from './ops-base'
import { archiveCard, setLead } from './ops-card'
import { addComment } from './ops-talk'
import { checkPlan, frontLead, PlanRefused } from './plan-check'
import { agentRole, personRole, type Actor, type FlowDeps } from './world'

export interface PlanResult extends OpResult { plan?: FlowPlan }

export type ReadyInput = Pick<FlowReady, 'doneWhen' | 'allowed'>
export interface PlanInput {
  boardId: string
  why: string
  fronts: FlowFront[]
  shelf?: FlowPlan['shelf']
  dated?: FlowPlan['dated']
  cleanUp?: FlowCleanUp[]
  asks?: FlowPlanAsk[]
  cards?: Record<string, { ready?: ReadyInput; projectId?: string; lead?: string }>
}
// A small change of the active plan. `order`: a front's cards, the named first. `bring`: into a front, from wherever it
// was. `park`: to the shelf, or to a day. `free`: a stalled card to be tried again.
export interface PlanAdjust {
  boardId: string
  why: string
  order?: { projectId: string; cardIds: string[] }[]
  bring?: { cardId: string; projectId: string; ready?: ReadyInput }[]
  park?: { cardId: string; why: string; until?: number }[]
  free?: string[]
}

// ---------- who ----------

const runs = (deps: FlowDeps, board: FlowBoard, actor: Actor): boolean => actor.kind === 'person' && personRole(deps.db, board, actor.id) === 'admin'
function onlyAdmin(op: Op): void {
  if (!runs(op.deps, op.board, op.actor)) throw denied(personRole(op.deps.db, op.board, op.actor.id), op.actor)
}
// Proposing and adjusting are also the board's planner's.
function plannerToo(op: Op): void {
  const { actor, board, deps } = op
  if (runs(deps, board, actor)) return
  const planner = actor.kind === 'agent' && !actor.session && board.focus?.planner === actor.id && canEdit(agentRole(deps.db, board, actor.id))
  if (!planner) throw new UserError(L('core.flow.plan.notYours'))
}
function assertPlanning(board: FlowBoard): void {
  if (!board.focus || board.focus.mode === 'off') throw new UserError(L('core.flow.plan.off'))
}

const planOp = (deps: FlowDeps, actor: Actor, boardId: string, now: number, fn: (op: Op) => FlowPlan | void): PlanResult => {
  let plan: FlowPlan | undefined
  const out = runOp(deps, actor, { boardId }, now, (op) => void (plan = fn(op) || undefined), { role: 'none' })
  return plan ? { ...out, plan } : out
}

// ---------- checking ----------

const openCards = (op: Op): Set<string> => new Set(op.world().cards.filter((c) => !isSettled(op.board, c)).map((c) => c.id))
const projectIds = (op: Op): Set<string> => new Set(op.deps.db.flow.projects(op.board.id).map((p) => p.id))
const BAD = { card: 'core.flow.plan.badCard', twice: 'core.flow.plan.twice', project: 'core.flow.plan.badProject' } as const

const why = (v: unknown): string => text(v, MAX_REASON)
// An agent's plan is judged whole (plan-check.ts): all that is wrong with it comes back at once.
const judged = (op: Op): boolean => op.actor.kind === 'agent'
const readyOf = (op: Op, r: ReadyInput): FlowReady => ({ doneWhen: judged(op) ? why(r.doneWhen) : need(why(r.doneWhen), L('core.flow.plan.needDone')), allowed: (r.allowed ?? []).map((x) => ({ ...x })), at: op.now, by: op.actor.id })

// ---------- writing on the cards ----------

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const FIELDS = ['projectId', 'ready', 'lane'] as const
type Field = (typeof FIELDS)[number] | 'ordered' | 'lead' // a person's parking takes their own order off
const put = (card: FlowCard, k: Field, v: unknown): void => {
  if (v === null || v === undefined) delete card[k]
  else Object.assign(card, { [k]: v })
}

// The lead the plan gives a card: the one chosen for it, on a card not begun and that no person pinned; with none, its
// front's. Only an agent who can take it where the work is.
function leadFor(op: Op, plan: FlowPlan, card: FlowCard, front: number | undefined): string | undefined {
  const chosen = plan.cards[card.id]?.lead
  const free = !card.lead || (!!chosen && !card.pinned && !!op.deps.db.agent(card.lead) && !hasStarted(op.world(), card))
  const lead = chosen ?? (front === undefined ? undefined : frontLead(op.deps.db, op.board.id, plan.fronts[front]!))
  const stage = workStage(op.board, card)
  return free && lead && lead !== card.lead && stage && op.world().isAgent(lead) && op.world().canWork(lead) && worksIn(stage, lead) && !op.board.focus?.out.includes(lead) ? lead : undefined
}

// Lead, project, preparation and lane of these cards, as the plan says. What was changed is kept on the plan, for undoing; a
// field someone changed after the plan wrote it is left as they put it.
function write(op: Op, plan: FlowPlan, ids: Iterable<string>): void {
  const { db } = op.deps
  const places = placesOf(plan)
  const projects = projectIds(op)
  const was = (plan.was ??= { cards: {} })
  for (const id of new Set(ids)) {
    let card = db.flow.card(id)
    if (!card || card.boardId !== op.board.id || isSettled(op.board, card) || (card.lead && op.board.focus?.out.includes(card.lead))) continue
    const entry = plan.cards[id]
    const place = places.get(id)
    const lead = leadFor(op, plan, card, place?.front)
    const led = was.cards[id]?.['lead']
    if (lead && !(led && !same(card.lead, led[1]))) {
      ;(was.cards[id] ??= {})['lead'] = [led ? led[0] : (card.lead ?? null), lead]
      setLead(op, card, lead, false, true)
      card = db.flow.card(id)!
    }
    const projectId = place?.projectId ?? entry?.projectId
    const want: Partial<Record<Field, unknown>> = {
      ...(projectId && projects.has(projectId) ? { projectId } : {}),
      ...(entry?.ready ? { ready: entry.ready } : {}),
      ...(place && !card.ordered ? { lane: { k: place.lane, at: entry?.at ?? plan.approvedAt!, by: plan.by, ...(place.why ? { why: place.why } : {}), ...(place.until ? { until: place.until } : {}) } } : {})
    }
    let changed = false
    for (const k of FIELDS) {
      if (want[k] === undefined || same(card[k], want[k])) continue
      const had = was.cards[id]?.[k]
      if (had && !same(card[k], had[1])) continue
      ;(was.cards[id] ??= {})[k] = [had ? had[0] : (card[k] ?? null), want[k]]
      put(card, k, want[k])
      changed = true
    }
    if (changed) op.saveCard(card)
  }
}
const named = (plan: FlowPlan): string[] => [...placesOf(plan).keys(), ...Object.keys(plan.cards)]

// The active plan put on the cards: for a board that has just turned on.
export function applyActive(op: Op): void {
  const plan = op.deps.db.flow.activePlan(op.board.id)
  if (!plan || plan.applied || !focusOn(op.board)) return
  write(op, plan, named(plan))
  plan.applied = true
  op.deps.db.flow.savePlan(plan)
  op.touch()
}

// This version is the board's from now on. `ids`: the cards it changes.
function activate(op: Op, plan: FlowPlan, ids: Iterable<string>): void {
  const { db } = op.deps
  const former = db.flow.activePlan(op.board.id)
  if (former) db.flow.savePlan({ ...former, state: 'old' })
  plan.state = 'active'
  plan.was = { ...(former ? { plan: former.id } : {}), cards: {} }
  delete plan.applied
  if (focusOn(op.board)) {
    write(op, plan, ids)
    plan.applied = true
  }
  db.flow.savePlan(plan)
  op.touch()
}

// ---------- proposing and approving ----------

export function proposePlan(deps: FlowDeps, actor: Actor, input: PlanInput, now = Date.now()): PlanResult {
  return planOp(deps, actor, input.boardId, now, (op) => {
    plannerToo(op)
    assertPlanning(op.board)
    const cards: Record<string, FlowPlanCard> = {}
    for (const [id, c] of Object.entries(input.cards ?? {})) cards[id] = { ...(c.projectId ? { projectId: c.projectId } : {}), ...(c.lead ? { lead: c.lead } : {}), ...(c.ready ? { ready: readyOf(op, c.ready) } : {}) }
    const plan: FlowPlan = {
      id: randomUUID(), boardId: op.board.id, state: 'proposed', createdAt: op.now, by: actor.id, why: why(input.why), cards,
      fronts: input.fronts.map((f) => ({ ...f, why: why(f.why), cardIds: [...f.cardIds] })),
      shelf: (input.shelf ?? []).map((x) => ({ cardId: x.cardId, why: why(x.why) })),
      dated: (input.dated ?? []).map((x) => ({ cardId: x.cardId, until: x.until, why: why(x.why) })),
      cleanUp: input.cleanUp ?? [],
      asks: input.asks ?? []
    }
    // In shadow nothing is written on the cards: what the active plan prepared is kept by carrying it.
    const active = deps.db.flow.activePlan(op.board.id)
    for (const id of placesOf(plan).keys()) {
      const had = active?.cards[id]?.ready
      if (had && !cards[id]?.ready && !deps.db.flow.card(id)?.ready) cards[id] = { ...cards[id], ready: had }
    }
    const problems = judged(op) ? checkPlan(deps, op.world(), plan) : []
    if (problems.length) throw new PlanRefused(problems)
    const bad = planProblem(plan, openCards(op), projectIds(op))
    if (bad) throw new UserError(L(BAD[bad.why], { id: bad.id }))
    const pending = deps.db.flow.proposedPlan(op.board.id)
    if (pending) deps.db.flow.savePlan({ ...pending, state: 'old' })
    deps.db.flow.savePlan(plan)
    op.event = { what: 'plan_proposed', data: { planId: plan.id } }
    // Past the approval period a valid proposal needs no one: recorded and undone like any other.
    if (op.board.focus!.autoFrom && op.now >= op.board.focus!.autoFrom) {
      approve(op, plan, 'app')
      op.event = { what: 'plan_approved', data: { planId: plan.id, auto: true } }
    }
    return plan
  })
}

function approve(op: Op, plan: FlowPlan, by: string): void {
  plan.approvedAt = op.now
  plan.approvedBy = by
  activate(op, plan, named(plan))
}

// What was finished, archived or deleted since it was proposed is passed over.
export function approvePlan(deps: FlowDeps, actor: Actor, input: { boardId: string; planId: string }, now = Date.now()): PlanResult {
  return planOp(deps, actor, input.boardId, now, (op) => {
    onlyAdmin(op)
    assertPlanning(op.board)
    const plan = deps.db.flow.plan(input.planId)
    if (plan?.boardId !== op.board.id || plan.state !== 'proposed') throw new UserError(L('core.flow.plan.gone'))
    approve(op, plan, actor.id)
    op.event = { what: 'plan_approved', data: { planId: plan.id } }
    return plan
  })
}

// Puts back what the active version changed, on the cards nobody changed since, and the version before it is the board's
// again. An approved plan goes back to waiting for a yes; an adjustment is dropped.
export function undoPlan(deps: FlowDeps, actor: Actor, input: { boardId: string; planId: string }, now = Date.now()): PlanResult {
  return planOp(deps, actor, input.boardId, now, (op) => {
    onlyAdmin(op)
    const { db } = deps
    const plan = db.flow.activePlan(op.board.id)
    if (!plan || plan.id !== input.planId) throw new UserError(L('core.flow.plan.gone'))
    for (const [id, fields] of Object.entries(plan.was?.cards ?? {})) {
      const card = db.flow.card(id)
      if (!card) continue
      let changed = false
      for (const [k, [before, after]] of Object.entries(fields) as [Field, [unknown, unknown]][]) {
        // A lead who has begun on it since keeps it.
        const begun = k === 'lead' && db.flow.works(id).some((x) => x.agentId === after && x.startedAt >= Math.max(plan.createdAt, plan.approvedAt ?? 0))
        if (!same(card[k], after) || begun) continue
        put(card, k, before)
        changed = true
      }
      if (changed) op.saveCard(card)
    }
    const { was, approvedAt: _a, approvedBy: _b, applied: _d, ...rest } = plan
    db.flow.savePlan(plan.small || db.flow.proposedPlan(op.board.id) ? { ...plan, state: 'old' } : { ...rest, state: 'proposed' })
    const former = was?.plan ? db.flow.plan(was.plan) : undefined
    if (former) {
      db.flow.savePlan({ ...former, state: 'active' })
      applyActive(op) // one approved in shadow was never written on the cards
    }
    op.touch()
    op.event = { what: 'plan_undone', data: { planId: plan.id } }
    return former ? { ...former, state: 'active' } : undefined
  })
}

// ---------- small changes ----------

// A new version like the active one, to be changed. It counts from the same approval, so what went ahead still does.
function nextOf(op: Op, reason: string): FlowPlan {
  const active = op.deps.db.flow.activePlan(op.board.id)
  if (!active) throw new UserError(L('core.flow.plan.gone'))
  const { was: _w, ...rest } = structuredClone(active)
  return { ...rest, id: randomUUID(), createdAt: op.now, by: op.actor.id, why: why(reason), small: true }
}
const placedNow = (plan: FlowPlan, id: string, now: number, more: FlowPlanCard = {}): void => void (plan.cards[id] = { ...plan.cards[id], ...more, at: now })
function takeOut(plan: FlowPlan, id: string): void {
  for (const f of plan.fronts) f.cardIds = f.cardIds.filter((x) => x !== id)
  plan.shelf = plan.shelf.filter((x) => x.cardId !== id)
  plan.dated = plan.dated.filter((x) => x.cardId !== id)
}
const frontOf = (plan: FlowPlan, projectId: string): FlowFront => {
  const front = plan.fronts.find((f) => f.projectId === projectId)
  if (!front) throw new UserError(L('core.flow.plan.badProject', { id: projectId }))
  return front
}

// A card the app stopped calling for, given another try. Only with the plan on: nothing stalls without it.
function unstall(op: Op, cardId: string): void {
  if (!focusOn(op.board)) return
  const { db } = op.deps
  const { stalled, ...card } = op.card(cardId)
  if (stalled) op.saveCard(card)
  for (const work of db.flow.works(cardId)) {
    if (work.state === 'ended' || work.stuck?.why !== 'stalled') continue
    const { stuck: _s, broke: _b, restUntil: _r, ...free } = work
    db.flow.saveWork({ ...free, state: 'back', backs: 0, asks: 0 })
  }
  op.touch()
}

export function adjustPlan(deps: FlowDeps, actor: Actor, input: PlanAdjust, now = Date.now()): PlanResult {
  return planOp(deps, actor, input.boardId, now, (op) => {
    plannerToo(op)
    assertPlanning(op.board)
    const plan = nextOf(op, input.why)
    const open = openCards(op)
    const touched = [...(input.bring ?? []).map((x) => x.cardId), ...(input.park ?? []).map((x) => x.cardId)]
    const lost = [...touched, ...(input.free ?? [])].find((id) => !open.has(id))
    if (lost !== undefined) throw new UserError(L(BAD.card, { id: lost }))
    // A person told an agent to do these: only a person parks them.
    const ordered = focusOn(op.board) ? (input.park ?? []).map((x) => op.card(x.cardId)).filter((c) => c.ordered) : []
    if (ordered.length && !runs(deps, op.board, actor)) throw new UserError(L('core.flow.plan.ordered', { id: ordered[0]!.id }))
    for (const { ordered: _o, ...card } of ordered) op.saveCard(card)
    for (const x of input.bring ?? []) {
      takeOut(plan, x.cardId)
      frontOf(plan, x.projectId).cardIds.push(x.cardId)
      placedNow(plan, x.cardId, op.now, { projectId: x.projectId, ...(x.ready ? { ready: readyOf(op, x.ready) } : {}) })
    }
    for (const x of input.park ?? []) {
      takeOut(plan, x.cardId)
      if (x.until) plan.dated.push({ cardId: x.cardId, until: x.until, why: why(x.why) })
      else plan.shelf.push({ cardId: x.cardId, why: why(x.why) })
      placedNow(plan, x.cardId, op.now)
    }
    for (const x of input.order ?? []) {
      const front = frontOf(plan, x.projectId)
      const first = [...new Set(x.cardIds)].filter((id) => front.cardIds.includes(id))
      front.cardIds = [...first, ...front.cardIds.filter((id) => !first.includes(id))]
    }
    const problems = judged(op) ? checkPlan(deps, op.world(), plan, new Set(touched)) : []
    if (problems.length) throw new PlanRefused(problems)
    activate(op, plan, touched)
    for (const { id } of ordered) (plan.was!.cards[id] ??= {})['ordered'] = [true, null]
    if (ordered.length) deps.db.flow.savePlan(plan)
    for (const id of [...touched, ...(input.free ?? [])]) unstall(op, id)
    op.event = { what: 'plan_adjusted', data: { planId: plan.id } }
    return plan
  })
}

// A person's choice: `up` is worked now, in `down`'s place when one is named.
export function swapFronts(deps: FlowDeps, actor: Actor, input: { boardId: string; up: string; down?: string }, now = Date.now()): PlanResult {
  return planOp(deps, actor, input.boardId, now, (op) => {
    onlyAdmin(op)
    assertPlanning(op.board)
    const plan = nextOf(op, L('core.flow.plan.swapped'))
    const up = frontOf(plan, input.up)
    const down = input.down ? frontOf(plan, input.down) : undefined
    up.level = 'now'
    if (down) {
      down.level = 'next'
      const [i, j] = [plan.fronts.indexOf(up), plan.fronts.indexOf(down)]
      plan.fronts[i] = down
      plan.fronts[j] = up
    }
    const touched = [...up.cardIds, ...(down?.cardIds ?? [])]
    for (const id of touched) placedNow(plan, id, op.now)
    activate(op, plan, touched)
    op.event = { what: 'plan_swapped', data: { planId: plan.id } }
    return plan
  })
}

// ---------- the switch ----------

const YES_FOR = 14 * 86_400_000
// The board's rules version goes up only when what agents are told changes: turning on, off, or a change while on.
export function setFocus(deps: FlowDeps, actor: Actor, input: { boardId: string; mode: FlowFocus['mode']; planner?: string | null; out?: string[]; first?: string[] }, now = Date.now()): OpResult {
  return runOp(deps, actor, { boardId: input.boardId }, now, (op) => {
    onlyAdmin(op)
    const b = op.board
    const planner = input.planner === undefined ? b.focus?.planner : (input.planner ?? undefined)
    const agent = planner ? deps.db.agent(planner) : undefined
    if (input.planner && !(agent && isTeam(agent))) throw new UserError(L('core.flow.plan.notYours'))
    const first = input.first?.filter((id) => b.stages.some((s) => s.id === id)) ?? b.focus?.first
    const focus: FlowFocus = { ...b.focus, mode: input.mode, out: input.out ?? b.focus?.out ?? [], ...(first ? { first } : {}) }
    // A person says yes to each plan of the first two weeks; after that a valid one holds by itself.
    if (focus.mode === 'on') focus.autoFrom ??= op.now + YES_FOR
    if (planner) focus.planner = planner
    else delete focus.planner
    if (same(b.focus, focus)) return
    const was = focusOn(b)
    b.focus = focus
    if (was || focus.mode === 'on') b.version++
    deps.db.flow.saveBoard(b)
    op.touch()
    if (!was) applyActive(op)
    op.event = { what: 'focus_set', data: { mode: focus.mode } }
  }, { role: 'none' })
}

// ---------- cleaning up ----------

// What would be lost from sight with a card that repeats another, as comments on the one that stays.
function merged(deps: FlowDeps, card: FlowCard): string[] {
  const { db } = deps
  const all = [
    L('core.flow.plan.merged', { card: oneLine(card.title, MAX_CARD_TITLE) }),
    card.description ?? '',
    ...db.flow.notes({ cardId: card.id }).map((n) => n.text),
    ...db.flow.steps(card.id).filter((s) => !s.doneAt).map((s) => `- ${s.title}`)
  ].filter(Boolean).join('\n\n')
  const out: string[] = []
  for (let i = 0; i < all.length; i += MAX_CARD_NOTE) out.push(all.slice(i, i + MAX_CARD_NOTE))
  return out.filter((x) => x.trim())
}

// A person's yes to what the plan suggests archiving or joining. Brought back with unarchive.
export function cleanUp(deps: FlowDeps, actor: Actor, input: { boardId: string; planId: string; cardIds: string[] }, now = Date.now()): OpResult[] {
  const board = deps.db.flow.board(input.boardId)
  const plan = deps.db.flow.plan(input.planId)
  if (!board || !plan || plan.boardId !== board.id || plan.state === 'old') throw new UserError(L('core.flow.plan.gone'))
  if (!runs(deps, board, actor)) throw denied(personRole(deps.db, board, actor.id), actor)
  const open = (id: string | undefined): FlowCard | undefined => {
    const c = id ? deps.db.flow.card(id) : undefined
    return c && c.boardId === board.id && !c.archivedAt ? c : undefined
  }
  const out: OpResult[] = []
  for (const item of plan.cleanUp) {
    const card = input.cardIds.includes(item.cardId) ? open(item.cardId) : undefined
    // Nothing to join it to: it stays.
    if (!card || (item.kind === 'merge' && !open(item.into))) continue
    deps.db.tx(() => {
      if (item.kind === 'merge') for (const said of merged(deps, card)) out.push(addComment(deps, actor, { cardId: item.into!, text: said }, now))
      out.push(archiveCard(deps, actor, { cardId: card.id, archived: true }, now))
    })
  }
  return out
}
