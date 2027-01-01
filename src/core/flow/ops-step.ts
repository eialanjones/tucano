// A card's steps, its checklist: written, given, finished, and what each one waits on.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../shared/cards'
import { parseClock, WAIT_MAX_ROUNDS } from '../../shared/board-work'
import { UserError } from '../../shared/errors'
import { doerOf, hasStarted, inPlan, isSettled, leadOf, leadsTo, openHere, stageIndex, stepsNow, stepsOf } from '../../shared/flow/rules'
import type { FlowCard, FlowStep, FlowWait } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { TrainPr } from '../../shared/types'
import { MAX_ABOUT, normAbout } from '../board-wait'
import { assertBase, assertNotAsked, assertWorker, credit, isAgentId, markShared, MAX_REASON, MAX_RESULT, need, oneLine, pick, runOp, settle, text, timeOf, waitGraph, type Op, type OpResult } from './ops-base'
import { citedIn, endsWithRelease, stillForRelease, unique } from './changes'
import { writeNote } from './ops-talk'
import { personRole, type Actor, type FlowDeps } from './world'

export interface StepInput {
  title: string
  notes?: string
  who?: string
  stageId?: string
  dueAt?: number
  ok?: boolean
}

const stageId = (op: Op, id: string): string => pick(op.board.stages, id, (valid) => L('core.flow.ops.noSuchStage', { valid })).id

// Asked by a person outside this card's own session: that is an order about its steps. Answering the agent's question in
// the session of the card itself is not.
const askedFor = (actor: Actor, card: FlowCard): boolean => !!actor.asked && actor.session !== card.id

// Unless the board splits work, an agent keeps the steps: it gives one to a person, never to another agent.
function stepOwner(op: Op, who: string): string {
  const id = assertWorker(op, who)
  if (op.actor.kind === 'agent' && !op.board.multi && id !== op.actor.id && isAgentId(op, id)) throw new UserError(L('core.flow.ops.noSplit'))
  return id
}

export function addStepsInner(op: Op, cardId: string, steps: StepInput[]): string[] {
  const had = op.deps.db.flow.steps(cardId)
  if (op.actor.kind === 'agent' && had.filter((s) => !s.doneAt).length + steps.length > MAX_CARD_TASKS) throw new UserError(L('core.flow.ops.tooManySteps', { max: MAX_CARD_TASKS }))
  let position = Math.max(0, ...had.map((s) => s.position))
  const ids: string[] = []
  for (const input of steps) {
    const title = need(oneLine(input.title, MAX_CARD_TITLE), L('core.flow.ops.nameTheStep'))
    const notes = text(input.notes, MAX_CARD_TEXT)
    const due = timeOf(input.dueAt)
    const id = randomUUID()
    ids.push(id)
    op.saveStep({
      id, cardId, title, position: ++position, createdAt: op.now,
      ...(notes ? { notes } : {}),
      ...(input.who ? { who: stepOwner(op, input.who) } : {}),
      ...(input.stageId ? { stageId: stageId(op, input.stageId) } : {}),
      ...(due !== undefined ? { dueAt: due } : {}),
      ...(input.ok ? { ok: true as const } : {})
    })
  }
  return ids
}

// The steps asked about, all of one card, checked before any changes.
function stepsGiven(deps: FlowDeps, ids: string[]): { cardId: string; ids: string[] } {
  const all = [...new Set(ids)]
  const found = all.map((id) => deps.db.flow.step(id))
  const cardId = found[0]?.cardId
  if (!cardId || found.some((s) => s?.cardId !== cardId)) throw new UserError(L('core.flow.ops.stepGone'))
  return { cardId, ids: all }
}

// What an agent may not get around: a step that asks for the person's ok, or that waits for their answer.
const guarded = (s: FlowStep): boolean => !!s.ok || s.wait?.kind === 'person'

