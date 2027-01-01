// What a screen reads of a board, for one person: the boards there are, one of them with every card on it, and why each
// card stands where it does. One read of the board for each answer. What this person may not see is not in it.
import { UserError } from '../../shared/errors'
import { canSee, cardWaits, doerOf, isPaused, isSettled, leadOf, openBefore, openHere, spotOf, stageOf, stepsOf, stepWaits, whyNot, withPerson, workedOn, workStage, type FlowWorld } from '../../shared/flow/rules'
import { projectSum, type SumCard } from '../../shared/flow/progress'
import type { FlowBoard, FlowCard, FlowRole, FlowStep, FlowWork } from '../../shared/flow/types'
import type { FlowAsk, FlowBoards, FlowBoardView, FlowProjectRow, FlowProjectSum, FlowRun, FlowTile, FlowWhy } from '../../shared/flow/view'
import { covers } from '../../shared/access'
import { L } from '../../shared/lang'
import { questionEnded } from '../../shared/questions'
import type { Person } from '../../shared/types'
import type { Docs } from '../docs'
import { agentOwner, type People } from '../people'
import { isAdmin } from '../policy-people'
import { stateOf, type BoardState } from './engine-state'
import type { EngineDeps } from './engine-send'
import { Names } from './view-names'
import { loadWorld, personRole } from './world'

export interface FlowApp { deps: EngineDeps; docs: Docs; people: People }

// ---------- one read ----------

export interface Seen {
  app: FlowApp
  person: Person
  board: FlowBoard
  role: Exclude<FlowRole, 'none'>
  w: FlowWorld
  names: Names
  asks: Map<string, FlowAsk[]> // by card
  live: Set<string> // the cards the board shows
  state: BoardState
  runs: Map<string, FlowRun[]>
  frees: Map<string, number>
  counts: Map<string, { notes: number; docs: number }>
  spent: Map<string, number> // tokens, by card
}

// One that isn't there and one this person can't see are told the same way.
export function boardSeen(app: FlowApp, person: Person, boardId: string | undefined, gone = L('core.flow.ops.boardGone')): { board: FlowBoard; role: Exclude<FlowRole, 'none'> } {
  const board = boardId ? app.deps.db.flow.board(boardId) : undefined
  const role = board && !board.archivedAt ? personRole(app.deps.db, board, person.id) : 'none'
  if (!board || role === 'none') throw new UserError(gone)
  return { board, role }
}

const by = <T, V>(all: T[], key: (x: T) => string, value: (x: T) => V): Map<string, V[]> => {
  const out = new Map<string, V[]>()
  for (const x of all) {
    const had = out.get(key(x))
    if (had) had.push(value(x))
    else out.set(key(x), [value(x)])
  }
  return out
}

export function readBoard(app: FlowApp, person: Person, at: ReturnType<typeof boardSeen>, now: number): Seen {
  const { db } = app.deps
  const settings = app.deps.settings()
  const w = loadWorld(db, at.board, settings, now)
  const state = stateOf(db, settings, w)
  const asks = asksOn(app, person, w)
  const runs = by(state.cards, (x) => x.cardId, ({ cardId, ...run }): FlowRun => {
    const to = run.state === 'asked' ? asks.get(cardId)?.find((a) => a.agentId === run.agentId)?.to : undefined
    return { ...run, ...(to ? { to } : {}) }
  })
  const frees = new Map<string, number>()
  for (const c of w.cards) if (!isSettled(w.board, c)) for (const id of c.after) frees.set(id, (frees.get(id) ?? 0) + 1)
  const counts = new Map(db.flow.counts(at.board.id).map((x) => [x.cardId, x]))
  return { app, person, ...at, w, names: new Names(db), asks, live: new Set(w.cards.map((c) => c.id)), state, runs, frees, counts, spent: db.flow.spent(at.board.id) }
}

// ---------- what an agent asked ----------

