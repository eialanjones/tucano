// What the agents' board tools share: who calls, which board and card are meant, who is named, and running ops so that
// one call either does all it says or nothing.
import { UserError } from '../../shared/errors'
import { canEdit, canSee, inPlan, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam } from '../../shared/types'
import type { CoreEvent } from '../../shared/rpc'
import type { Docs } from '../docs'
import type { OpResult } from './ops-base'
import { agentRole, loadWorld, openToReaders, personRole, roleOf, withCard, type Actor, type FlowDeps } from './world'
import { fence, findCard, labelIn, one, sightOf } from './words-sight'

export interface ToolCtx {
  deps: FlowDeps
  actor: Actor
  docs?: Docs
  now: number
  here?: (card: FlowCard) => boolean // whether a card taken now is worked on in this very reply; unset: it is
  reads?: true // work nobody asked for: nothing is written
}
export interface ToolReply {
  reply: string
  error?: true
  effects: OpResult[] // what was really done, for the engine
}

// Anywhere else, only its own session goes on with it: the app starts it where it belongs.
export const startedHere = (ctx: ToolCtx, card: FlowCard): boolean => !ctx.here || ctx.actor.session === card.id || ctx.here(card)

export const fail = (message: string): never => {
  throw new UserError(message)
}

export const same = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

// Ops run on `deps` given here; each result goes through `did`. All of them commit together, and only then is it said on
// the app's events: a refusal halfway leaves nothing done.
export function runTool(ctx: ToolCtx, fn: (deps: FlowDeps, did: (r: OpResult) => OpResult) => string): ToolReply {
  const events: CoreEvent[] = []
  const effects: OpResult[] = []
  const deps: FlowDeps = { ...ctx.deps, emit: (e) => void events.push(e) }
  let reply: string
  try {
    reply = ctx.deps.db.tx(() => fn(deps, (r) => (effects.push(r), r)))
  } catch (e) {
    if (!(e instanceof UserError)) throw e
    return { reply: e.message, error: true, effects: [] }
  }
  for (const e of events) ctx.deps.emit(e)
  return { reply, effects }
}

// ---------- which board, which card ----------

// The boards this actor may use: those it sees and the one of the card this conversation works on.
export function boardsFor(ctx: ToolCtx): FlowBoard[] {
  const { db } = ctx.deps
  const who = ctx.actor
  const session = who.session ? db.flow.card(who.session)?.boardId : undefined
  // Someone out of the team gets no reading, but the agent may still suggest on a board it works on.
  return db.flow.boards().filter((b) => b.id === session || canSee(who.outside ? agentRole(db, b, who.id) : roleOf(db, b, who)))
}

// Whether the plan's rules hold for this agent somewhere: then it is offered what they take.
export const planned = (ctx: ToolCtx): boolean => boardsFor(ctx).some((b) => inPlan(b, {}, ctx.actor.id))

export function boardFor(ctx: ToolCtx, named?: unknown): FlowBoard {
  const all = boardsFor(ctx)
  if (typeof named === 'string' && named.trim()) {
    const byName = all.filter((b) => same(b.name) === same(named))
    // Two may have one name, made by people who don't see each other's: picking one would write on the wrong board.
    if (byName.length > 1) return all.find((b) => b.id === named) ?? fail(L('core.flow.board.severalNamed', { what: 'quadro', name: one(named, 60) }))
    const found = byName[0] ?? all.find((b) => b.id === named)
    if (found) return found
    const names = all.filter((b) => openToReaders(ctx.deps.db, b, ctx.actor)).map((b) => one(b.name, 60))
    return fail(L('core.flow.tools.noSuchBoard', { name: one(named, 60), names: names.join(', ') || L('core.flow.tools.notListed') }))
  }
  const session = ctx.actor.session ? ctx.deps.db.flow.card(ctx.actor.session)?.boardId : undefined
  return all.find((b) => b.id === session) ?? all[0] ?? fail(L('core.flow.tools.noBoard'))
}

export const worldOf = (ctx: ToolCtx, board: FlowBoard): FlowWorld => loadWorld(ctx.deps.db, board, ctx.deps.settings(), ctx.now)

export interface Found { board: FlowBoard; world: FlowWorld; card: FlowCard }