// Who may answer a step waiting for a person: that person, whoever asked for the card, or who runs the board.
function assertAnswers(op: Op, card: FlowCard, s: FlowStep): void {
  if (s.wait?.kind !== 'person') return
  const me = op.actor.id
  if (op.actor.kind !== 'person' || (me !== s.wait.about && me !== card.askedBy && personRole(op.deps.db, op.board, me) !== 'admin')) throw new UserError(L('core.flow.ops.okNotYours'))
}

// An agent changes its own steps and, on a card it leads, the ones with no name. `progress` (done, waits) only what it
// was told is its to do now (rules.ts, stepsNow); the rest (edit, remove, give) also what comes later.
function assertMine(op: Op, card: FlowCard, steps: FlowStep[], progress: boolean): void {
  if (op.actor.kind !== 'agent') return
  const w = op.world()
  if (card.suggestedBy) throw new UserError(L('core.flow.ops.blockSuggested'))
  if (isSettled(op.board, card)) throw new UserError(L('core.flow.ops.blockDone'))
  const now = new Set(stepsNow(w, card, op.actor.id).map((s) => s.id))
  const leads = leadOf(w, card) === op.actor.id
  if (steps.some((s) => !now.has(s.id) && !(!progress && leads && doerOf(w, card, s) === op.actor.id))) throw new UserError(L('core.flow.ops.stepNotYours'))
}

// Runs one step change: the card and its steps read now, the card's "with you" worked out again after it.
function onSteps(deps: FlowDeps, actor: Actor, ids: string[], now: number, what: string, fn: (op: Op, card: FlowCard, steps: FlowStep[]) => void, outside = false): OpResult {
  const at = stepsGiven(deps, ids)
  return runOp(deps, actor, { cardId: at.cardId }, now, (op) => {
    const card = op.card(at.cardId)
    fn(op, card, at.ids.map((id) => deps.db.flow.step(id)!))
    settle(op, card.id)
    op.out.card = card
    op.event = { what, cardId: card.id, data: { steps: at.ids } }
  }, { outside })
}

export function addSteps(deps: FlowDeps, actor: Actor, input: { cardId: string; steps: StepInput[] }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const card = op.card(input.cardId)
    if (!input.steps.length) throw new UserError(L('core.flow.ops.nameTheStep'))
    if (actor.kind === 'agent' && isSettled(op.board, card)) throw new UserError(L('core.flow.ops.blockDone'))
    assertNotAsked(op, card)
    // The scope closes at the start. Its first checklist is still written: a card with no step can't even wait.
    if (actor.kind === 'agent' && !askedFor(actor, card) && inPlan(op.board, card, actor.id) && hasStarted(op.world(), card) && deps.db.flow.steps(card.id).length) throw new UserError(L('core.flow.scope.closed'))
    const steps = addStepsInner(op, card.id, input.steps)
    markShared(op, card)
    op.saveCard(card)
    settle(op, card.id)
    op.out.card = card
    op.event = { what: 'steps_added', cardId: card.id, data: { steps } }
  })
}

