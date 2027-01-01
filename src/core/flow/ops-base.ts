// What every change to a card goes through: who may, one transaction, one line of history, one event after the commit,
// and what it did to the agents' work (src/core/flow/ops-*.ts). The pieces the ops share are here too.
import { randomUUID } from 'node:crypto'
import { UserError } from '../../shared/errors'
import { canEdit, cardWaits, isSettled, leadsTo, openBefore, stepsOf, stepWaits, workerOf, type Block, type FlowWorld, type MoveBlock } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowGiven, FlowRole, FlowStep, FlowWork } from '../../shared/flow/types'
import { L, locale } from '../../shared/lang'
import { cleanTaskText } from '../task-tools'
import { askedWords, blockWords, cardLabel, moveBlockWords, nameOf as wordsNameOf, sightOf } from './words-sight'
import { settled } from './with-you'
import { agentRole, loadWorld, openToReaders, personRole, roleOf, type Actor, type FlowDeps } from './world'

export const MAX_RESULT = 8_000
export const MAX_REASON = 2_000
export const GAP = 60_000 // between two cards' places, like shared/cards.ts

// What the engine has to do after a change. `stopped` never holds the acting agent's own session: cancelling it would
// cut the very reply that made the change.
export interface OpResult {
  card?: FlowCard
  stopped: FlowWork[]
  freed: FlowCard[] // nothing comes before them or holds all their steps any more
  started?: { cardId: string; agentId: string } // an agent took it: it starts in this reply
  resume?: { cardId: string; agentId: string } // a person answered or finished: wake the lead
  noLead?: string // sent back with nobody to have it: tell the board's admin
  similar?: FlowCard // not created: an open card seems to be the same
  openSteps?: number // a person finished a card with steps left
  waitingOk?: true // not moved: the person who asked has to say ok first
  suggested?: true
  okWithdrawn?: true // taken back from the person who had to say ok
  changed?: string[] // what an edit really changed, by the card's own keys
  unlinked?: string[] // back on the board, it no longer waits for these cards: each would have waited for the other
  missing?: string[] // moved by a person: fields the stage it left asks for and that are empty
  full?: true // moved by a person into a stage that already had all it takes
  event?: { id: string; what: string; data?: Record<string, unknown> } // the line of history it wrote; none when nothing changed
}

export interface Op {
  deps: FlowDeps
  actor: Actor
  now: number
  board: FlowBoard
  out: OpResult
  event?: { what: string; cardId?: string; projectId?: string; data?: Record<string, unknown> }
  world: () => FlowWorld
  card: (id: string) => FlowCard // read now, never a copy from before a write
  saveCard: (c: FlowCard) => void
  saveStep: (s: FlowStep) => void
  touch: () => void // after any other write
  published?: string // the publishing step a move made (scope.ts)
  asWas?: true // a card put back as it was (undoMove): who gave it is written as it comes, not worked out
}

interface Who { boardId?: string; cardId?: string }
interface Opts {
  role?: 'edit' | 'admin' | 'none' // 'none': the op checks by itself
  outside?: boolean // someone from out of the team may cause it: comment, progress, a suggestion
  archived?: boolean // it works on archived cards too
}

export const gone = (): UserError => new UserError(L('core.flow.ops.cardGone'))
const boardGone = (): UserError => new UserError(L('core.flow.ops.boardGone'))

const held = (w: FlowWorld): Set<string> => new Set(w.cards.filter((c) => !isSettled(w.board, c) && (openBefore(w, c).length || cardWaits(w, c))).map((c) => c.id))

export function denied(role: FlowRole, actor: Actor): UserError {
  if (actor.kind === 'person') return new UserError(role === 'none' ? L('core.flow.ops.personNoAccess') : role === 'view' ? L('core.flow.ops.personOnlyViews') : L('core.flow.ops.personNotAdmin'))
  return new UserError(role === 'none' ? L('core.flow.ops.agentNoAccess') : role === 'view' ? L('core.flow.ops.agentOnlyViews') : L('core.flow.ops.agentNotAdmin'))
}

