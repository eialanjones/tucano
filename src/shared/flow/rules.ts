// What the board's rules say, worked out the same way by the core and the screen. Pure: everything comes in `FlowWorld`.
// `whyNot` is the only place that decides whether an agent may start a card. It answers with a reason, never with words:
// the screen and the agents' texts say it each in their own way.
import { type BoardNow, paceFor } from '../board-now'
import { byLane, placesOf, type FlowLane, type FlowPlan, type FlowSpot } from './plan'
import type { FlowBoard, FlowCard, FlowRole, FlowStage, FlowStep, FlowWork } from './types'

export interface FlowWorld {
  board: FlowBoard
  cards: FlowCard[] // not archived
  steps: FlowStep[]
  works: FlowWork[] // not ended
  now: BoardNow // the board's pace at `at`
  at: number
  isAgent: (id: string) => boolean // a team agent that is still around
  isPerson: (id: string) => boolean // a person that is still around
  anAgent: (id: string) => boolean // an agent's id, also one that left
  canWork: (id: string) => boolean // still around, with a role that edits this board
  jobOf: (agentId: string) => string // its job, to know a colleague by; '' when it has none
  agents: string[] // the team
  ownerId: string // the app's owner
  reaches?: (personId: string, agentId: string) => boolean // the person may call the agent; unset: all may
  rests?: Map<string, number> // by agent: until when nothing is sent to it, after a reply that broke
  started?: Set<string> // cards a session already began on; read only with the board's plan on
  plan?: FlowPlan | undefined // the active one; read also in shadow, where it changes nothing
}