export function editStep(deps: FlowDeps, actor: Actor, input: { stepId: string; title?: string; notes?: string; stageId?: string | null; dueAt?: number | null; ok?: boolean; base?: string }, now = Date.now()): OpResult {
  return onSteps(deps, actor, [input.stepId], now, 'step_edited', (op, card, [step]) => {
    const s = step!
    assertMine(op, card, [s], false)
    assertNotAsked(op, card)
    if (actor.kind === 'agent' && guarded(s) && (input.ok === false || (input.stageId !== undefined && (input.stageId ?? undefined) !== s.stageId))) throw new UserError(L('core.flow.ops.stepGuarded'))
    if (input.notes !== undefined) assertBase(input.base, s.notes, input.notes)
    // What the person is being asked to approve doesn't change under them.
    const reworded = (input.title !== undefined && oneLine(input.title, MAX_CARD_TITLE) !== s.title) || (input.notes !== undefined && (text(input.notes, MAX_CARD_TEXT) || undefined) !== s.notes)
    if (actor.kind === 'agent' && s.ok && s.wait?.kind === 'person' && reworded) throw new UserError(L('core.flow.ops.stepAsked'))
    const next: FlowStep = { ...s }
    if (input.title !== undefined) next.title = need(oneLine(input.title, MAX_CARD_TITLE), L('core.flow.ops.nameTheStep'))
    if (input.notes !== undefined) next.notes = text(input.notes, MAX_CARD_TEXT) || undefined
    if (input.stageId !== undefined) next.stageId = input.stageId ? stageId(op, input.stageId) : undefined
    if (input.dueAt !== undefined) next.dueAt = timeOf(input.dueAt)
    if (input.ok !== undefined) next.ok = input.ok ? true : undefined
    if (next.stageId !== s.stageId) {
      // Said to be part of a check, it would no longer count as work.
      credit(op, card, [s])
      // Moved, it must not leave a step of this card waiting for one that only comes later.
      const all = deps.db.flow.steps(card.id).map((x) => (x.id === s.id ? next : x)).filter((x) => !x.doneAt)
      for (const x of all) {
        const other = x.wait?.kind === 'task' ? all.find((y) => y.id === x.wait!.about) : undefined
        if (other && (x === next || other === next) && comesLater(op, card, x, other)) throw new UserError(L('core.flow.ops.waitLater'))
      }
    }
    op.saveStep(next)
    if (next.title !== s.title || next.notes !== s.notes) {
      markShared(op, card)
      op.saveCard(card)
    }
  })
}

export function reorderSteps(deps: FlowDeps, actor: Actor, input: { cardId: string; stepIds: string[] }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_reordered', (op, card, steps) => {
    if (card.id !== input.cardId) throw new UserError(L('core.flow.ops.stepGone'))
    if (actor.kind === 'agent' && leadOf(op.world(), card) !== actor.id) throw new UserError(L('core.flow.ops.onlyLeadOrders'))
    const given = new Set(steps.map((s) => s.id))
    const rest = op.deps.db.flow.steps(card.id).filter((s) => !given.has(s.id))
    ;[...steps, ...rest].forEach((s, i) => op.saveStep({ ...s, position: i + 1 }))
  })
}

export function removeSteps(deps: FlowDeps, actor: Actor, input: { stepIds: string[] }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_removed', (op, card, steps) => {
    assertMine(op, card, steps, false)
    if (actor.kind === 'agent' && steps.some(guarded)) throw new UserError(L('core.flow.ops.stepGuarded'))
    // The scope of a started card in the plan stays: its last step can't go, or the work would be open again.
    if (actor.kind === 'agent' && !askedFor(actor, card) && inPlan(op.board, card, actor.id) && hasStarted(op.world(), card)) {
      const gone = new Set(steps.map((s) => s.id))
      if (op.deps.db.flow.steps(card.id).every((s) => gone.has(s.id))) throw new UserError(L('core.flow.scope.keepOne'))
    }
    assertNotAsked(op, card)
    credit(op, card, steps)
    for (const s of steps) op.deps.db.flow.dropStep(s.id)
    op.touch()
    markShared(op, card)
    op.saveCard(card)
  })
}

export function setStepWho(deps: FlowDeps, actor: Actor, input: { stepIds: string[]; who: string | null }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_given', (op, card, steps) => {
    assertMine(op, card, steps, false)
    if (actor.kind === 'agent' && steps.some(guarded)) throw new UserError(L('core.flow.ops.stepGuarded'))
    const who = input.who ? stepOwner(op, input.who) : undefined
    for (const s of steps) op.saveStep({ ...s, who })
  })
}

// A person finished or answered, and the lead is an agent with something to go on with: the engine wakes it.
function wake(op: Op, card: FlowCard, hadYou: boolean): void {
  const w = op.world()
  const now = op.card(card.id)
  const lead = leadOf(w, now)
  if (lead && w.isAgent(lead) && !isSettled(op.board, now) && !now.suggestedBy && (!openHere(w, now).length || (hadYou && !now.you))) op.out.resume = { cardId: card.id, agentId: lead }
}

