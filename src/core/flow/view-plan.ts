// What the plan's tab reads of a board, for one person, in one answer: the plan shown, where each open card stands in
// it, what waits for a person, and how the days are going. What this person may not see is not in it.
import { placesOf, type FlowPlan } from '../../shared/flow/plan'
import { doneSince, projectSum, type SumCard } from '../../shared/flow/progress'
import { hasStarted, isSettled, laneOf, openHere, startable, stepWaits, worksIn, workStage, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowEvent } from '../../shared/flow/types'
import type { FlowDayStats, FlowFrontSeen, FlowPlannerSeen, FlowPlanView } from '../../shared/flow/view'
import type { Person } from '../../shared/types'
import type { Db } from '../db'
import { dayStart, wallClock } from '../due'
import { frontLead } from './plan-check'
import { plannerState } from './plan-wake'
import { boardSeen, readBoard, tileOf, type FlowApp, type Seen } from './view-board'

const VERSIONS = 6
const DAYS = 7 // shown, today included
const AWAY = 1000 // of the archive, read for the days
const EVENTS = 20_000
const DAYS_KEPT = 5 * 60_000 // the days are a long read on a slow disk: not at every change of the board

export function planView(app: FlowApp, person: Person, boardId: string, now = Date.now()): FlowPlanView {
  const { db } = app.deps
  const s = readBoard(app, person, boardSeen(app, person, boardId), now)
  const { board, role, names } = s
  const mode = board.focus?.mode ?? 'off'
  const proposed = mode === 'off' ? undefined : db.flow.proposedPlan(board.id)
  const active = mode === 'off' ? undefined : db.flow.activePlan(board.id)
  const plan = proposed ?? active
  const since = db.flow.migratedAt()
  const out: FlowPlanView = {
    at: now, boardId: board.id, role, mode, planner: plannerSeen(s, now),
    fronts: [], loose: [], shelf: [], dated: [], ahead: [], waiting: [], outside: 0, cleanUp: [], asks: [], free: board.focus?.free ?? [], allowed: [], versions: [],
    tokens: [...s.spent.values()].reduce((n, x) => n + x, 0),
    ...(since ? { tokensSince: since } : {}),
    shadow: [], days: [], tiles: [], names: {}
  }
  if (plan) {
    names.add(plan.by)
    out.plan = { id: plan.id, ...(proposed ? { proposed: true as const, ...(active ? { holds: true as const } : {}) } : {}), by: plan.by, why: plan.why, since: plan.approvedAt ?? plan.createdAt }
    place(s, { ...s.w, plan }, plan, out)
    out.asks = plan.asks
    for (const [cardId, c] of Object.entries(plan.cards)) for (const a of c.ready?.allowed ?? []) (names.add(a.by), out.allowed.push({ cardId, what: a.what, ...(a.by ? { by: a.by } : {}) }))
    if (mode === 'shadow') out.shadow = compared(s, plan)
    out.versions = db.flow.plans(board.id, VERSIONS).map((p) => {
      names.add(p.by)
      // An adjustment carries the approval it counts from: its own moment is when it was made.
      return { id: p.id, at: p.small ? p.createdAt : (p.approvedAt ?? p.createdAt), by: p.by, why: p.why, state: p.state, ...(p.small ? { small: true as const } : {}), ...(p.state === 'active' && role === 'admin' ? { undo: true as const } : {}) }
    })
  }
  if (mode !== 'off') Object.assign(out, recentDays(s, mode, now))

  const named = new Set([
    ...out.fronts.flatMap((f) => f.cardIds), ...out.loose, ...out.ahead,
    ...[...out.shelf, ...out.dated, ...out.waiting].map((x) => x.cardId),
    ...out.cleanUp.flatMap((x) => [x.cardId, ...(x.into ? [x.into] : [])]),
    ...out.shadow.flatMap((x) => [x.today, x.planned].flatMap((id) => id ?? []))
  ])
  out.tiles = s.w.cards.filter((c) => named.has(c.id)).map((c) => tileOf(s, c))
  out.names = names.all()
  return out
}

