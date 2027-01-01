// When the board's planner is called: Mondays at 07:30 on the board's clock, when a front ends or stands still for a day,
// when an agent has nothing left, on a new urgent card, and when a person asks. Reasons gather for a while, and each call
// is a new conversation with the digest. What was said already is kept in db.meta, so a restart repeats nothing.
import { randomUUID } from 'node:crypto'
import { weekMinute } from '../../shared/board-hours'
import { boardNow } from '../../shared/board-now'
import { placesOf } from '../../shared/flow/plan'
import { focusOn, hasStarted, isSettled } from '../../shared/flow/rules'
import type { FlowBoard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { flowOn } from '../../shared/types'
import type { Db } from '../db'
import { dmWith } from '../goals'
import type { EngineDeps } from './engine-send'
import { planDigest, planWorld, plannerOf, signals, unplaced } from './plan-digest'
import { cardRef, dayWords, one } from './words-sight'
import { personRole } from './world'

const MIN = 60_000
const GATHER = 30 * MIN
const AUTO_A_DAY = 2
const STARTS = 10 * MIN // a message still with no reply after this got nowhere
const CUT_GRACE = 10 * MIN
const DAY_MIN = 24 * 60
const MONDAY = 7 * 60 + 30

export type PlannerState = 'none' | 'idle' | 'working' | 'asking' | 'failed'
interface Reason { key: string; text: string }
interface Memo {
  pending: Reason[]
  since?: number // when the first of them came
  served: string[] // reasons already told, while they stay true
  urgentSince: number // urgent before the first look is no news
  weekly?: string // the Monday last served
  approved?: number // the plan in force when last looked
  autos: number[]
  // `keys`, `weekly`: what it told, given back if the message never got written.
  last?: { id: string; agentId?: string; at: number; hash: string; why: string; conversationId: string; keys?: string[]; weekly?: true }
  refusals?: number
  failed?: number
}

const keyOf = (board: FlowBoard): string => `flow_planner:${board.id}`
function read(db: Db, board: FlowBoard): Memo | undefined {
  try {
    return JSON.parse(db.meta(keyOf(board)) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}
function save(db: Db, board: FlowBoard, memo: Memo): void {
  const next = JSON.stringify(memo)
  if (next !== db.meta(keyOf(board))) db.setMeta(keyOf(board), next)
}
const fresh = (now: number): Memo => ({ pending: [], served: [], urgentSince: now, autos: [] })

// The Monday whose 07:30 is the last one past, on the board's clock.
function mondayOf(at: number, tz: string): string {
  const past = (weekMinute(at, tz) - MONDAY + 7 * DAY_MIN) % (7 * DAY_MIN)
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at - past * MIN)
}
const dayIn = (at: number, tz: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at)

// ---------- how the last call went ----------

function lastCall(db: Db, agentId: string, memo: Memo, now: number): Exclude<PlannerState, 'none'> {
  const last = memo.last?.agentId && memo.last.agentId !== agentId ? undefined : memo.last // another planner's call
  // Refused twice is said once its reply is over: until then it is still at work.
  const failed = memo.failed !== undefined && memo.failed >= (last?.at ?? 0)
  if (!last) return failed ? 'failed' : 'idle'
  const sent = db.message(last.id)
  const conversationId = sent && db.messageConversation(sent.id)
  if (sent?.sendMode === 'queue') return 'working'
  const reply = conversationId ? db.recentMessages(conversationId, 50, last.id).filter((m) => m.author.kind === 'agent' && m.author.id === agentId && m.run).at(-1) : undefined
  if (!reply) return failed ? 'failed' : now - last.at < STARTS ? 'working' : 'failed'
  const r = reply.run!
  if (r.status === 'working' || (r.status === 'failed' && r.retryAt && r.retryAt - now < 60 * MIN) || (r.status === 'interrupted' && now - (r.endedAt ?? reply.at) < CUT_GRACE)) return 'working'
  if (failed) return 'failed'
  if (r.status === 'waiting_input' || r.status === 'waiting_approval') return 'asking'
  return r.status === 'failed' ? 'failed' : 'idle'
}

export function plannerState(db: Db, board: FlowBoard, now = Date.now()): { state: PlannerState; at?: number; why?: string; conversationId?: string } {
  const agentId = plannerOf(db, board)
  if (!agentId) return { state: 'none' }
  const memo = read(db, board) ?? fresh(now)
  const at = memo.last?.at ?? memo.failed
  return {
    state: lastCall(db, agentId, memo, now),
    ...(at === undefined ? {} : { at }),
    ...(memo.last ? { why: memo.last.why, conversationId: memo.last.conversationId } : {})
  }
}

// ---------- a plan refused or taken ----------

// How many times this call's plan was refused: on the second the screen says it failed, and the former plan stays.
export function planRefused(db: Db, board: FlowBoard, now: number): number {
  const memo = read(db, board) ?? fresh(now)
  memo.refusals = (memo.refusals ?? 0) + 1
  if (memo.refusals >= 2) memo.failed = now
  save(db, board, memo)
  return memo.refusals
}
export function planTaken(db: Db, board: FlowBoard): void {
  const memo = read(db, board)
  if (!memo) return
  delete memo.refusals
  delete memo.failed
  save(db, board, memo)
}

// ---------- calling it ----------

function call(deps: EngineDeps, board: FlowBoard, agentId: string, memo: Memo, reasons: Reason[], person: string, now: number, digest = planDigest(deps, board, now, person)): void {
  const { db } = deps
  const why = reasons.map((r) => r.text).join('; ')
  // Outside the save: it says the new conversation on the app's events.
  const conversationId = dmWith({ db, emit: deps.emit } as Parameters<typeof dmWith>[0], agentId, person)
  const id = randomUUID()
  const weekly = reasons.some((r) => r.key.startsWith('weekly:'))
  memo.last = { id, agentId, at: now, hash: digest.hash, why, conversationId, keys: reasons.map((r) => r.key), ...(weekly ? { weekly: true as const } : {}) }
  memo.served = [...new Set([...memo.served, ...reasons.map((r) => r.key)])]
  memo.pending = []
  delete memo.since
  delete memo.refusals
  delete memo.failed
  save(db, board, memo) // before it goes: a restart in between sends nothing twice
  const text = [L('core.flow.planner.wake', { why }), L('core.flow.planner.rules'), digest.text].join('\n\n')
  deps.send(conversationId, text, undefined, person, { id, fresh: true, origin: 'board', board: { kind: 'other', planner: true, title: L('core.flow.planner.title'), by: 'board', body: L('core.flow.planner.body', { why }) } })
  deps.emit({ type: 'flow', boardId: board.id })
}

// A person's request: it goes at once, unless the planner is at it already.
export function askPlanner(deps: EngineDeps, board: FlowBoard, why: string, by: string | undefined, now = Date.now()): boolean {
  const { db } = deps
  const settings = deps.settings()
  const agentId = plannerOf(db, board)
  if (!agentId || !flowOn(settings) || settings.paused) return false
  // Asked before the first look: what is true now is no news later, and this stands for the week's plan.
  let memo = read(db, board)
  if (!memo) {
    memo = { ...fresh(now), weekly: mondayOf(now, board.pace.plan.tz) }
    memo.served = reasonsOf(deps, board, memo, now).map((r) => r.key)
    memo.approved = db.flow.activePlan(board.id)?.approvedAt
  }
  if (lastCall(db, agentId, memo, now) === 'working') return false
  const person = by && db.person(by) && personRole(db, board, by) === 'admin' ? by : db.ownerId()
  const asked = L('core.flow.planner.reasonAsked', { who: one((by && db.person(by)?.name) || L('core.flow.words.someone'), 40), what: one(why, 600) })
  call(deps, board, agentId, memo, [...memo.pending, { key: `asked:${now}`, text: asked }], person, now)
  return true
}

// What is true now and calls for the planner.
function reasonsOf(deps: EngineDeps, board: FlowBoard, memo: Memo, now: number): Reason[] {
  const { db } = deps
  const w = planWorld(deps, board, now)
  const s = signals(db, w)
  const plan = w.plan?.approvedAt ?? 0 // a small adjustment keeps it
  const front = (id: string): string => one(db.flow.projects(board.id).find((p) => p.id === id)?.name ?? '', 60)
  return [
    ...s.done.map((id) => ({ key: `done:${id}`, text: L('core.flow.planner.reasonDone', { name: front(id) }) })),
    ...s.stopped.map((x) => ({ key: `stopped:${x.projectId}:${x.since}`, text: L('core.flow.planner.reasonStopped', { name: front(x.projectId), day: dayWords(x.since) }) })),
    ...s.ranOut.map((id) => ({ key: `ranout:${id}:${plan}`, text: L('core.flow.planner.reasonRanOut', { who: one(db.agent(id)?.name ?? '', 40) }) })),
    ...w.cards.filter((c) => c.urgent && !isSettled(board, c) && !unplaced(w, c) && (c.urgentAt ?? 0) > memo.urgentSince).map((c) => ({ key: `urgent:${c.id}:${c.urgentAt}`, text: L('core.flow.planner.reasonUrgent', { card: cardRef(c) }) })),
    // An open card the plan doesn't name, and that nothing else starts, is for later until the plan places it. In shadow
    // an agent's own is no news: nothing holds it.
    ...w.cards.filter((c) => plan && (focusOn(board) || !c.createdBy) && !c.urgent && !c.ordered && !c.ready && c.lane?.k !== 'shelf' && !isSettled(board, c) && !unplaced(w, c) && !placesOf(w.plan!).has(c.id) && !hasStarted(w, c)).map((c) => ({ key: `new:${c.id}`, text: L('core.flow.planner.reasonNew', { card: cardRef(c) }) }))
  ]
}

function wakeOne(deps: EngineDeps, board: FlowBoard, agentId: string, now: number): boolean {
  const { db } = deps
  const had = read(db, board)
  const memo = had ?? fresh(now)
  // The message never got written: what it was to tell is still to be told.
  const lost = memo.last
  if (lost?.keys && now - lost.at >= STARTS && !db.message(lost.id)) {
    memo.served = memo.served.filter((k) => !lost.keys!.includes(k))
    if (lost.weekly) delete memo.weekly
    lost.hash = ''
    delete lost.keys
  }
  const current = reasonsOf(deps, board, memo, now)
  const still = new Set(current.map((r) => r.key))
  // What was true at the first look is no news.
  if (!had) memo.served = [...still]
  // Who was already out of work when a plan came into force is what it was made from: no news.
  const approved = db.flow.activePlan(board.id)?.approvedAt
  if (!had || memo.approved !== approved) {
    memo.approved = approved
    memo.served = [...new Set([...memo.served, ...[...still].filter((k) => k.startsWith('ranout:'))])]
    memo.pending = memo.pending.filter((r) => !r.key.startsWith('ranout:'))
  }
  memo.served = memo.served.filter((k) => still.has(k))
  memo.pending = memo.pending.filter((r) => still.has(r.key))
  const known = new Set([...memo.served, ...memo.pending.map((r) => r.key)])
  memo.pending.push(...current.filter((r) => !known.has(r.key)))
  if (!memo.pending.length) delete memo.since
  else memo.since ??= now

  const tz = board.pace.plan.tz
  const monday = mondayOf(now, tz)
  const weekly = memo.weekly !== monday
  memo.autos = memo.autos.filter((at) => now - at < 2 * DAY_MIN * MIN && dayIn(at, tz) === dayIn(now, tz))
  const working = lastCall(db, agentId, memo, now) === 'working'
  const due = weekly || (!!memo.pending.length && now - memo.since! >= GATHER && memo.autos.length < AUTO_A_DAY)
  // A board paused or stopped calls nobody by itself; outside its hours it still does.
  const doing = boardNow({ ...deps.settings(), rhythm: board.pace.rhythm, boardPlan: board.pace.plan, boardHold: board.pace.hold ?? undefined }, now).doing
  if (working || !due || doing === 'paused' || doing === 'stop') {
    save(db, board, memo)
    return working
  }
  const person = db.ownerId()
  const digest = planDigest(deps, board, now, person)
  // Nothing a decision would turn on changed since the last call.
  if (!weekly && digest.hash === memo.last?.hash) {
    memo.served = [...new Set([...memo.served, ...memo.pending.map((r) => r.key)])]
    memo.pending = []
    delete memo.since
    save(db, board, memo)
    return false
  }
  if (weekly) memo.weekly = monday
  memo.autos.push(now)
  call(deps, board, agentId, memo, [...(weekly ? [{ key: `weekly:${monday}`, text: L('core.flow.planner.reasonWeekly') }] : []), ...memo.pending], person, now, digest)
  return true
}

// Each tick: calls the planners that are due, and says which are at their plan, so no card goes to them meanwhile.
export function wakePlanner(deps: EngineDeps, now = Date.now()): string[] {
  const busy: string[] = []
  for (const board of deps.db.flow.boards()) {
    const agentId = plannerOf(deps.db, board)
    if (!agentId || board.archivedAt) continue
    try {
      if (wakeOne(deps, board, agentId, now)) busy.push(agentId)
    } catch (e) {
      console.error('[flow] planner', board.id, e)
    }
  }
  return busy
}