const closed = (op: Op, card: FlowCard, s: FlowStep, result: string): FlowStep => {
  const { wait, ...rest } = s
  // An ok given by marking it done keeps who did the work: they can't check it later.
  const agent = [s.who, card.lead].find((id) => id && isAgentId(op, id))
  const by = wait?.kind === 'person' ? (s.doneBy ?? agent ?? op.actor.id) : op.actor.id
  return { ...rest, doneAt: op.now, doneBy: by, doneIn: s.doneIn && wait?.kind === 'person' ? s.doneIn : card.stageId, ...(result ? { result } : {}) }
}

// The card is finished: what only waited for its release is done with it, by who took it there.
export function closeReleased(op: Op, card: FlowCard, by: string): void {
  for (const s of stepsOf(op.world(), card.id).filter(endsWithRelease)) op.saveStep({ ...closed(op, card, s, ''), doneBy: by })
}

export function doneSteps(deps: FlowDeps, actor: Actor, input: { stepIds: string[]; result?: string }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_done', (op, card, steps) => {
    const open = steps.filter((s) => !s.doneAt)
    if (!open.length) throw new UserError(L('core.flow.ops.alreadyDone'))
    assertMine(op, card, open, true)
    const result = text(input.result, MAX_RESULT)
    credit(op, card, open) // one handed in before and given back: whoever ends it now, that one worked on it too
    for (const s of open) {
      if (actor.kind === 'agent' && s.wait?.kind === 'person') throw new UserError(L('core.flow.ops.waitsForPerson'))
      if (actor.kind === 'person') assertAnswers(op, card, s)
      // With `ok`, an agent hands it in: it closes when the person who asked says so.
      if (actor.kind === 'agent' && s.ok) op.saveStep({ ...s, doneBy: actor.id, doneIn: card.stageId, ...(result ? { result } : {}), wait: { kind: 'person', text: L('core.flow.ops.waitsOk'), about: card.askedBy, since: op.now } })
      else op.saveStep(closed(op, card, s, result))
    }
    if (actor.kind === 'person') {
      settle(op, card.id)
      wake(op, card, card.you?.for === 'steps')
    }
  }, true)
}

export function undoneSteps(deps: FlowDeps, actor: Actor, input: { stepIds: string[] }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_reopened', (op, card, steps) => {
    if (actor.kind === 'agent') {
      if (isSettled(op.board, card)) throw new UserError(L('core.flow.ops.blockDone'))
      const leads = leadOf(op.world(), card) === actor.id
      if (steps.some((s) => !leads && s.doneBy !== actor.id)) throw new UserError(L('core.flow.ops.stepNotYours'))
      assertNotAsked(op, card)
    }
    credit(op, card, steps)
    for (const s of steps.filter((x) => x.doneAt)) {
      const { doneAt: _a, doneBy: _b, doneIn: _c, repeated: _r, ...open } = s
      op.saveStep(open)
    }
  })
}

export interface WaitInput {
  stepIds: string[]
  kind: FlowWait['kind']
  about?: string // the card or step waited for; else who or what, in a few words
  until?: string // date and time, as parseClock reads it
  text?: string
  prs?: TrainPr[] // the changes it is about, when the agent says which
}

// Whether `other` is only done in a stage the card reaches after the one where `waiting` has to be done.
function comesLater(op: Op, card: FlowCard, waiting: FlowStep, other: FlowStep): boolean {
  const at = (id?: string): number => (id ? stageIndex(op.board, id) : -1)
  return at(other.stageId) > Math.max(at(card.stageId), at(waiting.stageId))
}

// The stages changed, or the card went back: a step that waits for one of its own card that now only comes later would hold it for good.
export function dropLateWaits(op: Op, cardId?: string): string[] {
  const dropped: string[] = []
  for (const card of op.world().cards.filter((c) => (!cardId || c.id === cardId) && !isSettled(op.board, c))) {
    const open = stepsOf(op.world(), card.id).filter((s) => !s.doneAt)
    for (const s of open) {
      const other = s.wait?.kind === 'task' ? open.find((x) => x.id === s.wait!.about) : undefined
      if (!other || !comesLater(op, card, s, other)) continue
      const { wait: _w, ...rest } = s
      op.saveStep(rest)
      dropped.push(s.id)
    }
  }
  return dropped
}