// The questions and approvals open on the board's cards. What was asked is only for who may answer it and for whose
// request the agent was working on: changing who asked for a card opens no question of someone else's conversation.
function asksOn(app: FlowApp, person: Person, w: FlowWorld): Map<string, FlowAsk[]> {
  const { db } = app.deps
  const works = new Map<string, FlowWork>(w.works.filter((x) => x.asked).map((x) => [x.messageId, x]))
  const out: { cardId: string; ask: FlowAsk }[] = []
  if (!works.size) return new Map()
  for (const q of db.once('flow:questions', () => db.openQuestions())) {
    const work = works.get(q.threadId ?? q.id)
    if (!work || work.agentId !== q.agentId || questionEnded(db.message(q.id)?.run)) continue
    // The same people the inbox shows it to (people.ts).
    const mine = q.confirm === 'pending' ? q.requestedBy === person.id : q.askedTo === person.id || covers(db.person(q.askedTo), person, w.at) || (w.at >= q.deadlineAt && q.requestedBy === person.id)
    const reads = mine || q.requestedBy === person.id
    out.push({ cardId: work.cardId, ask: { agentId: q.agentId, to: q.confirm === 'pending' ? q.requestedBy : q.askedTo, at: q.createdAt, kind: 'question', ...(reads ? { questionId: q.id, text: q.text } : {}), ...(mine ? { mine: true as const } : {}) } })
  }
  for (const a of db.once('flow:approvals', () => db.approvalsWaiting())) {
    const m = db.message(a.messageId)
    const work = works.get(m?.threadId ?? a.messageId)
    if (!work || work.agentId !== a.agentId) continue
    const decides = [a.account, a.requestedBy, agentOwner(db, a.agentId)?.id].map((id) => (id ? db.person(id) : undefined)).find((p) => p && app.people.canDecide(p, a))
    const mine = app.people.canDecide(person, a) && app.people.canSeeApproval(person, a)
    out.push({ cardId: work.cardId, ask: { agentId: a.agentId, to: decides?.id ?? db.ownerId(), at: a.createdAt, kind: 'approval', ...(mine ? { mine: true as const } : {}) } })
  }
  return by(out, (x) => x.cardId, (x) => x.ask)
}

// ---------- one card's front ----------

// Whether the card is with this person, and for what.
export function mineOf(w: FlowWorld, c: FlowCard, me: string, asks: FlowAsk[] | undefined): FlowTile['mine'] {
  if (isSettled(w.board, c) || c.suggestedBy) return undefined
  if (c.you?.for === 'ok' && c.you.who === me) return 'ok'
  const open = openHere(w, c)
  if (open.some((s) => s.wait?.kind === 'person' && s.wait.about === me)) return 'step_ok'
  if (asks?.some((a) => a.mine)) return 'question'
  // A subtask with nobody's name is its lead's.
  const leads = leadOf(w, c) === me && (!open.length || open.some((s) => doerOf(w, c, s) === me && !stepWaits(w, s)))
  return leads || withPerson(w, c, me) ? 'steps' : undefined
}

// Why a card nobody is on stands still, or who is about to take it.
function still(s: Seen, c: FlowCard): { run: FlowRun } | { why: FlowWhy; whyAgent?: string } {
  const { w, state } = s
  if (c.suggestedBy) return { why: { why: 'suggested' } }
  const stage = workStage(w.board, c)
  const paused = [stageOf(w.board, c.stageId), stage].find((x) => x && isPaused(x, w.at))
  if (paused) return { why: { why: 'stage_paused', until: paused.paused!.until } }
  const before = openBefore(w, c)
  if (before.length) return { why: { why: 'after', cards: before.map((x) => x.id) } }
  const next = state.ready.get(c.id)?.[0]
  if (next) return { run: state.quiet ? { agentId: next, state: 'held', why: { why: 'quiet' } } : { agentId: next, state: 'next', at: state.nextAt(next) } }
  const lead = leadOf(w, c)
  if (c.you || lead) return { why: { why: 'with_person', who: c.you?.who ?? lead! } }
  const here = stage?.people ?? []
  // A check open to all is for any agent that didn't make the card.
  const did = stage?.other ? workedOn(w, c) : undefined
  const could = (here.length ? here : stage?.other ? w.agents : []).filter((id) => w.isAgent(id))
  const agentId = could.find((id) => w.canWork(id) && !did?.has(id)) ?? could[0]
  const block = agentId && whyNot(w, c, agentId)
  // Said as a stop, with the agent to tell to go on.
  if (block && c.halt && block.why === 'stuck' && block.how) return { run: { agentId, state: 'stuck', stuck: block.how, at: c.halt.at } }
  if (block) return { why: block, whyAgent: agentId }
  return { why: { why: here.length ? 'no_agent' : 'no_lead' } }
}