// A card by its code, id or exact title, on any board of `boardsFor`. A board it is only on by its session, it doesn't
// see: there only the session's card is found.
export function cardFor(ctx: ToolCtx, ref: unknown): Found {
  const found: Found[] = []
  let refusal: string | undefined
  const { db } = ctx.deps
  const who = ctx.actor
  for (const board of boardsFor(ctx)) {
    const world = worldOf(ctx, board)
    const seen = canSee(who.outside ? agentRole(db, board, who.id) : roleOf(db, board, who))
    const hit = findCard(db, who, seen ? world : { ...world, cards: world.cards.filter((c) => c.id === who.session) }, ref)
    if (hit.card && (seen || hit.card.id === who.session)) found.push({ board, world: withCard(db, world, hit.card), card: hit.card })
    // "Several match" says more than "not found" on another board.
    else if (!hit.card && (!refusal || hit.reply.includes('<<<TAREFA'))) refusal = hit.reply
  }
  if (found.length === 1) return found[0]!
  if (!found.length) return fail(refusal ?? (boardsFor(ctx).length ? L('core.flow.words.cardNotFound', { ref: one(String(ref), 80) }) : L('core.flow.tools.noBoard')))
  const options = found.slice(0, 8).map((f) => `- ${labelIn(sightOf(ctx.deps.db, ctx.actor, f.world), f.card)}`)
  return fail(`${L('core.flow.words.cardAmbiguous', { n: found.length })}\n${fence(options)}`)
}

// ---------- who is named ----------

// A person or agent on the board, by name or @handle ("eu": the agent itself).
export function workerFor(ctx: ToolCtx, board: FlowBoard, ref: unknown): string {
  const { db } = ctx.deps
  const said = typeof ref === 'string' ? same(ref.replace(/^\s*@/, '')) : ''
  if (said === 'eu' || said === 'me') return ctx.actor.id
  const all = [
    ...db.agents().filter((a) => isTeam(a) && canEdit(agentRole(db, board, a.id))).map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
    ...db.people().filter((p) => canEdit(personRole(db, board, p.id))).map((p) => ({ id: p.id, name: p.name, handle: '' }))
  ]
  const hits = all.filter((x) => x.id === ref || (x.handle && same(x.handle) === said) || same(x.name) === said)
  if (hits.length === 1) return hits[0]!.id
  const names = openToReaders(db, board, ctx.actor) ? (hits.length ? hits : all).map((x) => (x.handle ? `${one(x.name, 40)} (@${one(x.handle, 40)})` : one(x.name, 40))).join(', ') : L('core.flow.tools.notListed')
  const name = one(typeof ref === 'string' ? ref : String(ref), 60)
  return fail(hits.length ? L('core.flow.tools.whichOne', { name, names }) : L('core.flow.tools.notOnBoard', { name, names }))
}

// ---------- arguments ----------

// An argument nobody reads would look done: it is refused by name.
export function onlyArgs(args: Record<string, unknown>, allowed: string[], where = ''): void {
  const unknown = Object.keys(args).filter((k) => !allowed.includes(k))
  if (unknown.length) fail(L('core.flow.tools.unknownArgs', { args: unknown.map((k) => one(where + k, 40)).join(', '), allowed: allowed.join(', ') }))
}

export function textArg(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  return typeof v === 'string' ? v : fail(L('core.flow.tools.wantsText', { arg: key }))
}
export const needText = (args: Record<string, unknown>, key: string): string => textArg(args, key)?.trim() || fail(L('core.flow.tools.missing', { arg: key }))

export function boolArg(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key]
  if (v === undefined) return undefined
  if (v === null || v === false || v === 'false') return false
  return v === true || v === 'true' ? true : fail(L('core.flow.tools.wantsBool', { arg: key }))
}

// A list; one text alone counts as a list of one.
export function listArg(args: Record<string, unknown>, key: string): unknown[] | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string') return v.trim() ? [v] : []
  return Array.isArray(v) ? v : fail(L('core.flow.tools.wantsList', { arg: key }))
}
export const textList = (args: Record<string, unknown>, key: string): string[] | undefined =>
  listArg(args, key)?.map((x) => (typeof x === 'string' && x.trim() ? x : fail(L('core.flow.tools.wantsList', { arg: key }))))

export const objectArg = (v: unknown, key: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(L('core.flow.tools.wantsObject', { arg: key }))