// The card or step it waits for has to be open, on this board, and not waiting for this one.
function waitTarget(op: Op, card: FlowCard, mine: FlowStep[], about: string | undefined): string {
  const w = op.world()
  const step = about ? op.deps.db.flow.step(about) : undefined
  const other = about ? w.cards.find((c) => c.id === (step?.cardId ?? about)) : undefined
  if (!about || !other) throw new UserError(L('core.flow.ops.waitWhichCard'))
  if (step ? mine.some((s) => s.id === step.id) || !!step.doneAt : other.id === card.id) throw new UserError(L('core.flow.ops.waitWhichCard'))
  if (isSettled(op.board, other)) throw new UserError(L('core.flow.ops.waitAlreadyDone'))
  if (step && other.id === card.id && mine.some((m) => comesLater(op, card, m, step))) throw new UserError(L('core.flow.ops.waitLater'))
  // Steps of the same card can't end up waiting on each other either.
  for (let at = step, hops = 0; at && hops < 50; at = at.wait?.kind === 'task' && at.wait.about ? op.deps.db.flow.step(at.wait.about) : undefined, hops++)
    if (mine.some((m) => m.id === at!.id)) throw new UserError(L('core.flow.ops.waitCircle'))
  if (other.id !== card.id && leadsTo(waitGraph(w), other.id, card.id)) throw new UserError(L('core.flow.ops.waitCircle'))
  return about
}

// Naming who asked for the card as a colleague or someone outside is still a question for them.
function namesAsker(op: Op, card: FlowCard, about: string): boolean {
  const name = normAbout(op.deps.db.person(card.askedBy)?.name)
  const said = ` ${normAbout(about)} `
  return [name, name.split(' ')[0] ?? '', 'voce', 'a pessoa', 'you', 'the user'].some((n) => n.length > 1 && said.includes(` ${n} `))
}

export function waitSteps(deps: FlowDeps, actor: Actor, input: WaitInput, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_waiting', (op, card, steps) => {
    const { kind } = input
    if (kind === 'person') throw new UserError(L('core.flow.ops.askThePerson'))
    if (!['task', 'event', 'teammate', 'outside', 'decision', 'train'].includes(kind)) throw new UserError(L('core.flow.ops.waitKinds'))
    if (steps.some((s) => s.doneAt)) throw new UserError(L('core.flow.ops.alreadyDone'))
    assertMine(op, card, steps, true)
    if (actor.kind === 'agent' && steps.some((s) => s.wait?.kind === 'person')) throw new UserError(L('core.flow.ops.waitsForPerson'))
    let about: string
    let until: number | undefined
    if (kind === 'task') about = waitTarget(op, card, steps, input.about)
    else {
      // The release says itself what it waits for.
      about = oneLine(input.about, MAX_ABOUT)
      if (!about && !(kind === 'train' && oneLine(input.text, MAX_REASON))) throw new UserError(L('core.flow.ops.waitOnWhom'))
      if (actor.kind === 'agent' && (kind === 'teammate' || kind === 'outside') && namesAsker(op, card, about)) throw new UserError(L('core.flow.ops.askThePerson'))
      if (kind === 'teammate') {
        const said = normAbout(about.replace(/^@/, ''))
        const mate = deps.db.agents().find((a) => !a.archived && (a.id === about || normAbout(a.handle) === said || normAbout(a.name) === said))
        if (mate?.id === actor.id) throw new UserError(L('core.flow.ops.waitOnSelf'))
        about = mate?.id ?? about
      }
      const clock = parseClock(input.until, op.now)
      if (clock.error) throw new UserError(clock.error)
      // Nobody knows when it leaves: with no time, the sweep of the changes gives one.
      if (clock.until === undefined && kind !== 'train') throw new UserError(L('core.flow.ops.waitUntilWhen'))
      until = clock.until
    }
    const said = oneLine(input.text, MAX_REASON)
    for (const s of steps) {
      const prev = s.wait
      const words = said || (kind === 'task' ? L('core.flow.ops.waitsCard') : kind === 'teammate' ? (deps.db.agent(about)?.name ?? deps.db.person(about)?.name ?? about) : about)
      // Which changes it is about: the ones given, or those of the same wait before and what its words add. Only named in its
      // words, they are read from there each time (changes.ts): a mention isn't as sure.
      const cited = citedIn(deps.db, op.board, { kind, about, text: words })
      const named = input.prs?.length ? input.prs : cited.unresolved ? [] : cited.prs
      const release = kind === 'event' ? stillForRelease(deps.db, op.board, s, named) : undefined
      const same = !!release || (prev?.kind === kind && (kind === 'train' || normAbout(prev.about) === normAbout(about)))
      const had = release ?? (same ? prev!.prs : undefined) ?? []
      const prs = kind === 'task' ? [] : input.prs?.length ? input.prs : had.length ? unique([...had, ...named]) : []
      // A round is one time it came back and went on waiting; changing the time before it comes is not one.
      const came = same && prev!.until !== undefined && prev!.until <= op.now
      const rounds = same ? (prev!.rounds ?? 0) + (came ? 1 : 0) : 0
      if (actor.kind === 'agent' && came && rounds >= WAIT_MAX_ROUNDS) throw new UserError(L('core.flow.ops.waitedTooLong', { rounds }))
      op.saveStep({ ...s, wait: { kind: release ? 'train' : kind, text: words, ...(about ? { about } : {}), since: same ? prev!.since : op.now, ...(until !== undefined ? { until } : {}), ...(rounds ? { rounds } : {}), ...(prs.length ? { prs } : {}) } })
    }
  }, true)
}