// All that is open waits: the wait that ends first says it, one with no time last.
function waitsOf(w: FlowWorld, c: FlowCard): FlowTile['waits'] {
  if (!cardWaits(w, c)) return undefined
  const first = openHere(w, c).flatMap((s) => s.wait ?? []).sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity))[0]
  // What it waits for by its name, when that is on this board: "another card" alone says nothing.
  const named = first?.kind === 'task' && first.about ? (w.cards.find((x) => x.id === first.about) ?? w.steps.find((x) => x.id === first.about)) : undefined
  return first && { text: named ? `“${named.title}”` : first.text, ...(first.until !== undefined ? { until: first.until } : {}) }
}

// Only what there is: a board has hundreds of these. One the board no longer shows says nothing of what goes on.
export function tileOf(s: Seen, c: FlowCard): FlowTile {
  const { w, names, person } = s
  const { db } = s.app.deps
  const live = s.live.has(c.id)
  const steps: FlowStep[] = live ? stepsOf(w, c.id) : db.flow.steps(c.id)
  const count = live ? s.counts.get(c.id) : { notes: db.flow.notes({ cardId: c.id }).length, docs: db.flow.docs({ cardId: c.id }).length }
  const tile: FlowTile = {
    id: c.id, stageId: c.stageId, title: c.title, position: c.position, askedBy: c.askedBy, createdAt: c.createdAt, stageAt: c.stageAt, people: c.people,
    ...(c.doneAt ? { doneAt: c.doneAt } : {}),
    ...(c.archivedAt ? { archivedAt: c.archivedAt } : {}),
    ...(c.draft ? { draft: true as const } : {}),
    ...(c.suggestedBy ? { suggestedBy: c.suggestedBy } : {}),
    ...(c.typeId ? { typeId: c.typeId } : {}),
    ...(c.categoryId ? { categoryId: c.categoryId } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
    ...(c.lead ? { lead: c.lead } : {}),
    ...(c.urgent ? { urgent: true as const } : {}),
    ...(c.dueAt ? { dueAt: c.dueAt } : {}),
    ...(Object.keys(c.vals).length ? { vals: c.vals } : {}),
    ...(steps.length ? { steps: [steps.filter((x) => x.doneAt).length, steps.length] } : {}),
    ...(count?.notes ? { notes: count.notes } : {}),
    ...(count?.docs ? { docs: count.docs } : {}),
    ...(s.spent.get(c.id) ? { tokens: s.spent.get(c.id)! } : {})
  }
  names.add(c.askedBy, c.suggestedBy, c.lead, ...c.people)
  for (const f of s.board.fields) if (f.kind === 'person') names.maybe(c.vals[f.id])
  if (!live || isSettled(w.board, c)) return tile
  tile.turn = s.state.turn(c.id)
  Object.assign(tile, spotOf(w, c))

  const helpers = [...new Set(openHere(w, c).flatMap((x) => (x.who ? (doerOf(w, c, x) ?? []) : [])))].filter((id) => id !== c.lead)
  if (helpers.length) tile.helpers = helpers
  const after = openBefore(w, c).map((x) => x.id)
  if (after.length) tile.after = after
  const frees = s.frees.get(c.id)
  if (frees) tile.frees = frees
  if (c.you) tile.you = { who: c.you.who, what: c.you.what, ...(c.you.for ? { for: c.you.for } : {}), ...(c.you.to ? { to: c.you.to } : {}) }
  const mine = mineOf(w, c, person.id, s.asks.get(c.id))
  if (mine) tile.mine = mine
  const waits = waitsOf(w, c)
  if (waits) tile.waits = waits
  const runs = s.runs.get(c.id)
  if (runs) tile.runs = runs
  else {
    const found = still(s, c)
    if ('run' in found) tile.runs = [found.run]
    else Object.assign(tile, found)
  }
  names.add(...helpers, c.you?.who, tile.whyAgent, ...(tile.runs ?? []).flatMap((r) => [r.agentId, r.to, r.why && 'who' in r.why ? r.why.who : undefined]), tile.why && 'who' in tile.why ? tile.why.who : undefined)
  return tile
}

// ---------- projects ----------

// Every card a project ever had counts, the ones the board no longer shows too.
export function sumsOf(s: Seen): (projectId: string) => FlowProjectSum {
  const { w } = s
  const live = new Map(w.cards.map((c) => [c.id, c]))
  const cards = by(s.app.deps.db.flow.projectCards(s.board.id), (x) => x.projectId, (x): SumCard => {
    const c = live.get(x.id)
    const tokens = s.spent.get(x.id)
    const card = tokens ? { ...x, tokens } : x
    if (!c || x.done || x.archived) return card
    return { ...card, late: !!c.dueAt && c.dueAt < w.at, waiting: cardWaits(w, c), mine: !!mineOf(w, c, s.person.id, s.asks.get(c.id)), working: !!s.runs.get(c.id)?.some((r) => r.state === 'working') }
  })
  return (id) => projectSum(cards.get(id) ?? [])
}

function projectRows(s: Seen): FlowProjectRow[] {
  const all = s.app.deps.db.flow.projects(s.board.id)
  if (!all.length) return []
  const sum = sumsOf(s)
  return all.map(({ why: _w, doneWhen: _d, outOfScope: _o, ...p }) => (s.names.add(p.lead), { ...p, sum: sum(p.id) }))
}

// ---------- the answers ----------

export function boardView(app: FlowApp, person: Person, boardId: string, now = Date.now()): FlowBoardView {
  const s = readBoard(app, person, boardSeen(app, person, boardId), now)
  const { db } = app.deps
  const { access, ...rules } = s.board
  const { w, names, role } = s
  const since = db.flow.migratedAt()
  const tiles = w.cards.map((c) => tileOf(s, c))
  const workers = [...db.people().map((p) => p.id), ...w.agents].filter((id) => w.canWork(id))
  names.add(s.board.createdBy, ...workers, ...s.board.stages.flatMap((x) => x.people), ...(role === 'admin' ? [...Object.keys(access.people), ...Object.keys(access.agents)] : []))
  const { doing, closed, hold, braked, next, nextAt } = w.now
  return {
    at: now,
    board: { ...rules, ...(role === 'admin' ? { access } : {}) },
    role, tiles,
    projects: projectRows(s),
    agents: s.state.agents,
    now: { doing, closed, hold, braked, ...(next ? { next, nextAt } : {}) },
    ...(s.state.quiet ? { quiet: true as const } : {}),
    workers,
    away: db.flow.awayCount(s.board.id, now),
    ...(since ? { tokensSince: since } : {}),
    names: names.all()
  }
}

export function boardsView(app: FlowApp, person: Person, now = Date.now()): FlowBoards {
  const { db } = app.deps
  const boards = db.flow.boards().flatMap((b) => {
    const role = personRole(db, b, person.id)
    if (!canSee(role)) return []
    const w = loadWorld(db, b, app.deps.settings(), now)
    const asks = asksOn(app, person, w)
    const open = w.cards.filter((c) => !isSettled(b, c))
    return [{ id: b.id, name: b.name, ...(b.icon ? { icon: b.icon } : {}), role, open: open.length, withMe: open.filter((c) => mineOf(w, c, person.id, asks.get(c.id))).length }]
  })
  const archived = db.flow.archivedBoards().filter((b) => personRole(db, b, person.id) === 'admin')
  return { boards, canCreate: isAdmin(person), archived: archived.map((b) => ({ id: b.id, name: b.name, ...(b.icon ? { icon: b.icon } : {}), at: b.archivedAt! })) }
}
