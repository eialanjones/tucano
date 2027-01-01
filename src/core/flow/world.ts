// The board as the rules read it (src/shared/flow/rules.ts), who is asking, and how far they go.
import { boardNow, type NowSettings } from '../../shared/board-now'
import { canEdit, focusOn, roleOn, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowEvent, FlowRole } from '../../shared/flow/types'
import { isTeam, type Person, type Settings } from '../../shared/types'
import type { CoreEvent } from '../../shared/rpc'
import { agentsFor } from '../access-policy'
import type { Db } from '../db'

export const BROKEN_REST = 30 * 60_000 // after a reply that broke, or a message that never showed up

export interface FlowDeps {
  db: Db
  emit: (e: CoreEvent) => void
  settings: () => Settings
  // A board read by the caller and kept: the op works on it and leaves it patched; unset after it: read again.
  read?: { world?: FlowWorld | undefined }
}

export interface Actor {
  id: string
  kind: 'person' | 'agent'
  app?: true // the app itself, in the name of its owner: what it gives them is no doing of theirs
  // The rest is an agent's.
  for?: string // the person it works for; unset: a routine of the team's, which works for the app's owner
  session?: string // the card this conversation is the work of
  readers?: string[] // who reads this conversation; unset: only the person it works for
  outside?: boolean // woken by someone out of the team (a customer, a webhook)
  also?: string[] // others it answers to in this turn: it goes only as far as whoever goes least far
  asked?: boolean // a person asked in this very conversation: not a routine, not a message the board sent
  shared?: boolean // this turn works on a shared card: nothing personal of who asked is opened
}

// Made again after every write: the rules index a world once.
export function loadWorld(db: Db, board: FlowBoard, settings: Settings, now = Date.now()): FlowWorld {
  const cards = db.flow.cards(board.id, now)
  const here = new Set(cards.map((c) => c.id))
  const all = db.agents()
  const agents = new Map(all.filter(isTeam).map((a) => [a.id, a]))
  const everyAgent = new Set(all.map((a) => a.id))
  const people = new Set(db.people().map((p) => p.id))
  const ownerId = db.ownerId()
  // Asked for every card and agent: worked out once each.
  const jobs = new Map([...agents.values()].map((a) => [a.id, (a.role ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()]))
  const worker = new Map<string, boolean>()
  const canWork = (id: string): boolean => {
    let known = worker.get(id)
    if (known === undefined) worker.set(id, (known = (agents.has(id) || people.has(id)) && canEdit(roleOn(board, { id, agent: agents.has(id), isOwner: id === ownerId }))))
    return known
  }
  const reach = new Map<string, boolean>()
  const reaches = (personId: string, agentId: string): boolean => {
    const key = `${personId} ${agentId}`
    let known = reach.get(key)
    if (known === undefined) {
      const person = db.person(personId)
      const agent = agents.get(agentId)
      reach.set(key, (known = !person || !agent || agentsFor(db, person, [agent]).length > 0))
    }
    return known
  }
  const pace: NowSettings = { ...settings, rhythm: board.pace.rhythm, boardPlan: board.pace.plan, boardHold: board.pace.hold ?? undefined }
  return {
    board, cards, at: now,
    steps: db.flow.stepsOf(board.id, now),
    ...sessions(db, board, here, now),
    ...(board.focus && board.focus.mode !== 'off' ? { plan: db.flow.activePlan(board.id) } : {}),
    now: boardNow(pace, now),
    isAgent: (id) => agents.has(id),
    isPerson: (id) => people.has(id),
    anAgent: (id) => everyAgent.has(id),
    canWork,
    jobOf: (id) => jobs.get(id) ?? '',
    agents: [...agents.keys()],
    ownerId,
    reaches
  }
}

// A card the board no longer shows (archived, or finished long ago), read with its steps like the others.
export const withCard = (db: Db, w: FlowWorld, c: FlowCard): FlowWorld => (w.cards.some((x) => x.id === c.id) ? w : { ...w, cards: [...w.cards, c], steps: [...w.steps, ...db.flow.steps(c.id)] })

// A card's history without the moves someone undid: for whoever acts on what happened, they never did.
export function standing(all: FlowEvent[]): FlowEvent[] {
  const undone = new Set(all.flatMap((e) => (e.what === 'move_undone' ? [e.data?.['eventId']] : [])))
  return undone.size ? all.filter((e) => !undone.has(e.id)) : all
}

// The part of a world that changes with every message sent: the open sessions and who is resting.
function sessions(db: Db, board: FlowBoard, here: Set<string>, now: number): Pick<FlowWorld, 'works' | 'rests' | 'started'> {
  return {
    ...(focusOn(board) ? { started: db.flow.startedCards(board.id) } : {}),
    works: db.flow.openWorks().filter((x) => here.has(x.cardId)),
    // The longest one wins (the map keeps the last). What keeps breaking on one card holds back the agent's others only
    // for the first rest: the longer ones are that card's.
    rests: new Map(db.flow.resting(now).map((x) => [x.agentId, x.broke && x.state === 'back' ? Math.min(x.restUntil!, (x.turnAt ?? 0) + BROKEN_REST) : x.restUntil!] as const).filter(([, at]) => at > now).sort((a, b) => a[1] - b[1]))
  }
}
// A new object, so the rules index it anew.
export const withSessions = (db: Db, w: FlowWorld): FlowWorld => ({ ...w, ...sessions(db, w.board, new Set(w.cards.map((c) => c.id)), w.at) })

const RANK: Record<FlowRole, number> = { none: 0, view: 1, edit: 2, admin: 3 }
export const lower = (a: FlowRole, b: FlowRole): FlowRole => (RANK[a] <= RANK[b] ? a : b)

export function personRole(db: Db, b: FlowBoard, id: string): FlowRole {
  const p: Person | undefined = db.person(id)
  return p ? roleOn(b, { id, agent: false, isOwner: p.id === db.ownerId() }) : 'none'
}
export function agentRole(db: Db, b: FlowBoard, id: string): FlowRole {
  const a = db.agent(id)
  return a && isTeam(a) ? roleOn(b, { id, agent: true }) : 'none'
}

// How far this actor goes on the board, about this card when there is one. An agent at work on a card has its own role
// there. Anywhere else it goes no further than the person who asks: they can't have it do what they can't.
export function roleOf(db: Db, b: FlowBoard, who: Actor, cardId?: string): FlowRole {
  if (who.kind === 'person') return personRole(db, b, who.id)
  const own = agentRole(db, b, who.id)
  // The rules of the board are never an agent's to change in a card's session, nor for someone out of the team.
  if (cardId && who.session === cardId) return lower(own, 'edit')
  if (who.outside) return 'none'
  return lower(own, forRole(db, b, who))
}

// How far the people an agent answers to go: the one who goes least far.
export const forRole = (db: Db, b: FlowBoard, who: Actor): FlowRole => (who.also ?? []).reduce<FlowRole>((r, id) => lower(r, personRole(db, b, id)), personRole(db, b, who.for ?? db.ownerId()))

// Who reads what an agent writes in this conversation.
export const readersOf = (db: Db, who: Actor): string[] => (who.readers?.length ? who.readers : [who.for ?? db.ownerId()])

// Whether everyone who reads this conversation may see the board: what an agent writes there reaches all of them.
export function openToReaders(db: Db, b: FlowBoard, who: Actor): boolean {
  if (who.kind === 'person') return true
  if (who.outside) return false
  return readersOf(db, who).every((id) => personRole(db, b, id) !== 'none')
}