function plannerSeen(s: Seen, now: number): FlowPlannerSeen {
  const { db } = s.app.deps
  const { conversationId, why, ...planner } = plannerState(db, s.board, now)
  const id = s.board.focus?.planner
  s.names.add(id)
  const opens = !!conversationId && s.app.people.canSeeConversation(s.person, db.conversationOwner(conversationId))
  // Why it was called may be what someone who runs the board asked of it: only they read it.
  return { ...planner, ...(why && s.role === 'admin' ? { why } : {}), ...(id ? { id } : {}), ...(opens ? { conversationId } : {}) }
}

// `w`: the board read with the plan shown, which may not be written on the cards yet.
function place(s: Seen, w: FlowWorld, plan: FlowPlan, out: FlowPlanView): void {
  const { db } = s.app.deps
  const places = placesOf(plan)
  const open = w.cards.filter((c) => !isSettled(w.board, c))
  const inFront = new Map<number, Set<string>>()
  for (const c of open) {
    const lane = laneOf(w, c)
    const spot = places.get(c.id)
    const front = (lane === 'now' || lane === 'later' || lane === 'first') && spot?.front !== undefined ? spot.front : undefined
    if (front !== undefined) (inFront.get(front) ?? inFront.set(front, new Set()).get(front)!).add(c.id)
    if (lane === 'first' || (lane === 'now' && front === undefined)) out.ahead.push(c.id)
    else if (lane === 'later' && front === undefined) out.loose.push(c.id)
    else if (lane === 'shelf') out.shelf.push({ cardId: c.id, ...(spot?.why ?? c.lane?.why ? { why: spot?.why ?? c.lane?.why } : {}) })
    else if (lane === 'dated') out.dated.push({ cardId: c.id, until: spot?.until ?? c.lane?.until, ...(spot?.why ?? c.lane?.why ? { why: spot?.why ?? c.lane?.why } : {}) })
    else if (lane === 'out') out.outside++
    const waits = waitsFor(s, w, c)
    if (waits) out.waiting.push(waits)
  }
  out.dated.sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity))
  out.fronts = fronts(s, plan, inFront, out.at)

  const isOpen = new Set(open.map((c) => c.id))
  out.cleanUp = plan.cleanUp.filter((x) => isOpen.has(x.cardId) && (x.kind !== 'merge' || isOpen.has(x.into ?? '')))
}

function waitsFor(s: Seen, w: FlowWorld, c: FlowCard): FlowPlanView['waiting'][number] | undefined {
  const asked = s.asks.get(c.id)?.[0]
  const step = openHere(w, c).find((x) => x.wait?.kind === 'person' && stepWaits(w, x))
  const who = c.you?.who ?? step?.wait?.about ?? asked?.to
  const what = c.you?.what || step?.wait?.text || asked?.text
  if (!who && !c.suggestedBy) return undefined
  s.names.add(who)
  return { cardId: c.id, ...(who ? { who } : {}), ...(what ? { what } : {}) }
}