// Who gave a card or a step to the person who has it now: worked out here because one gets it by many roads (given,
// written, a stage it arrives at). From someone else, they are told (needs.ts); what they take themselves tells nothing.
// `was`: the row as saved. The one being written may be a copy from before, so its own mark says nothing.
// `back`: it was finished and is open again, which gives it once more to the same person.
function handed(op: Op, holder: string | undefined, was: { holder: string | undefined; given?: FlowGiven | undefined }, back: boolean): { given?: FlowGiven } {
  const same = holder === was.holder
  const { id, app } = op.actor
  if ((!same || back) && holder && (app || holder !== id) && op.deps.db.person(holder)) return { given: { by: app ? 'app' : id, at: op.now } }
  return same && was.given ? { given: was.given } : {}
}
// A step with no name is the lead's to do: written, reopened or left without its name by someone else, it was given to them.
function handedStep(op: Op, s: FlowStep, was: FlowStep | undefined): { given?: FlowGiven } {
  const back = !op.asWas && !!was?.doneAt && !s.doneAt
  if (s.who) return handed(op, s.who, { holder: was?.who, given: was?.given }, back)
  const kept = was && !was.who && was.given ? { given: was.given } : {}
  if (s.doneAt || (was && !was.who && !back)) return kept
  const lead = op.deps.db.flow.card(s.cardId)?.lead
  const { given } = handed(op, lead, { holder: undefined }, back)
  return given && lead ? { given: { ...given, to: lead } } : kept
}

// A card a person took while it had nobody stays on their list (needs.ts), whichever road it came by. Gone with its lead.
function taken(op: Op, lead: string | undefined, was: FlowCard | undefined): Pick<FlowCard, 'took'> {
  if (!lead || !was) return {}
  if (lead === was.lead) return was.took ? { took: was.took } : {}
  const { id, kind, app } = op.actor
  return kind === 'person' && !app && lead === id && !was.lead && was.noLead ? { took: { at: op.now, noLead: was.noLead } } : {}
}

export function runOp(deps: FlowDeps, actor: Actor, at: Who, now: number, fn: (op: Op) => void, opts: Opts = {}): OpResult {
  const { db } = deps
  const card = at.cardId ? db.flow.card(at.cardId) : undefined
  if (at.cardId && !card) throw gone()
  const board = db.flow.board(card?.boardId ?? at.boardId ?? '')
  if (!board || board.archivedAt) throw boardGone()
  const need = opts.role ?? 'edit'
  if (actor.kind === 'agent' && actor.outside) {
    // Only what the op allows, and on a card only where this agent already has a session.
    if (!opts.outside || (card && !db.flow.works(card.id).some((x) => x.agentId === actor.id))) throw new UserError(L('core.flow.ops.outsideOnly'))
    if (card && !canEdit(agentRole(db, board, actor.id))) throw denied(agentRole(db, board, actor.id), actor)
  } else if (need !== 'none') {
    const role = roleOf(db, board, actor, card?.id)
    if (need === 'admin' ? role !== 'admin' : !canEdit(role)) throw denied(role, actor)
  }

  const kept = deps.read?.world
  let world: FlowWorld | undefined = kept?.board.id === board.id && kept.at === now ? kept : undefined
  // Given back only if the whole op goes through.
  if (deps.read) deps.read.world = undefined
  const out: OpResult = { stopped: [], freed: [] }
  const op: Op = {
    deps, actor, now, board, out,
    world: () => (world ??= loadWorld(db, board, deps.settings(), now)),
    card: (id) => {
      const c = db.flow.card(id)
      if (!c || c.boardId !== board.id) throw gone()
      return c
    },
    // Many are written at once: the world read is patched, not read again. A new object, so the rules index it anew.
    saveCard: (card) => {
      const { given, took, ...rest } = card
      const was = db.flow.card(card.id)
      const c: FlowCard = { ...rest, ...(op.asWas ? { ...(given ? { given } : {}), ...(took ? { took } : {}) } : { ...handed(op, card.lead, { holder: was?.lead, given: was?.given }, !!was?.doneAt && !card.doneAt), ...taken(op, card.lead, was) }) }
      db.flow.saveCard(c)
      const saved = db.flow.card(c.id)!
      const had = world?.cards.some((x) => x.id === c.id)
      // One that comes back to the board brings steps that weren't read.
      world = world && !saved.archivedAt && (had || !saved.doneAt) && (had || !db.flow.steps(c.id).length) ? { ...world, cards: had ? world.cards.map((x) => (x.id === c.id ? saved : x)) : [...world.cards, saved] } : undefined
    },
    saveStep: ({ given: _g, fell, ...s }) => {
      const was = db.flow.step(s.id)
      const step: FlowStep = { ...s, ...(fell && was?.who === s.who ? { fell } : {}), ...handedStep(op, s, was) }
      db.flow.saveStep(step)
      const had = world?.steps.some((x) => x.id === s.id)
      world = world && world.cards.some((x) => x.id === s.cardId) ? { ...world, steps: had ? world.steps.map((x) => (x.id === s.id ? step : x)) : [...world.steps, step] } : undefined
    },
    touch: () => void (world = undefined)
  }
  db.tx(() => {
    // An archived card, or one finished too long ago to be on the board, is restored before anything else.
    // Only a person restores it: an agent isn't told to.
    if (card && !opts.archived && !op.world().cards.some((c) => c.id === card.id)) throw new UserError(actor.kind === 'agent' ? L('core.flow.ops.cardAway') : card.archivedAt || !card.doneAt ? L('core.flow.ops.cardArchived') : L('core.flow.ops.cardLongDone', { date: new Date(card.doneAt).toISOString().slice(0, 10) }))
    const before = held(op.world())
    fn(op)
    if (!op.event) return
    const w = op.world()
    const after = held(w)
    out.freed = w.cards.filter((c) => before.has(c.id) && !after.has(c.id) && !isSettled(w.board, c))
    const id = randomUUID()
    db.flow.saveEvent({ id, boardId: board.id, at: now, by: actor.id, ...op.event })
    out.event = { id, what: op.event.what, ...(op.event.data ? { data: op.event.data } : {}) }
  })
  if (deps.read) deps.read.world = world
  if (!op.event) return out
  deps.emit({ type: 'flow', boardId: board.id })
  if (out.card) out.card = db.flow.card(out.card.id)
  return out
}