export function unwaitSteps(deps: FlowDeps, actor: Actor, input: { stepIds: string[] }, now = Date.now()): OpResult {
  return onSteps(deps, actor, input.stepIds, now, 'steps_resumed', (op, card, steps) => {
    assertMine(op, card, steps, true)
    if (actor.kind === 'agent' && steps.some((s) => s.wait?.kind === 'person')) throw new UserError(L('core.flow.ops.waitsForPerson'))
    for (const s of steps) {
      if (actor.kind === 'person') assertAnswers(op, card, s)
      const { wait: _w, ...rest } = s
      op.saveStep(rest)
    }
  }, true)
}

// The answer of who asked to a step an agent handed in: yes closes it, no gives it back with the reason.
export function answerStep(deps: FlowDeps, actor: Actor, input: { stepId: string; ok: boolean; reason?: string }, now = Date.now()): OpResult {
  const at = stepsGiven(deps, [input.stepId])
  return runOp(deps, actor, { cardId: at.cardId }, now, (op) => {
    const card = op.card(at.cardId)
    const s = deps.db.flow.step(input.stepId)!
    if (s.wait?.kind !== 'person' || s.doneAt) throw new UserError(L('core.flow.ops.noOkAsked'))
    assertAnswers(op, card, s)
    if (input.ok) op.saveStep(closed(op, card, s, ''))
    else {
      const reason = need(text(input.reason, MAX_REASON), L('core.flow.ops.sayWhyNo'))
      credit(op, card, [s])
      const { wait: _w, doneBy: _b, doneIn: _i, ...open } = s
      op.saveStep(open)
      writeNote(op, { cardId: card.id, stepId: s.id }, reason)
    }
    settle(op, card.id)
    const w = op.world()
    const lead = leadOf(w, op.card(card.id))
    // Given back, there is work again; approved, the lead moves on once nothing else is open here.
    if (lead && w.isAgent(lead) && (!input.ok || !openHere(w, op.card(card.id)).length)) op.out.resume = { cardId: card.id, agentId: lead }
    op.out.card = card
    op.event = { what: input.ok ? 'step_ok_given' : 'step_ok_refused', cardId: card.id, data: { steps: [s.id] } }
  }, { role: 'none' })
}