// The world by card and by stage, made once: the board asks about every card for every agent.
interface Index {
  card: Map<string, FlowCard>
  stage: Map<string, FlowCard[]>
  steps: Map<string, FlowStep[]>
  step: Map<string, FlowStep>
  works: Map<string, FlowWork[]>
}
const indexes = new WeakMap<FlowWorld, Index>()
function index(w: FlowWorld): Index {
  const had = indexes.get(w)
  if (had) return had
  const group = <T>(all: T[], key: (x: T) => string): Map<string, T[]> => {
    const out = new Map<string, T[]>()
    for (const x of all) (out.get(key(x)) ?? out.set(key(x), []).get(key(x))!).push(x)
    return out
  }
  const byPosition = (a: { position: number }, b: { position: number }): number => a.position - b.position
  const made: Index = {
    card: new Map(w.cards.map((c) => [c.id, c])),
    stage: group([...w.cards].sort(byPosition), (c) => c.stageId),
    steps: group([...w.steps].sort(byPosition), (s) => s.cardId),
    step: new Map(w.steps.map((s) => [s.id, s])),
    works: group(w.works, (x) => x.cardId)
  }
  indexes.set(w, made)
  return made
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
export const inStage = (w: FlowWorld, stageId: string): FlowCard[] => index(w).stage.get(stageId) ?? []
export const stepsOf = (w: FlowWorld, cardId: string): FlowStep[] => index(w).steps.get(cardId) ?? []
export const worksOn = (w: FlowWorld, cardId: string): FlowWork[] => index(w).works.get(cardId) ?? []

// Anyone's place on the board. The owner of the app is always in charge (`isOwner`), so no board is left with no one.
export function roleOn(b: FlowBoard, who: { id: string; agent: boolean; isOwner?: boolean }): FlowRole {
  if (who.isOwner) return 'admin'
  if (who.agent) return b.access.agents[who.id] ?? b.access.agentBase
  return b.access.people[who.id] ?? b.access.base
}
export const canSee = (r: FlowRole): boolean => r !== 'none'
export const canEdit = (r: FlowRole): boolean => r === 'edit' || r === 'admin'
export const seesBoard = (w: FlowWorld, personId: string): boolean => canSee(roleOn(w.board, { id: personId, agent: false, isOwner: personId === w.ownerId }))
const agentRole = (w: FlowWorld, id: string): FlowRole => (w.isAgent(id) ? roleOn(w.board, { id, agent: true }) : 'none')

export const isPaused = (s: FlowStage, at: number): boolean => !!s.paused && (s.paused.until === null || s.paused.until > at)
export const isFull = (w: FlowWorld, s: FlowStage): boolean => s.limit > 0 && !s.done && inStage(w, s.id).length >= s.limit

// Where the work on a card starts: one in the queue goes on to the next stage as its agent begins, so the board shows it
// being done. It stays when the queue has something of its own to settle first, or nobody can just go on from it.
export function workStage(b: FlowBoard, c: FlowCard): FlowStage | undefined {
  const at = stageOf(b, c.stageId)
  const next = nextStage(b, c.stageId)
  return at?.start && next && !next.done && !next.other && !at.ok && !missingFields(b, c, at).length ? next : at
}

// ---------- the plan (FlowBoard.focus) ----------

export const focusOn = (b: Pick<FlowBoard, 'focus'>): boolean => b.focus?.mode === 'on'
// Whether the plan's rules hold for this agent on this card: its lead decides, and with no lead the agent itself.
export const inPlan = (b: Pick<FlowBoard, 'focus'>, c: Pick<FlowCard, 'lead'>, agentId: string): boolean => focusOn(b) && !b.focus!.out.includes(c.lead ?? agentId)
export const hasStarted = (w: FlowWorld, c: FlowCard): boolean => !!w.started?.has(c.id) || !!c.did.length || !!c.maker || stepsOf(w, c.id).some((s) => s.doneAt)
// Where the card stands in the plan. What goes ahead of it: urgent since the planner read the board, client service, and what is
// already at or past the first check. A card the plan doesn't name is for later. A person's order is never for later.
export function laneOf(w: Pick<FlowWorld, 'board' | 'plan' | 'at'>, c: FlowCard): FlowLane {
  const { board: b, plan } = w
  if (c.lead && b.focus?.out.includes(c.lead)) return 'out'
  const since = plan ? (plan.seenAt ?? plan.approvedAt ?? plan.createdAt) : -1
  const check = b.stages.findIndex((s) => s.other)
  if ((c.urgent && (c.urgentAt ?? 0) > since) || (check >= 0 && stageIndex(b, c.stageId) >= check) || b.focus?.first?.includes(c.stageId)) return 'first'
  const place = plan && placesOf(plan).get(c.id)
  // What was written on the card after the plan placed it wins; one it doesn't name stays on the shelf it was put on.
  const own = c.lane && (place ? c.lane.at > (plan!.cards[c.id]?.at ?? since) : c.lane.k === 'shelf') ? c.lane : undefined
  const lane = own?.k ?? place?.lane ?? 'later'
  const until = own ? own.until : place?.until
  if (lane === 'dated' && until !== undefined && until <= w.at) return 'now' // its day came
  return c.ordered ? 'now' : lane
}
// The card's place in the order, on a board that has the plan on and one approved.
export function spotOf(w: FlowWorld, c: FlowCard): FlowSpot | undefined {
  if (!focusOn(w.board) || !w.plan) return undefined
  const lane = laneOf(w, c)
  const place = lane === 'now' || lane === 'later' ? placesOf(w.plan).get(c.id) : undefined
  return { lane, ...(place?.front === undefined ? {} : { front: place.front, spot: place.spot! }) }
}
// Starts without being prepared.
export function skipsReady(w: FlowWorld, c: FlowCard): boolean {
  return !!c.urgent || !!c.ordered || laneOf(w, c) === 'first'
}

// Who leads the card now. Someone who can't work here any more leads nothing: the card is free.
export const leadOf = (w: FlowWorld, c: FlowCard): string | undefined => (c.lead && w.canWork(c.lead) ? c.lead : undefined)
// A stage with its own people is theirs: nobody else leads a card there or takes it on, a step of their own or not.
export const worksIn = (s: FlowStage | undefined, id: string): boolean => !s?.people.length || s.people.includes(id)

// Who does this step: its name while they can still work here. An agent's that can't falls to the card's lead (unset:
// whoever takes the card), a person's to who asked for it, or to the app's owner: never silently to an agent.
export function doerOf(w: FlowWorld, c: FlowCard, s: Pick<FlowStep, 'who'>): string | undefined {
  if (s.who && w.canWork(s.who)) return s.who
  if (!s.who || w.anAgent(s.who)) return leadOf(w, c)
  return w.canWork(c.askedBy) ? c.askedBy : w.ownerId
}
// Whether the step is this agent's to do when its time comes.
export function isFor(w: FlowWorld, c: FlowCard, s: FlowStep, agentId: string): boolean {
  const doer = doerOf(w, c, s)
  return doer ? doer === agentId : worksIn(workStage(w.board, c), agentId)
}

// ---------- steps ----------

// Steps that belong to this stage or an earlier one: a step for a later stage waits for the card to get there.
const stepIsHere = (b: FlowBoard, c: Pick<FlowCard, 'stageId'>, s: FlowStep): boolean => !s.stageId || stageIndex(b, s.stageId) <= stageIndex(b, c.stageId)
export const openHere = (w: FlowWorld, c: FlowCard): FlowStep[] => stepsOf(w, c.id).filter((s) => !s.doneAt && stepIsHere(w.board, c, s))

// A wait holds until its time comes, or until what it is about is over. A card or a step that is not on the board any
// more (done long ago, archived, deleted) holds nothing.
export function stepWaits(w: FlowWorld, s: FlowStep): boolean {
  const wait = s.wait
  if (!wait || (wait.until !== undefined && wait.until <= w.at)) return false
  if (wait.kind !== 'task' || !wait.about) return true
  const card = index(w).card.get(wait.about)
  if (card) return !isSettled(w.board, card)
  const step = index(w).step.get(wait.about)
  return !!step && !step.doneAt
}

// The steps one agent gets when it works on the card: those with its name, and, when it leads the card or is one of the
// ones who work in this stage on a card with no lead, every one with nobody's name on it.
export const stepsFor = (w: FlowWorld, c: FlowCard, agentId: string): FlowStep[] => openHere(w, c).filter((s) => isFor(w, c, s, agentId))

// The stage (its place in the board) the card goes to once this agent is done: past the ones it can work through itself,
// to the first that takes someone else, is a check, asks for an ok on the way out or is the end. Only its lead takes it
// that far.
export function goesTo(w: FlowWorld, c: FlowCard, agentId: string): number {
  const stages = w.board.stages
  const from = stageIndex(w.board, c.stageId)
  let to = from + 1
  const lead = leadOf(w, c)
  if (stages[from]?.other || stages[from]?.ok || (lead && lead !== agentId) || !worksIn(stages[from], agentId)) return to
  for (let s = stages[to]; s && !s.done && !s.other && !s.ok && worksIn(s, agentId); s = stages[++to]);
  return to
}
// The card as it will be in the last stage this agent works through.
export const cardBefore = (w: FlowWorld, c: FlowCard, to: number): FlowCard => ({ ...c, stageId: w.board.stages[to - 1]?.id ?? c.stageId })
// Every step that is this agent's to do in this session: what it is told to do and what it may mark are the same.
export const stepsNow = (w: FlowWorld, c: FlowCard, agentId: string): FlowStep[] => stepsFor(w, cardBefore(w, c, goesTo(w, c, agentId)), agentId)

// Waits on something: every step left does.
export function cardWaits(w: FlowWorld, c: FlowCard): boolean {
  const open = openHere(w, c)
  return open.length > 0 && open.every((s) => stepWaits(w, s))
}
// What waits on this person: the card itself, or a step of theirs or one waiting on their word. The rest of it may go on.
export const withPerson = (w: FlowWorld, c: FlowCard, personId: string): boolean =>
  c.you?.who === personId || openHere(w, c).some((s) => (!!s.who && doerOf(w, c, s) === personId && !stepWaits(w, s)) || (s.wait?.kind === 'person' && s.wait.about === personId))

const isCheck = (b: FlowBoard, id: string | undefined): boolean => !!id && !!stageOf(b, id)?.other
// The agent whose work on the card this step is. One made for a check, or done during it, is not.
export const workerOf = (w: FlowWorld, s: FlowStep): string | undefined => (s.doneBy && w.isAgent(s.doneBy) && !isCheck(w.board, s.stageId) && !isCheck(w.board, s.doneIn) ? s.doneBy : undefined)
// The agents that worked on it so far: a check has to be someone else's. Who led it or did a step before the check
// counts; who only checked it earlier doesn't. `idle`: its lead never began, so leading it says nothing.
export function workedOn(w: FlowWorld, c: FlowCard, idle = false): Set<string> {
  const out = new Set(c.did)
  for (const s of stepsOf(w, c.id)) {
    const who = workerOf(w, s)
    if (who) out.add(who)
  }
  if (!idle && c.lead && w.isAgent(c.lead) && !isCheck(w.board, c.stageId)) out.add(c.lead)
  if (c.maker) out.add(c.maker)
  return out
}

// ---------- what comes first ----------

export const openBefore = (w: FlowWorld, c: FlowCard): FlowCard[] => c.after.flatMap((id) => index(w).card.get(id) ?? []).filter((x) => !isSettled(w.board, x))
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
  | { why: 'full'; stage: string } // the stage where it would be worked on has no room
  | { why: 'busy_here'; has: number } // at its limit of cards in this stage
  | { why: 'team_full'; max: number }
  | { why: 'running' } // already on it
  | { why: 'awaiting_answer' } // told, and it hasn't begun to answer
  | { why: 'asked' } // it asked a person and waits for the answer
  | { why: 'resting'; until: number } // its last try broke
  | { why: 'stuck'; how?: 'stopped' } // the app stopped asking: someone has to change the card; 'stopped': a person did, and has to say go on
  | { why: 'asker_out' } // who asked for the card can't see this board any more
  | { why: 'no_reach' } // who asked for the card can't call this agent
  | { why: 'shelf' } // the plan keeps it for later
  | { why: 'later'; until?: number } // the plan has something else for this agent now, or (`until`) a day for this card
  | { why: 'not_ready' } // not started, and not yet said when it is done and what is authorized

// Its session at work on the card right now. One that only waits doesn't count: the agent may go on with what is ready.
export const goingWork = (w: FlowWorld, cardId: string, agentId?: string): FlowWork | undefined =>
  worksOn(w, cardId).find((x) => x.state === 'going' && (agentId === undefined || x.agentId === agentId))
// The session to go on with, so the agent keeps what it knows: its latest one on the card.
export const sessionOf = (w: FlowWorld, cardId: string, agentId: string): FlowWork | undefined =>
  worksOn(w, cardId).filter((x) => x.agentId === agentId).sort((a, b) => b.startedAt - a.startedAt)[0]

// A colleague of the same job may take the card: its lead is an agent that never began, no person chose them, and the
// card never went on or came back (that leaves a maker). Whoever worked on it and passed it on doesn't get it back.
export function upForGrabs(w: FlowWorld, c: FlowCard, agentId: string): boolean {
  const lead = leadOf(w, c)
  if (!lead || lead === agentId || !w.isAgent(lead) || c.pinned || c.maker || c.did.includes(agentId)) return false
  return !!w.jobOf(lead) && w.jobOf(lead) === w.jobOf(agentId) && !worksOn(w, c.id).length && !stepsOf(w, c.id).some((s) => s.doneAt)
}

// Whether a person's stop on the card holds this agent.
export const isHalted = (c: Pick<FlowCard, 'halt'>, agentId: string): boolean => !!c.halt && (!!c.halt.all || c.halt.agents.includes(agentId))

// Why this agent can't start this card now; undefined: it can. `byHand`: a person said to start it, which goes over the
// pace, the hours and a person's stop (never over the pause of the whole app, a stage's, or who works where).
// `colleague`: it would take a card whose lead hasn't started, from someone who does the same job. `inLine`: whether it is
// only a matter of its turn: the pace, the hours, a pause and the limits hold everyone, and change no card's place.
export function whyNot(w: FlowWorld, c: FlowCard, agentId: string, opts: { byHand?: boolean; colleague?: boolean; inLine?: boolean } = {}): Block | undefined {
  const { board: b, at } = w
  const from = stageOf(b, c.stageId)
  const stage = workStage(b, c)
  if (!from || !stage || isSettled(b, c)) return { why: 'done' }
  if (c.suggestedBy) return { why: 'suggested' }
  const paused = [from, stage].find((s) => isPaused(s, at))
  if (paused && !opts.inLine) return { why: 'stage_paused', until: paused.paused!.until }
  if (w.now.doing === 'paused' && !opts.inLine) return { why: 'paused' }
  if (!opts.byHand && !opts.inLine) {
    if (w.now.doing === 'stop') return { why: 'stopped' }
    if (w.now.doing === 'off' && !(w.now.plan.urgent && c.urgent)) return { why: 'hours' }
  }
  const before = openBefore(w, c)
  if (before.length) return { why: 'after', cards: before.map((x) => x.id) }
  if (c.you) return { why: 'person', who: c.you.who }
  const role = agentRole(w, agentId)
  if (!canEdit(role)) return { why: 'role', role }
  // Its messages go in the conversation with who asked: the whole card would be said to them there.
  if (!seesBoard(w, c.askedBy)) return { why: 'asker_out' }
  if (w.reaches && !w.reaches(c.askedBy, agentId)) return { why: 'no_reach' }
  const mine = sessionOf(w, c.id, agentId)
  // A colleague would take over what was stopped, whoever the stop named.
  const halted = isHalted(c, agentId) || (!!opts.colleague && !!c.halt) || mine?.stuck?.why === 'stopped'
  if (halted && !opts.byHand) return { why: 'stuck', how: 'stopped' }
  if (mine?.stuck && !halted) return { why: 'stuck' }
  if (mine?.asked) return { why: 'asked' }
  const rest = Math.max(w.rests?.get(agentId) ?? 0, mine?.restUntil ?? 0)
  if (rest > at) return { why: 'resting', until: rest }
  const busyHere = goingWork(w, c.id, agentId)
  if (busyHere) return { why: busyHere.sent && !busyHere.sent.heard ? 'awaiting_answer' : 'running' }
  // A step with this agent's name on it is theirs whoever leads the card.
  const open = openHere(w, c)
  const named = open.some((s) => s.who === agentId)
  const lead = leadOf(w, c)
  const takes = !!opts.colleague && upForGrabs(w, c, agentId)
  if (lead && lead !== agentId && !named && !takes) return w.isAgent(lead) ? { why: 'lead', who: lead } : { why: 'person', who: lead }
  // No lead yet, and someone is already on it: it is theirs.
  const other = goingWork(w, c.id)
  if (!lead && other && !named) return { why: 'lead', who: other.agentId }
  if (stage.people.length && !stage.people.includes(agentId) && !named) return { why: 'not_here' }
  if (stage.other && workedOn(w, c).has(agentId)) return { why: 'did_it' }
  if (!opts.byHand && inPlan(b, c, agentId)) {
    const lane = laneOf(w, c)
    if (lane === 'shelf') return { why: 'shelf' }
    if (lane === 'dated') {
      const until = (w.plan && placesOf(w.plan).get(c.id)?.until) ?? c.lane?.until
      return { why: 'later', ...(until === undefined ? {} : { until }) }
    }
    if (w.plan && !c.ready && !skipsReady(w, c) && !hasStarted(w, c)) return { why: 'not_ready' }
    if (lane === 'later' && w.plan && !hasStarted(w, c) && busyNow(w, agentId, !!opts.inLine)) return { why: 'later' }
  }
  if (!opts.inLine && stage.id !== from.id && stage.hold && isFull(w, stage)) return { why: 'full', stage: stage.id }
  if (open.length) {
    const todo = stepsFor(w, takes ? { ...c, lead: agentId } : c, agentId)
    if (!todo.length) return { why: 'no_steps' }
  }
  // What it was offered may be of the stage ahead, which its start moves the card to.
  const now = stepsNow(w, takes ? { ...c, lead: agentId } : c, agentId)
  if (now.length && now.every((s) => stepWaits(w, s))) return { why: 'waits' }
  if (opts.inLine) return undefined
  const going = w.works.filter((x) => x.state === 'going' && x.cardId !== c.id)
  const has = going.filter((x) => x.agentId === agentId && index(w).card.get(x.cardId)?.stageId === stage.id).length
  if (stage.each && has >= stage.each) return { why: 'busy_here', has }
  const max = paceFor(w.now, agentId).speed.max
  const busy = new Set(going.map((x) => x.agentId))
  if (!opts.byHand && max && !busy.has(agentId) && busy.size >= max) return { why: 'team_full', max }
  return undefined
}

// Whether someone would take the card by itself if it had no lead: who works in the stage where it is done, or, in a
// check open to all, an agent that didn't make it. Anywhere else a card with no lead stands until someone gives it one.
export function offered(w: FlowWorld, c: FlowCard): boolean {
  const s = workStage(w.board, c)
  if (!s?.people.length && !s?.other) return false
  const did = s.other ? workedOn(w, { ...c, lead: undefined }) : undefined
  return (s.people.length ? s.people : w.agents).some((id) => w.canWork(id) && !did?.has(id))
}

// The order cards are called in, the only one there is: urgent ones, then the stages nearest the end (finish before
// starting more), then the place each has in its stage. The screen draws a stage in this same order (inTurn).
// `other`: the second card's board, when it is another one.
export const callOrder = (b: FlowBoard, a: FlowCard, c: FlowCard, other = b): number =>
  Number(!!c.urgent) - Number(!!a.urgent) || stageIndex(other, c.stageId) - stageIndex(b, a.stageId) || a.position - c.position

// The order with the board's plan first: its lane, its front, its place there. With none on, it is callOrder.
export function planOrder(w: FlowWorld, a: FlowCard, c: FlowCard, other = w): number {
  // Beside a board with the plan on, an urgent card of one without it still goes ahead.
  const spot = (x: FlowWorld, card: FlowCard): FlowSpot => spotOf(x, card) ?? { lane: card.urgent ? 'first' : 'now' }
  return byLane(spot(w, a), spot(other, c)) || callOrder(w.board, a, c, other.board)
}

// Where a card stands in its stage: someone is on it, its turn is coming, or it waits for something else.
export type FlowTurn = 'now' | 'next' | 'wait'
const TURNS: Record<FlowTurn, number> = { now: 0, next: 1, wait: 2 }
type Turned = FlowSpot & { turn?: FlowTurn; urgent?: true; position: number }
export const inTurn = (a: Turned, b: Turned): number =>
  byLane(a, b) || TURNS[a.turn ?? 'next'] - TURNS[b.turn ?? 'next'] || Number(!!b.urgent) - Number(!!a.urgent) || a.position - b.position

// The cards an agent could start now, best first; `inLine`: the ones it will, once its turn comes (whyNot). Only its own:
// what it could take over is asked apart, card by card.
export function startable(w: FlowWorld, agentId: string, opts: { inLine?: boolean } = {}): FlowCard[] {
  return w.cards.filter((c) => isOwn(w, c, agentId) && !whyNot(w, c, agentId, opts)).sort((a, b) => planOrder(w, a, b))
}
// A check with no people of its own is for any agent that didn't make the card.
function isOwn(w: FlowWorld, c: FlowCard, agentId: string): boolean {
  const s = workStage(w.board, c)
  return c.lead === agentId || !!s?.people.includes(agentId) || (!!s?.other && !s.people.length && !leadOf(w, c)) || openHere(w, c).some((x) => x.who === agentId)
}

// Whether the agent has a card that goes ahead, or of now's, to start or go on with: what is for later waits for it. Asked
// only about cards of later, and it asks whyNot only about the others, so it never comes back here. Worked out once each.
const busy = new WeakMap<FlowWorld, Map<string, boolean>>()
function busyNow(w: FlowWorld, agentId: string, inLine: boolean): boolean {
  const all = busy.get(w) ?? new Map<string, boolean>()
  busy.set(w, all)
  const key = `${agentId} ${inLine}`
  let known = all.get(key)
  if (known === undefined) {
    all.set(key, (known = w.cards.some((c) => {
      const lane = laneOf(w, c)
      if ((lane !== 'first' && lane !== 'now') || !isOwn(w, c, agentId)) return false
      // A session that waits counts only with a step its last turn didn't have ready: else it would hold the agent for good.
      const work = sessionOf(w, c.id, agentId)
      if (work?.state === 'waiting' && !stepsFor(w, c, agentId).some((s) => !stepWaits(w, s) && !work.seen?.ready.includes(s.id))) return false
      const block = whyNot(w, c, agentId, { inLine })
      return !block || block.why === 'running' || block.why === 'awaiting_answer'
    })))
  }
  return known
}

// ---------- moving ----------

export type MoveBlock =
  | { why: 'steps'; steps: string[] } // left to do here
  | { why: 'fields'; fields: string[] }
  | { why: 'ok'; who: string } // waits for the person who asked
  | { why: 'full'; stage: string }
  | { why: 'skips'; stage: string } // it would go past a check nobody made
  | { why: 'others'; stage: string } // that stage has its own people: they are the ones to take the card on
  | { why: 'did_it' | 'role' | 'not_yours' | 'suggested' }

const filled = (c: FlowCard, fieldId: string): boolean => c.vals[fieldId] !== undefined && c.vals[fieldId] !== ''
export const missingFields = (b: FlowBoard, c: FlowCard, stage: FlowStage): string[] => stage.need.filter((id) => b.fields.some((f) => f.id === id) && !filled(c, id))

// Whether the agent has a say in where the card is: it leads it, works in its stage, runs the board, or, in a stage with
// no people of its own, has a step on it.
function hasSay(w: FlowWorld, c: FlowCard, stage: FlowStage, agentId: string): boolean {
  return leadOf(w, c) === agentId || stage.people.includes(agentId) || agentRole(w, agentId) === 'admin' || (!stage.people.length && stepsOf(w, c.id).some((s) => s.who === agentId))
}
// The first check a card would go past without stopping in it.
const checkBetween = (b: FlowBoard, from: string, to: string): FlowStage | undefined => b.stages.slice(stageIndex(b, from) + 1, stageIndex(b, to)).find((s) => s.other)

// Why an agent can't move the card there. Only going forward is held: sending back is always allowed to who has a say in
// it, and a person moves a card wherever they want.
export function whyNotMove(w: FlowWorld, c: FlowCard, to: string, agentId: string): MoveBlock | undefined {
  const b = w.board
  const from = stageOf(b, c.stageId)
  const target = stageOf(b, to)
  if (!from || !target || !canEdit(agentRole(w, agentId))) return { why: 'role' }
  if (c.suggestedBy) return { why: 'suggested' }
  if (!hasSay(w, c, from, agentId)) return from.people.length ? { why: 'others', stage: from.id } : { why: 'not_yours' }
  const [i, j] = [stageIndex(b, from.id), stageIndex(b, to)]
  if (j <= i) return undefined
  // Every stage it would go through counts: skipping one is not a way around it.
  const skipped = checkBetween(b, from.id, to)
  if (skipped) return { why: 'skips', stage: skipped.id }
  const passed = b.stages.slice(i, j)
  // What a stage with its own people holds goes on by their hand.
  const theirs = agentRole(w, agentId) === 'admin' ? undefined : passed.find((s) => !worksIn(s, agentId))
  if (theirs) return { why: 'others', stage: theirs.id }
  if (from.other && workedOn(w, c).has(agentId)) return { why: 'did_it' }
  // A step for no stage in particular has to be done before the card leaves the work: for a check, for a stage with its
  // own people, for the end. Between two stages where the same one goes on, it goes along.
  const leaves = !!from.other || !!from.people.length || b.stages.slice(i + 1, j + 1).some((s) => s.other || s.done || s.people.length)
  const open = stepsOf(w, c.id).filter((s) => !s.doneAt && (s.stageId ? stageIndex(b, s.stageId) < j : leaves))
  if (open.length) return { why: 'steps', steps: open.map((s) => s.id) }
  const fields = [...new Set(passed.flatMap((s) => missingFields(b, c, s)))]
  if (fields.length) return { why: 'fields', fields }
  if (passed.some((s) => s.ok)) return { why: 'ok', who: c.askedBy }
  if (target.hold && isFull(w, target)) return { why: 'full', stage: target.id }
  return undefined
}

// What changes on the card for getting to a stage: who leads it there, and the memory of who made it.
// Going on: an agent that doesn't work there, or that can't check its own work, leaves the card free for the ones who do;
// a person's card stays theirs. Coming back: it is again of who made it, when they can still have it.
// `from`: the stage it was in; other than the board's when the rules of the stage it sits in changed. `nobody`: a stage
// with its own people or a check, and there is no one to take it there. `idle`: its lead never began: it made nothing.
export function arrival(w: FlowWorld, c: FlowCard, to: FlowStage, from = stageOf(w.board, c.stageId), idle = false): Pick<FlowCard, 'stageId' | 'did'> & { lead: string | undefined; maker: string | undefined; nobody: boolean } {
  const b = w.board
  const lead = leadOf(w, c)
  const back = !!from && stageIndex(b, to.id) < stageIndex(b, from.id)
  // The last one to lead it before a check; with no check on the board, the first one to pass it on or get it back.
  const made = !idle && lead && w.isAgent(lead) && !from?.other ? lead : undefined
  const maker = made && (!c.maker || (!back && to.other)) ? made : c.maker
  const did = back ? c.did : [...new Set([...workedOn(w, c, idle), ...(made ? [made] : [])])]
  const fits = (id: string | undefined): id is string => !!id && w.canWork(id) && (!w.isAgent(id) || (worksIn(to, id) && !(to.other && did.includes(id))))
  const here = to.people.filter((id) => fits(id))
  const next = to.done
    ? c.lead
    : back && !to.other && maker && (from.other || from.people.length)
      ? fits(maker)
        ? maker
        : undefined // never whoever checked it
      : to.assign && here.length === 1
        ? here[0]
        : fits(lead)
          ? lead
          : undefined
  const nobody = !next && !to.done && (!!to.other || !!to.people.length) && !(to.people.length ? to.people : w.agents).some(fits)
  return { stageId: to.id, lead: next, maker, did, nobody }
}