// ---------- reading what people and agents send ----------

// Over the limit it is refused, never cut: half a text would be saved as if it were all of it.
export function fits(s: string, max: number): string {
  if (s.length > max) throw new UserError(L('core.flow.ops.tooLong', { start: s.slice(0, 40).replace(/\s+/g, ' '), size: s.length, max }))
  return s
}
export const text = (v: unknown, max: number): string => fits(cleanTaskText(v, Infinity), max)
export const oneLine = (v: unknown, max: number): string => fits(cleanTaskText(v, Infinity).replace(/\s+/g, ' '), max)
export function need(v: string, message: string): string {
  if (!v) throw new UserError(message)
  return v
}
export function timeOf(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new UserError(L('core.flow.ops.badDate'))
  assertYear(new Date(v).getFullYear())
  return v
}
// Further than this no one means it, and far enough it is no date at all: every text that says it would break.
export function assertYear(year: number): void {
  if (!(year >= 2000 && year <= 2100)) throw new UserError(L('core.flow.ops.dateRange'))
}
// Two people on one text: the later one doesn't write over what it never saw. `base`: the text when the edit began; unset:
// not checked. The same words twice are no quarrel.
export function assertBase(base: string | undefined, saved: string | undefined, next: string | null): void {
  if (base !== undefined && base !== (saved ?? '') && cleanTaskText(next, Infinity) !== (saved ?? '')) throw new UserError(L('core.flow.ops.textChanged'))
}

export const listOf = (names: string[]): string => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names)
export function pick<T extends { id: string; name: string }>(all: T[], id: string, message: (valid: string) => string): T {
  const found = all.find((x) => x.id === id)
  if (!found) throw new UserError(message(all.length ? listOf(all.map((x) => x.name)) : L('core.flow.ops.none')))
  return found
}

// What each card waits for, by link or by a step still holding: card waits have no clock, so a circle would never end.
export function waitGraph(w: FlowWorld): { id: string; after: string[] }[] {
  const cardOf = new Map(w.steps.map((s) => [s.id, s.cardId]))
  return w.cards.map((c) => {
    const waits = stepsOf(w, c.id).flatMap((s) => (!s.doneAt && s.wait?.kind === 'task' && s.wait.about && stepWaits(w, s) ? [cardOf.get(s.wait.about) ?? s.wait.about] : []))
    return { id: c.id, after: [...c.after, ...waits.filter((id) => id !== c.id)] }
  })
}

// Back among the open ones, a card can close a circle with what was linked while it was away: its own links and waits
// that lead back to it go, and are told.
export function openCircles(op: Op, cardId: string): void {
  const gone = new Set<string>()
  const back = (id: string): boolean => id !== cardId && leadsTo(waitGraph(op.world()), id, cardId)
  for (const id of op.card(cardId).after.filter(back)) {
    const c = op.card(cardId)
    op.saveCard({ ...c, after: c.after.filter((x) => x !== id) })
    gone.add(id)
  }
  for (const s of stepsOf(op.world(), cardId)) {
    if (s.doneAt || s.wait?.kind !== 'task' || !s.wait.about) continue
    const other = op.deps.db.flow.step(s.wait.about)?.cardId ?? s.wait.about
    if (!back(other)) continue
    const { wait: _w, ...rest } = s
    op.saveStep(rest)
    gone.add(other)
  }
  if (gone.size) op.out.unlinked = [...gone]
}