// A front counts every card of its project, and the ones the plan puts there before it is written on them.
function fronts(s: Seen, plan: FlowPlan, inFront: Map<number, Set<string>>, now: number): FlowFrontSeen[] {
  const { db } = s.app.deps
  const wall = wallClock(now, s.board.pace.plan.tz)
  const today = Math.floor(now / 1000) * 1000 - (wall - dayStart(wall)) // midnight where the board is
  const projects = new Map(db.flow.projects(s.board.id).map((p) => [p.id, p]))
  const known = new Map(db.flow.projectCards(s.board.id, today).map((x) => [x.id, x]))
  const sumCard = (id: string): SumCard | undefined => {
    let card: SumCard | undefined = known.get(id)
    if (!card) {
      const c = db.flow.card(id)
      if (!c) return undefined
      const steps = db.flow.steps(id)
      card = { done: isSettled(s.board, { stageId: c.stageId }), archived: !!c.archivedAt, steps: [steps.filter((x) => x.doneAt).length, steps.length], today: doneSince(today, c.doneAt, steps.length, steps.flatMap((x) => x.doneAt ?? [])) }
    }
    const tokens = s.spent.get(id)
    return tokens ? { ...card, tokens } : card
  }
  return plan.fronts.flatMap((f, i): FlowFrontSeen[] => {
    const project = projects.get(f.projectId)
    if (!project) return []
    const here = inFront.get(i) ?? new Set<string>()
    const moved = (id: string): boolean => (placesOf(plan).get(id)?.projectId ?? f.projectId) !== f.projectId
    const all = new Set([...[...known.values()].filter((x) => x.projectId === f.projectId && !moved(x.id)).map((x) => x.id), ...f.cardIds])
    const lead = f.lead ?? project.lead
    const doneWhen = f.doneWhen ?? project.doneWhen
    const color = s.board.categories.find((c) => c.id === project.categoryId)?.color
    s.names.add(lead)
    return [{
      projectId: f.projectId, name: project.name, level: f.level, why: f.why,
      ...(color ? { color } : {}), ...(lead ? { lead } : {}), ...(doneWhen ? { doneWhen } : {}),
      sum: projectSum([...all].flatMap((id) => sumCard(id) ?? [])),
      cardIds: f.cardIds.filter((id) => here.has(id))
    }]
  })
}

// Observing: what each agent would take first today, and what with the plan on.
function compared(s: Seen, plan: FlowPlan): FlowPlanView['shadow'] {
  const { w, board } = s
  const focus = board.focus!
  const on: FlowWorld = { ...w, board: { ...board, focus: { ...focus, mode: 'on' } }, plan, started: s.app.deps.db.flow.startedCards(board.id) }
  const planned: FlowWorld = { ...on, cards: w.cards.map((c) => asApproved(s.app.deps.db, on, plan, c)) }
  return w.agents.filter((id) => w.canWork(id) && !focus.out.includes(id)).flatMap((agentId) => {
    const today = startable(w, agentId, { inLine: true })[0]?.id
    const next = startable(planned, agentId, { inLine: true })[0]?.id
    if (!today && !next) return []
    s.names.add(agentId)
    return [{ agentId, ...(today ? { today } : {}), ...(next ? { planned: next } : {}) }]
  })
}

// The lead and the preparation approving would write on a card the plan names: the same rule as ops-plan.ts (leadFor).
function asApproved(db: Db, w: FlowWorld, plan: FlowPlan, c: FlowCard): FlowCard {
  const entry = plan.cards[c.id]
  const place = placesOf(plan).get(c.id)
  if ((!entry && !place) || isSettled(w.board, c) || (c.lead && w.board.focus!.out.includes(c.lead))) return c
  const free = !c.lead || (!!entry?.lead && !c.pinned && w.anAgent(c.lead) && !hasStarted(w, c))
  const lead = entry?.lead ?? (place?.front === undefined ? undefined : frontLead(db, w.board.id, plan.fronts[place.front]!))
  const stage = workStage(w.board, c)
  const takes = free && !!lead && !!stage && w.isAgent(lead) && w.canWork(lead) && worksIn(stage, lead) && !w.board.focus!.out.includes(lead)
  const ready = c.ready ? undefined : entry?.ready
  return takes || ready ? { ...c, ...(takes ? { lead } : {}), ...(ready ? { ready } : {}) } : c
}

// ---------- the days ----------

const dayKeys = (tz: string): ((at: number) => string) => {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: tz })
  } catch {
    format = new Intl.DateTimeFormat('en-CA')
  }
  return (at) => format.format(at)
}
const median = (all: number[]): number | undefined => {
  const sorted = [...all].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return !sorted.length ? undefined : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2
}

interface Day { finished: number; agents: number[]; done: number; added: number }

