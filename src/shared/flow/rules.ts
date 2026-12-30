// What the board's rules say, worked out the same way by the core and the screen. Pure: everything comes in `FlowWorld`.
// `whyNot` is the only place that decides whether an agent may start a card. It answers with a reason, never with words:
// the screen and the agents' texts say it each in their own way.
import { type BoardNow, paceFor } from '../board-now'
import type { FlowBoard, FlowCard, FlowRole, FlowStage, FlowStep, FlowWork } from './types'

export interface FlowWorld {
  board: FlowBoard
  cards: FlowCard[] // not archived
  steps: FlowStep[]
  works: FlowWork[] // not ended
  now: BoardNow // the board's pace at `at`
  at: number
  isAgent: (id: string) => boolean // a team agent that is still around
}

// ---------- reading ----------

export const stageOf = (b: FlowBoard, id: string): FlowStage | undefined => b.stages.find((s) => s.id === id)
export const stageIndex = (b: FlowBoard, id: string): number => b.stages.findIndex((s) => s.id === id)
export const nextStage = (b: FlowBoard, id: string): FlowStage | undefined => {
  const i = stageIndex(b, id)
  return i < 0 ? undefined : b.stages[i + 1]
}
export const doneStage = (b: FlowBoard): FlowStage => b.stages.find((s) => s.done) ?? b.stages.at(-1)!
export const startStage = (b: FlowBoard): FlowStage => b.stages.find((s) => s.start) ?? b.stages[0]!
export const isSettled = (b: FlowBoard, c: Pick<FlowCard, 'archivedAt' | 'stageId'>): boolean => !!c.archivedAt || !!stageOf(b, c.stageId)?.done
export const inStage = (w: FlowWorld, stageId: string): FlowCard[] => w.cards.filter((c) => c.stageId === stageId).sort((a, b) => a.position - b.position)
export const stepsOf = (w: FlowWorld, cardId: string): FlowStep[] => w.steps.filter((s) => s.cardId === cardId).sort((a, b) => a.position - b.position)

// Anyone's place on the board. The owner of the app is always in charge (`isOwner`), so no board is left with no one.
export function roleOn(b: FlowBoard, who: { id: string; agent: boolean; isOwner?: boolean }): FlowRole {
  if (who.isOwner) return 'admin'
  if (who.agent) return b.access.agents === 'all' ? (b.access.people[who.id] ?? 'edit') : (b.access.agents[who.id] ?? 'none')
  return b.access.people[who.id] ?? b.access.base
}
export const canSee = (r: FlowRole): boolean => r !== 'none'
export const canEdit = (r: FlowRole): boolean => r === 'edit' || r === 'admin'

export const isPaused = (s: FlowStage, at: number): boolean => !!s.paused && (s.paused.until === null || s.paused.until > at)
export const isFull = (w: FlowWorld, s: FlowStage): boolean => s.limit > 0 && !s.done && inStage(w, s.id).length >= s.limit

// ---------- steps ----------

// Steps that belong to this stage or an earlier one: a step for a later stage waits for the card to get there.
const stepIsHere = (b: FlowBoard, c: Pick<FlowCard, 'stageId'>, s: FlowStep): boolean => !s.stageId || stageIndex(b, s.stageId) <= stageIndex(b, c.stageId)
export const openHere = (w: FlowWorld, c: FlowCard): FlowStep[] => stepsOf(w, c.id).filter((s) => !s.doneAt && stepIsHere(w.board, c, s))
export const stepWaits = (s: FlowStep, at: number): boolean => !!s.wait && (s.wait.until === undefined || s.wait.until > at)
// The steps one agent gets when it works on the card: the lead gets every one with nobody's name on it.
export const stepsFor = (w: FlowWorld, c: FlowCard, agentId: string): FlowStep[] => openHere(w, c).filter((s) => s.who === agentId || (!s.who && (!c.lead || c.lead === agentId)))
// Waits on something: every step left does.
export function cardWaits(w: FlowWorld, c: FlowCard): boolean {
  const open = openHere(w, c)
  return open.length > 0 && open.every((s) => stepWaits(s, w.at))
}