// ---------- names, as far as the readers may know them ----------

export const mayName = (op: Op, c: FlowCard): boolean => sightOf(op.deps.db, op.actor, op.world()).card(c)
export const cardName = (op: Op, c: FlowCard): string => cardLabel(op.deps.db, op.actor, op.world(), c)
export const nameOf = (op: Op, id: string): string => (openToReaders(op.deps.db, op.board, op.actor) ? wordsNameOf(op.deps.db, op.actor, id) : L('core.flow.ops.someone'))

// ---------- who is on the board ----------

export const isAgentId = (op: Op, id: string): boolean => op.world().isAgent(id)
export const worksOnBoard = (op: Op, id: string): boolean => {
  const { db } = op.deps
  return canEdit(isAgentId(op, id) ? agentRole(db, op.board, id) : personRole(db, op.board, id))
}
// No one who isn't on the board gets a card or a step.
export function assertWorker(op: Op, id: unknown): string {
  if (typeof id === 'string' && worksOnBoard(op, id)) return id
  const { db } = op.deps
  const all = [...db.people(), ...db.agents()].filter((x) => worksOnBoard(op, x.id)).map((x) => x.name)
  throw new UserError(openToReaders(db, op.board, op.actor) ? L('core.flow.ops.notOnBoard', { names: all.length ? listOf(all) : L('core.flow.ops.none') }) : L('core.flow.ops.notOnBoardShort'))
}

// The person the change comes from: an agent stands for who it works for.
export const behind = (op: Op): string => (op.actor.kind === 'person' ? op.actor.id : (op.actor.for ?? op.deps.db.ownerId()))
// Asked by one and changed by another: the agent then works with the team's access only. Nothing takes the mark off.
export function markShared(op: Op, c: FlowCard): void {
  // What is written from the session of a shared card, or from work that one handed on, carries the mark with it.
  const from = op.actor.session ? op.deps.db.flow.card(op.actor.session) : undefined
  if (op.actor.outside || op.actor.shared || behind(op) !== c.askedBy || op.actor.also?.some((id) => id !== c.askedBy) || from?.shared) c.shared = true
}

// ---------- the agents' sessions ----------

export const openWorksOf = (op: Op, cardId: string): FlowWork[] => op.deps.db.flow.works(cardId).filter((x) => x.state !== 'ended')
export function endWork(op: Op, work: FlowWork): void {
  op.deps.db.flow.saveWork({ ...work, state: 'ended', endedAt: op.now, ...(work.agentId !== op.actor.id ? { cut: op.now } : {}) })
  if (work.agentId !== op.actor.id) op.out.stopped.push(work)
  op.touch()
}

// Who did a step is remembered on the card before the step or that mark on it goes: it can't check the card later.
export function credit(op: Op, c: FlowCard, steps: FlowStep[]): void {
  const did = [...new Set([...c.did, ...steps.flatMap((s) => workerOf(op.world(), s) ?? [])])]
  if (did.length === c.did.length) return
  c.did = did
  op.saveCard({ ...op.card(c.id), did })
}

// What a person is deciding on doesn't change under them by an agent's hand: it takes the card back first.
export function assertNotAsked(op: Op, c: FlowCard): void {
  if (op.actor.kind !== 'agent' || c.you?.for !== 'ok') return
  throw new UserError(askedWords(op.deps.db, op.actor, op.world(), c))
}

// ---------- after any change of a card or its steps ----------

// "It is with you", worked out again (with-you.ts).
export function settle(op: Op, cardId: string): void {
  const c = op.card(cardId)
  const next = settled(op.world(), c)
  if (next !== c) op.saveCard(next)
}

export const lastPosition = (op: Op, stageId: string, except?: string): number => {
  const all = op.world().cards.filter((c) => c.stageId === stageId && c.id !== except).map((c) => c.position)
  return all.length ? Math.max(...all) + GAP : op.now
}

// ---------- why not, in words ----------

export const blockText = (op: Op, c: FlowCard, b: Block): string => blockWords(op.deps.db, op.actor, op.world(), b, c)
export const moveBlockText = (op: Op, c: FlowCard, b: MoveBlock): string => moveBlockWords(op.deps.db, op.actor, op.world(), b, c)