const stats = (all: Day[]): Omit<FlowDayStats, 'day'> => {
  const sum = (k: 'finished' | 'done' | 'added'): number => all.reduce((n, d) => n + d[k], 0)
  const agents = median(all.flatMap((d) => d.agents))
  const done = sum('done')
  return {
    finished: Math.round((sum('finished') / all.length) * 10) / 10,
    ...(agents === undefined ? {} : { agents }),
    ...(done ? { added: Math.round((sum('added') / done) * 100) } : {})
  }
}

// When the plan was last turned on; other changes of the switch while on don't count. Newest first in.
function turnedOnAt(events: FlowEvent[]): number | undefined {
  let at: number | undefined
  for (const e of events) {
    if (e.what !== 'focus_set') continue
    if (e.data?.['mode'] !== 'on') break
    at = e.at
  }
  return at
}

type Days = Pick<FlowPlanView, 'days' | 'base' | 'fell'>
const kept = new WeakMap<Db, Map<string, { at: number; days: Days }>>()
function recentDays(s: Seen, mode: string, now: number): Days {
  const { db } = s.app.deps
  const all = kept.get(db) ?? new Map<string, { at: number; days: Days }>()
  kept.set(db, all)
  const key = `${s.board.id} ${mode}`
  let had = all.get(key)
  if (!had || now - had.at >= DAYS_KEPT || now < had.at) all.set(key, (had = { at: now, days: daysOf(s, now) }))
  return had.days
}

// The last days, and against what: the days before the plan was turned on; with it off still, there is none.
function daysOf(s: Seen, now: number): Days {
  const { db } = s.app.deps
  const key = dayKeys(s.board.pace.plan.tz)
  const events = db.flow.events({ boardId: s.board.id, limit: EVENTS })
  const turnedOn = s.board.focus?.mode === 'on' ? turnedOnAt(events) : undefined
  const back = (from: number): string[] => Array.from({ length: DAYS }, (_, i) => key(from - i * 86_400_000))
  const shown = back(now)
  const before = turnedOn ? back(turnedOn - 86_400_000) : []
  const days = new Map<string, Day>([...shown, ...before].map((d) => [d, { finished: 0, agents: [], done: 0, added: 0 }]))
  const day = (at: number | undefined): Day | undefined => (at ? days.get(key(at)) : undefined)

  const live = db.flow.cards(s.board.id, now)
  const cards = new Map([...live, ...db.flow.archived(s.board.id, AWAY, now)].map((c) => [c.id, c]))
  for (const c of cards.values()) {
    const d = day(c.doneAt)
    if (!d) continue
    d.finished++
    const agents = new Set(db.flow.works(c.id).map((x) => x.agentId)).size
    if (agents) d.agents.push(agents)
  }
  const steps = new Map(db.flow.stepsOf(s.board.id, now).map((x) => [x.id, x]))
  const here = new Set(live.map((c) => c.id))
  for (const c of cards.values()) if (!here.has(c.id) && day(c.doneAt ?? c.archivedAt)) for (const x of db.flow.steps(c.id)) steps.set(x.id, x)
  for (const x of steps.values()) {
    const d = day(x.doneAt)
    if (d) d.done++
  }
  for (const e of events) {
    const d = e.what === 'steps_added' || e.what === 'discovered' ? day(e.at) : undefined
    const list = e.data?.['steps']
    if (d) d.added += Array.isArray(list) ? list.length : 1
  }

  const out: FlowDayStats[] = shown.map((d) => ({ day: d, ...stats([days.get(d)!]) }))
  // The day the board came over, and those before it, say nothing.
  const since = db.flow.migratedAt()
  const counted = before.filter((d) => !since || d > key(since))
  if (!counted.length) return { days: out }
  const base = stats(counted.map((d) => days.get(d)!))
  // Only whole days with the plan on.
  const last = shown.slice(1, 3)
  const fell = last.length === 2 && last.every((d) => d > key(turnedOn!) && days.get(d)!.finished < base.finished)
  return { days: out, base, ...(fell ? { fell: true as const } : {}) }
}