// What waits on this person: the card itself, or a step of theirs or one waiting on their word. The rest of it may go on.
export const withPerson = (w: FlowWorld, c: FlowCard, personId: string): boolean =>
  c.you?.who === personId || openHere(w, c).some((s) => (s.who === personId && !stepWaits(s, w.at)) || (s.wait?.kind === 'person' && s.wait.about === personId))

// ---------- what comes first ----------

export const openBefore = (w: FlowWorld, c: FlowCard): FlowCard[] => c.after.flatMap((id) => w.cards.find((x) => x.id === id) ?? []).filter((x) => !isSettled(w.board, x))
export const waitingFor = (w: FlowWorld, cardId: string): FlowCard[] => w.cards.filter((c) => c.after.includes(cardId) && !isSettled(w.board, c))
// Whether `from` already waits on `to`, straight or through others: linking them back would close a circle.
export function leadsTo<T extends { id: string; after: string[] }>(all: T[], from: string, to: string): boolean {
  const byId = new Map(all.map((x) => [x.id, x]))
  const seen = new Set<string>()
  const queue = [from]
  while (queue.length) {
    const id = queue.pop()!
    if (id === to) return true
    if (seen.has(id)) continue
    seen.add(id)
    queue.push(...(byId.get(id)?.after ?? []))
  }
  return false
}

// ---------- who may start what ----------

export type Block =
  | { why: 'done' | 'suggested' | 'stopped' | 'paused' | 'hours' | 'no_steps' | 'waits' }
  | { why: 'stage_paused'; until: number | null }
  | { why: 'after'; cards: string[] }
  | { why: 'person'; who: string } // it is with a person
  | { why: 'lead'; who: string }
  | { why: 'role'; role: FlowRole } // only looks at the board, or doesn't see it
  | { why: 'not_here' } // works in other stages
  | { why: 'did_it' } // another agent has to be the one to check
  | { why: 'busy_here'; has: number } // at its limit of cards in this stage
  | { why: 'team_full'; max: number }
  | { why: 'running' } // already on it

export const goingWork = (w: FlowWorld, cardId: string, agentId?: string): FlowWork | undefined =>
  w.works.find((x) => x.cardId === cardId && (x.state === 'going' || x.state === 'waiting') && (agentId === undefined || x.agentId === agentId))

// Why this agent can't start this card now; undefined: it can. `byHand`: a person said to start it, which goes over the
// pace and the hours (never over the pause of the whole app, a stage's, or who works where).
// `colleague`: it would take a card whose lead hasn't started, from someone who does the same job.
export function whyNot(w: FlowWorld, c: FlowCard, agentId: string, opts: { byHand?: boolean; colleague?: boolean } = {}): Block | undefined {
  const { board: b, at } = w
  const stage = stageOf(b, c.stageId)
  if (!stage || isSettled(b, c)) return { why: 'done' }
  if (c.suggestedBy) return { why: 'suggested' }
  if (isPaused(stage, at)) return { why: 'stage_paused', until: stage.paused!.until }
  if (w.now.doing === 'paused') return { why: 'paused' }
  if (!opts.byHand) {
    if (w.now.doing === 'stop') return { why: 'stopped' }
    if (w.now.doing === 'off' && !(w.now.plan.urgent && c.urgent)) return { why: 'hours' }
  }
  const before = openBefore(w, c)
  if (before.length) return { why: 'after', cards: before.map((x) => x.id) }
  if (c.you) return { why: 'person', who: c.you.who }
  const role = w.isAgent(agentId) ? roleOn(b, { id: agentId, agent: true }) : 'none'
  if (!canEdit(role)) return { why: 'role', role }
  if (goingWork(w, c.id, agentId)) return { why: 'running' }
  // A step with this agent's name on it is theirs whoever leads the card.
  const named = openHere(w, c).some((s) => s.who === agentId)
  if (c.lead && c.lead !== agentId && !named && !(opts.colleague && !c.pinned && w.isAgent(c.lead) && !w.works.some((x) => x.cardId === c.id))) return w.isAgent(c.lead) ? { why: 'lead', who: c.lead } : { why: 'person', who: c.lead }
  if (stage.people.length && !stage.people.includes(agentId) && !named) return { why: 'not_here' }
  if (stage.other && c.did.includes(agentId)) return { why: 'did_it' }
  const open = openHere(w, c)
  const mine = stepsFor(w, opts.colleague ? { ...c, lead: agentId } : c, agentId)
  if (open.length) {
    if (!mine.length) return { why: 'no_steps' }
    if (mine.every((s) => stepWaits(s, at))) return { why: 'waits' }
  }
  const going = w.works.filter((x) => x.state === 'going' && x.cardId !== c.id)
  const here = new Set(inStage(w, stage.id).map((x) => x.id))
  const has = going.filter((x) => x.agentId === agentId && here.has(x.cardId)).length
  if (stage.each && has >= stage.each) return { why: 'busy_here', has }
  const max = paceFor(w.now, agentId).speed.max
  const busy = new Set(going.map((x) => x.agentId))
  if (!opts.byHand && max && !busy.has(agentId) && busy.size >= max) return { why: 'team_full', max }
  return undefined
}

// The cards an agent could start now, best first: urgent ones, then the stages nearest the end (finish before starting
// more), then the board's order. Its own before anything it could take over.
export function startable(w: FlowWorld, agentId: string): FlowCard[] {
  const stage = (c: FlowCard): number => stageIndex(w.board, c.stageId)
  return w.cards
    .filter((c) => (c.lead === agentId || !!stageOf(w.board, c.stageId)?.people.includes(agentId) || openHere(w, c).some((s) => s.who === agentId)) && !whyNot(w, c, agentId))
    .sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || stage(b) - stage(a) || a.position - b.position)
}

// ---------- moving ----------

export type MoveBlock =
  | { why: 'steps'; steps: string[] } // left to do here
  | { why: 'fields'; fields: string[] }
  | { why: 'ok'; who: string } // waits for the person who asked
  | { why: 'full'; stage: string }
  | { why: 'did_it' }
  | { why: 'role' }

const filled = (c: FlowCard, fieldId: string): boolean => c.vals[fieldId] !== undefined && c.vals[fieldId] !== ''
export const missingFields = (b: FlowBoard, c: FlowCard, stage: FlowStage): string[] => stage.need.filter((id) => b.fields.some((f) => f.id === id) && !filled(c, id))

// Why an agent can't move the card there. Only going forward is held: sending back is always allowed, and a person moves
// a card wherever they want.
export function whyNotMove(w: FlowWorld, c: FlowCard, to: string, agentId: string): MoveBlock | undefined {
  const b = w.board
  const from = stageOf(b, c.stageId)
  const target = stageOf(b, to)
  if (!from || !target) return { why: 'role' }
  if (!canEdit(roleOn(b, { id: agentId, agent: true }))) return { why: 'role' }
  if (stageIndex(b, to) <= stageIndex(b, from.id)) return undefined
  // Every stage it would go through counts: skipping one is not a way around it.
  const passed = b.stages.slice(stageIndex(b, from.id), stageIndex(b, to))
  const last = passed.at(-1)!
  const open = stepsOf(w, c.id).filter((s) => !s.doneAt && (!s.stageId || stageIndex(b, s.stageId) <= stageIndex(b, last.id)))
  if (open.length) return { why: 'steps', steps: open.map((s) => s.id) }
  const fields = [...new Set(passed.flatMap((s) => missingFields(b, c, s)))]
  if (fields.length) return { why: 'fields', fields }
  if (passed.some((s) => s.other) && c.did.includes(agentId)) return { why: 'did_it' }
  if (passed.some((s) => s.ok)) return { why: 'ok', who: c.askedBy }
  if (target.hold && isFull(w, target)) return { why: 'full', stage: target.id }
  return undefined
}

// The lead once a card gets to a stage: an agent that doesn't work there, or that can't check its own work, leaves it
// free for the ones who do. A person's card stays theirs.
export function leadOnArrival(b: FlowBoard, c: FlowCard, stage: FlowStage, isAgent: (id: string) => boolean): string | undefined {
  const here = stage.people.filter((p) => !isAgent(p) || canEdit(roleOn(b, { id: p, agent: true })))
  if (stage.done) return c.lead
  if (stage.other && c.lead && c.did.includes(c.lead)) return undefined
  if (stage.assign && here.length) return here.length === 1 ? here[0] : c.lead && here.includes(c.lead) ? c.lead : undefined
  return c.lead && isAgent(c.lead) && here.length && !here.includes(c.lead) ? undefined : c.lead
}
