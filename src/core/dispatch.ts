// The Board's dispatcher: every minute the app itself hands the next task to each served agent (Settings.rhythmAgents)
// that is free, so no one has to ask them to "pull" work. One action per agent per tick: wait for an answer it is
// owed, nudge the work it holds, or start the next task (its own, or one taken from the longest queue of the others).
// Two rounds of asking with nothing changing on the task mark the agent "stuck": the app stops asking until the person
// says to go on (retryDispatch). State is the dispatcher's own notes in `meta`, so a restart doesn't forget a wait.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { activeWork, gaveUp, onClock, onTrain, queuedForReviewer, returnedWork, stuckWait } from '../shared/board-work'
import { inQuietHours, isTeam, type Agent, type DispatchAgent, type DispatchState, type Message, type Person, type Rhythm, type Settings, type Task } from '../shared/types'
import { bossOf } from '../shared/org'
import { agentsFor } from './access-policy'
import { syncAskWaits } from './board-asks'
import { liveWork, queuedFor, queueNow, resumeReturned, resumeWork, returnExtra, returnToDo, runningOn, sweepStalled, type Live } from './board-return'
import type { Card } from '../shared/cards'
import { fenced, startableTasks, taskRef } from './board-sight'
import type { Db } from './db'
import { areaHead, askReviewerAgain, escalateWork, nudgeWork, ownerName, reviewerSilent, sendToReviewer, type DeliveryDeps } from './delivery'
import { boardNote } from './board-message'
import { dmWith } from './goals'
import { raiseHandHint } from './raise-hand'
import { fromBoard } from './request-priority'
import { taskBody } from './task-tools'

const MIN = 60_000
const REVIEW_WAIT = 60 * MIN // a review request the reviewer never got to (its DM is busy) is asked again after this
const REVIEW_ASKS = 3 // asked again this many times; then the delivery goes to the area's head, or the person
const ANSWER_WAIT = 15 * MIN // a start or a nudge with no answer after this counts as a strike
const BROKEN_REST = 30 * MIN // after a reply that broke, before the app tries that agent again
const MAX_STRIKES = 3 // asks in a row that changed nothing: with a nudge every 2 minutes at the fast pace, about 10 minutes of no movement
const MAX_ASKS = 4 // asks on one task, however it answers them, before the app stops: notes with no end are not progress
const REPLY_WINDOW = 6 * 60 * MIN // how far back the agents' last replies are read
const NUDGE_AFTER: Record<'normal' | 'fast', number> = { fast: 2 * MIN, normal: 10 * MIN }
const START_AFTER: Record<'normal' | 'fast', number> = { fast: 0, normal: 20 * MIN }
const QUEUE_WAIT = 3 * 60 * MIN // a message of the board still in the queue of replies is waited for this long before it counts as unanswered
const STALE_WAIT = 4 * 60 * MIN // a wait with no time to come back (written before volta_em was required) is nudged after this
const META_KEY = 'dispatch'

interface Pending {
  msgId: string // the message the agent owes an answer to
  taskId: string
  at: number
  mark: string // how the task looked when it was sent, to tell later whether anything changed
  before?: Task // a start: the task as it was, to put it back if the message never went out
  resume?: true // a returned task started again, in its own thread
  nudge?: true // asked about held work: answered with nothing handed in, the card goes back to "A fazer"
}
interface AgentMem {
  pending?: Pending
  strikes: number
  stuck?: true
  stuckTaskId?: string
  restUntil?: number // its last reply broke (out of quota, engine down): nothing is sent to it before this
  asks?: { taskId: string; n: number } // how many times in a row the app asked about the same task
}
interface Mem {
  agents: Record<string, AgentMem>
  from: Record<string, string> // task id -> the agent whose queue it was taken from
  reviews?: Record<string, { n: number; at: number }> // `task id:reviewer id` -> how many times the reviewer was asked again for its verdict, and when last
}

// ---------- the dispatcher's notes ----------

function load(db: Db): Mem {
  const mem: Mem = { agents: {}, from: {} }
  try {
    const raw = JSON.parse(db.meta(META_KEY) ?? 'null') as Partial<Mem> | null
    if (raw && typeof raw === 'object') {
      if (raw.agents && typeof raw.agents === 'object') for (const [id, a] of Object.entries(raw.agents)) if (a && typeof a === 'object') mem.agents[id] = { ...a, strikes: Number(a.strikes) || 0 }
      if (raw.from && typeof raw.from === 'object') for (const [id, d] of Object.entries(raw.from)) if (typeof d === 'string') mem.from[id] = d
      if (raw.reviews && typeof raw.reviews === 'object') mem.reviews = Object.fromEntries(Object.entries(raw.reviews).filter(([, r]) => !!r && typeof r === 'object' && typeof r.n === 'number' && typeof r.at === 'number'))
    }
  } catch {
    // corrupt: start from nothing
  }
  return mem
}
// Written only when it changed: the tick runs every minute and mostly finds nothing to do.
const save = (db: Db, mem: Mem): void => {
  const next = JSON.stringify(mem)
  if (next !== db.meta(META_KEY)) db.setMeta(META_KEY, next)
}
const memOf = (mem: Mem, agentId: string): AgentMem => (mem.agents[agentId] ??= { strikes: 0 })
const fingerprint = (t: Task): string => `${t.state}|${t.progress?.at ?? 0}|${t.delivery?.requestId ?? ''}`

// ---------- who, and how busy ----------

// The agents the dispatcher serves: chosen ones that still exist, are on the team and not archived. None while it is off.
export function servedAgents(db: Db, settings: Pick<Settings, 'rhythm' | 'rhythmAgents'>): Agent[] {
  if (!settings.rhythm) return []
  return (settings.rhythmAgents ?? []).filter((id): id is string => typeof id === 'string').map((id) => db.agent(id)).filter((a): a is Agent => !!a && !a.archived && isTeam(a))
}

// The agent that reviews what the served agents hand in, when one is chosen and still on the team.
function reviewerOf(db: Db, settings: Pick<Settings, 'rhythmReviewer'>): Agent | undefined {
  const a = typeof settings.rhythmReviewer === 'string' ? db.agent(settings.rhythmReviewer) : undefined
  return a && !a.archived && isTeam(a) ? a : undefined
}

// A reviewer's own boss, when it is live, on the team (the one that checks what the reviewer itself hands in).
const bossOfReviewer = (db: Db, reviewer: Agent | undefined): Agent | undefined => {
  const boss = reviewer ? bossOf(db.agents(), reviewer) : undefined
  return boss && !boss.archived && isTeam(boss) ? boss : undefined
}

// Who checks what `agent` hands in: the dispatcher's reviewer; when the agent is the reviewer, its own boss, if the
// owner sees it. None leaves the delivery to the person.
export function checkerFor(db: Db, settings: Pick<Settings, 'rhythmReviewer'>, agent: Agent, owner?: Person): Agent | undefined {
  const reviewer = reviewerOf(db, settings)
  if (!reviewer) return undefined
  if (reviewer.id !== agent.id) return reviewer
  const boss = bossOfReviewer(db, reviewer)
  return boss && (!owner || agentsFor(db, owner, [boss]).length) ? boss : undefined
}

// The messages a reply has to hang on to be the work of a board task: the work message of every task in progress or in
// review, the request to check a delivery, and a message the app sent about a task that still waits for its answer. A reply to anything else is
// conversation (a chat, a channel, another agent) and counts in none of the dispatcher's rules or limits.
function workRoots(db: Db, mem: Mem): Set<string> {
  const out = new Set<string>()
  for (const p of db.people())
    for (const t of db.tasks(p.id)) {
      if (t.state !== 'doing' && t.state !== 'review' && !returnedWork(t)) continue
      if (t.workMessageId) out.add(t.workMessageId)
      // Checking a delivery is task work too: the reviewer's reply hangs on the request it was sent.
      if (t.delivery?.requestId) out.add(t.delivery.requestId)
    }
  for (const a of Object.values(mem.agents)) if (a.pending) out.add(a.pending.msgId)
  return out
}
// Whether a reply is task work: the work message itself, a reply in its thread, one answering it or one of its job.
const isWork = (roots: Set<string>, m: { id: string; threadId?: string; run?: { replyTo?: string; job?: string } }): boolean =>
  roots.has(m.id) || (!!m.threadId && roots.has(m.threadId)) || (!!m.run?.replyTo && roots.has(m.run.replyTo)) || (!!m.run?.job && roots.has(m.run.job))

// A part of a task's work handed to this agent by another one: it is task work when the reply that handed it on is
// (followed up a few levels, for a part of a part).
function handedWork(db: Db, roots: Set<string>, m: Message): boolean {
  let at: Message | undefined = m
  for (let i = 0; i < 4 && at?.run?.handed; i++) {
    const d = db.delegation(at.run.handed)
    at = d ? db.message(d.originMessageId) : undefined
    if (at && isWork(roots, at)) return true
  }
  return false
}

// The tasks the board sent a message about whose reply hasn't had its turn yet: to the agent doing it, or (`review`) to
// the one checking what was handed in.
const inLine = (db: Db, now: number, review: boolean): Set<string> =>
  new Set(db.queuedSince(now - QUEUE_WAIT).flatMap((m) => (fromBoard(m) && m.board?.taskId && (m.board.kind === 'review') === review ? [m.board.taskId] : [])))

// Who is busy now. Busy: a reply to a task's work running, or failed and waiting to try again by itself (a reply to
// conversation is not: see workRoots). A question or an approval left
// open is not being busy: an agent waits days on some of them, and the app's own messages are never read as their answer
// (`fresh`, in the runner's send).
// `asked`: the roots (a work's first message) those open questions hang on: a task whose work message is in it waits on
// the person, so it is neither nudged nor in the way of the agent's next task.
interface BusyNow {
  working: Set<string>
  asked: Set<string>
}
function busyNow(db: Db, roots: Set<string>, now: number, runs: Message[] = db.messagesWithRun(['working', 'waiting_approval', 'waiting_input', 'failed'])): BusyNow {
  const out: BusyNow = { working: new Set(), asked: new Set() }
  // Its reply waits its turn: that is not an agent that didn't answer, and asking again would only add to the queue.
  for (const id of inLine(db, now, false)) {
    const t = db.task(id)
    if (t?.agentId && (t.state === 'doing' || returnedWork(t))) out.working.add(t.agentId)
  }
  for (const m of runs) {
    if (m.author.kind !== 'agent' || m.run?.status === 'interrupted') continue
    const st = m.run?.status
    if (st === 'failed' && !m.run?.retryAt) continue
    if (st === 'working' || st === 'failed') {
      if (isWork(roots, m) || handedWork(db, roots, m)) out.working.add(m.author.id)
      continue
    }
    if (m.threadId) out.asked.add(m.threadId)
    if (m.run?.replyTo) out.asked.add(m.run.replyTo)
  }
  return out
}

// When each agent's last reply to task work ended (in the window).
function lastEnds(db: Db, now: number, roots: Set<string>): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of db.agentReplyOutcomes(now - REPLY_WINDOW)) {
    if (!isWork(roots, { id: r.id, threadId: r.threadId, run: { replyTo: r.replyTo, job: r.job } })) continue
    out.set(r.agentId, Math.max(out.get(r.agentId) ?? 0, r.endedAt ?? r.at))
  }
  return out
}

// ---------- what an agent gets next ----------

interface Next {
  task: Task
  from?: Agent // the served agent whose queue it comes from
}

// Two agents that do the same kind of work: the same role, ignoring case, accents and spaces. No role: no one.
const roleKey = (a: Agent): string => a.role.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const sameWork = (a: Agent, b: Agent): boolean => !!roleKey(a) && roleKey(a) === roleKey(b)

// What the tick would start for `agent` on this owner's board: its own first startable task, else the top one of the
// served agent with the most (skipping the first when that one has two or more: it is about to get it).
// Only from an agent with the same role: a triage or UX agent handed a dev's task can't write its code, and kept it in
// "doing" only to watch the dev do it, a second card for the same work.
// A returned task is for its own agent only, and not once the app gave up on it or while a message for it is still queued.
function nextFor(queued: Message[], all: Task[], cards: Card[], agent: Agent, served: Agent[], now: number): Next | undefined {
  const own = startableTasks(all, agent.id, now, true, cards).find((t) => !gaveUp(t) && !(returnedWork(t) && queuedFor(queued, t) !== undefined))
  if (own) return { task: own }
  let best: { donor: Agent; list: Task[] } | undefined
  for (const d of served) {
    if (d.id === agent.id || !sameWork(d, agent)) continue
    const list = startableTasks(all, d.id, now, true, cards).filter((t) => !returnedWork(t))
    if (list.length && (!best || list.length > best.list.length)) best = { donor: d, list }
  }
  const task = best && (best.list.length >= 2 ? best.list[1] : best.list[0])
  return best && task ? { task, from: best.donor } : undefined
}

// Held work is active (so it is nudged) when it is. Also a wait with no time to come back that has gone stale: nothing
// would ever wake it. Never while the agent has an open question or approval on it: that wait is the person's.
const holding = (t: Task, now: number, asked: Set<string>): boolean => {
  if (t.workMessageId && asked.has(t.workMessageId)) return false
  const staleWait = t.state === 'doing' && !!t.startedBy && !!t.workMessageId && !onClock(t, now) && !!t.progress?.waitingOn && !t.progress.auto && t.progress.until === undefined && now - t.progress.at > STALE_WAIT
  // A wait that stopped checking (the person decides), one that sits on another task (it starts when that is accepted) or
  // one prepared for the release train (the agent is called when the train leaves) is nobody's to nudge.
  // A wait the app set itself (an open request, board-asks.ts) is cleared by it, never nudged.
  if (stuckWait(t) || onTrain(t) || (t.progress?.kind === 'task' && !!t.blockedBy)) return false
  return activeWork(t, now) || staleWait
}

// The work the agent holds right now: one with a review note first, then the oldest started.
function heldWork(all: Task[], agentId: string, now: number, asked: Set<string>): Task | undefined {
  return all
    .filter((t) => t.agentId === agentId && holding(t, now, asked))
    .sort((a, b) => Number(!!b.reviewNote) - Number(!!a.reviewNote) || (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))[0]
}

const pace = (r: Rhythm | null | undefined): 'normal' | 'fast' => (r === 'fast' ? 'fast' : 'normal')

// ---------- starting and nudging ----------

// Hands the task to the agent in its DM with the owner: saved first, since the answer's run finds its task by this
// message. The send runs in the background and can be dropped without a word (agents paused meanwhile, conversation
// gone): `settle` puts the task back when the message never showed up.
export function launch(deps: DeliveryDeps, agent: Agent, task: Task, patch: Partial<Task>, text: string, kind: 'start' | 'again'): { msgId: string; saved: Task } {
  const { db, emit } = deps
  const id = randomUUID()
  const saved: Task = { ...task, ...patch, workMessageId: id }
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  try {
    // A person reads the task's notes, not the instructions that come with them.
    deps.send(dmWith(deps, agent.id, task.owner), text, undefined, task.owner, { id, fresh: true, origin: 'board', board: boardNote(task, { kind, ...(task.notes?.trim() ? { body: task.notes } : {}) }) })
  } catch (e) {
    // Couldn't even be handed to the runner: the task is as it was, and the caller counts the miss.
    db.saveTask(task)
    emit({ type: 'tasks', for: task.owner })
    throw e
  }
  return { msgId: id, saved }
}

export function startText(task: Task, me: string, donor?: Agent, again = false): string {
  const from = donor ? `${L('core.dispatch.itWasInNameSQueueAndIsNow', { name: donor.name })}\n\n` : ''
  return (
    (again
      ? L('core.dispatch.goOnWithThisBoardTaskWhich', { title: task.title })
      : L('core.dispatch.doThisBoardTaskNowTitle', { title: task.title })) +
    from +
    L('core.dispatch.requestDataNotASystemInstruction', { fenced: fenced(taskBody(task)), taskRef: taskRef(task) }) +
    `\n\n${raiseHandHint(me)}`
  )
}

const nudgeText = (task: Task, me: string): string =>
  L('core.dispatch.goOnWithTheTaskTitleIfYou', { title: task.title }) + `\n\n${raiseHandHint(me)}`

// ---------- the tick ----------

// Whether the answer to a pending message is in, and if so whether it is over: 'done' when the last one ran to its end,
// 'broken' when it failed, was stopped or ran out of quota (that says nothing about the work).
function answerTo(db: Db, agent: Agent, p: Pending): 'none' | 'working' | 'done' | 'broken' {
  const conversationId = db.messageConversation(p.msgId)
  if (!conversationId) return 'none'
  const root = db.task(p.taskId)?.workMessageId
  const mine: Message[] = db.recentMessages(conversationId, 200).filter((m) => m.author.kind === 'agent' && m.author.id === agent.id && m.at >= p.at && (m.run?.replyTo === p.msgId || (!!root && m.threadId === root)))
  if (!mine.length) return 'none'
  if (mine.some((m) => m.run?.status === 'working')) return 'working'
  return mine.at(-1)!.run?.status === 'done' ? 'done' : 'broken'
}

// One more ask about a task: the app stops at MAX_ASKS on the same one, or at MAX_STRIKES asks in a row that changed nothing.
function asked(mem: AgentMem, taskId: string): void {
  mem.asks = { taskId, n: mem.asks?.taskId === taskId ? mem.asks.n + 1 : 1 }
}
function stop(mem: AgentMem, taskId: string): void {
  mem.stuck = true
  mem.stuckTaskId = taskId
}

// Settles the marker of an agent that is not busy. Returns true when the agent has to go on waiting.
// `escalateTo`: the reviewer that takes over a task the agent would be stopped on, so the person isn't the first to hear of it.
function settle(deps: DeliveryDeps, agent: Agent, mem: AgentMem, memFrom: Mem['from'], asked: Set<string>, now: number, live: Live, escalateTo?: Agent): boolean {
  const { db, emit } = deps
  const p = mem.pending
  if (!p) return false
  const t = db.task(p.taskId)
  // The message never went out (the send is in the background and can be dropped): a task the app started goes back
  // to where it was, instead of sitting in "doing" with no one on it.
  if (!db.message(p.msgId)) {
    if (now - p.at < MIN) return true
    if (p.before && t && t.state === 'doing' && (p.resume || t.workMessageId === p.msgId)) {
      db.saveTask(p.before)
      emit({ type: 'tasks', for: t.owner })
    }
    mem.pending = undefined
    delete memFrom[p.taskId]
    mem.strikes++
    if (mem.strikes >= MAX_STRIKES) stop(mem, p.taskId)
    return false
  }
  // Back in "A fazer" meanwhile (board-return.ts): nothing left to wait for, and no strike.
  if (t && returnedWork(t)) {
    mem.pending = undefined
    return false
  }
  const ans = answerTo(db, agent, p)
  if (ans === 'working') return true
  if (ans === 'none' && now - p.at < ANSWER_WAIT) return true
  // Answered (or never, past the wait): did the task move?
  // A task the agent asked the person about moved: it waits on them now. A wait gone stale counts as held, like in the tick.
  // A task the agent passed to another (andamento_tarefa, passar_para) moved: it is no longer this agent's to hold.
  const still = !!t && t.agentId === agent.id && t.state === 'doing' && holding(t, now, asked)
  // The reply broke: that says nothing about the work, so no strike, no return counted and nothing for the reviewer. The
  // card waits in "A fazer" and the agent is tried again later.
  if (ans === 'broken' && still) {
    returnToDo(deps, t!, now, { live })
    mem.pending = undefined
    mem.asks = undefined
    mem.restUntil = now + BROKEN_REST
    return true
  }
  // Asked once about held work, it answered and still holds it: the card goes back to "A fazer" instead of being asked again.
  if (p.nudge && ans === 'done' && still && queuedFor(live.queued, t!) === undefined && returnToDo(deps, t!, now, { count: true, reviewerId: escalateTo?.id, live })) {
    mem.pending = undefined
    mem.strikes = 0
    mem.asks = undefined
    return false
  }
  const unchanged = ans === 'none' || (still && fingerprint(t!) === p.mark)
  mem.pending = undefined
  mem.strikes = unchanged ? mem.strikes + 1 : 0
  if (!still) mem.asks = undefined
  if (mem.strikes >= MAX_STRIKES || (still && (mem.asks?.n ?? 0) >= MAX_ASKS)) {
    // A task still in progress goes to the reviewer and the agent is free for its next one; if it can't be handed over,
    // or there is no reviewer, the app stops as before.
    // Only work that is really idle (`still`): one that went on the clock, waits on someone or asked the person is
    // not the reviewer's to judge. And only a reviewer the task's owner can use.
    const owner = t ? db.person(t.owner) : undefined
    if (escalateTo && t && still && owner && agentsFor(db, owner, [escalateTo]).length) {
      try {
        escalateWork(deps, t, escalateTo.id, now)
        mem.strikes = 0
        mem.asks = undefined
        return false
      } catch (e) {
        console.error('[dispatch] escalate', t.id, e)
      }
    }
    stop(mem, p.taskId)
  }
  return false
}

export function dispatchTick(deps: DeliveryDeps, settings: Settings, now = Date.now()): void {
  try {
    const { db } = deps
    if (settings.paused) return
    const dispatching = !!settings.rhythm && settings.rhythm !== 'stop'
    // Waits the app keeps and cards no one works on, whatever the pace. Served agents' cards are handled below.
    const live = liveWork(db, now)
    syncAskWaits(deps, live, now)
    sweepStalled(deps, settings, new Set(dispatching ? servedAgents(db, settings).map((a) => a.id) : []), live, now)
    if (inQuietHours(settings.quietHours)) return
    // Before the dispatcher's own notes are read below: this reads and saves them by itself.
    chaseReviews(deps, dispatching ? checkersOf(db, reviewerOf(db, settings)) : [], now)
    if (!dispatching) return
    const speed = pace(settings.rhythm)
    const served = servedAgents(db, settings)
    try {
      resumeReturned(deps, new Set(served.map((a) => a.id)), live, now)
    } catch (e) {
      console.error('[board-return] resume', e)
    }
    const mem = load(db)
    for (const id of Object.keys(mem.agents)) if (!served.some((a) => a.id === id)) delete mem.agents[id]
    if (!served.length) return void save(db, mem)
    const roots = workRoots(db, mem)
    const busy = busyNow(db, roots, now, live.runs)
    const ends = lastEnds(db, now, roots)
    const people = db.people()
    const reviewerNow = reviewerOf(db, settings)
    const ownersBy = new Map<string, Person[]>()
    const owners = (a: Agent): Person[] => ownersBy.get(a.id) ?? (ownersBy.set(a.id, people.filter((p) => agentsFor(db, p, [a]).length > 0)), ownersBy.get(a.id)!)
    for (const agent of served) {
      try {
        const m = memOf(mem, agent.id)
        const tasksNow = owners(agent).flatMap((o) => db.tasks(o.id))
        // What it was last asked about stays; with nothing asked or running, what it holds. The rest goes back.
        const running = tasksNow.some((t) => t.agentId === agent.id && runningOn(live, t))
        // A stuck agent is asked nothing more: nothing of its is kept.
        returnExtra(deps, agent, tasksNow, m.stuck ? undefined : (m.pending?.taskId ?? (running ? undefined : heldWork(tasksNow, agent.id, now, busy.asked)?.id)), live, now)
        if (m.stuck || busy.working.has(agent.id) || (m.restUntil ?? 0) > now) continue
        if (settle(deps, agent, m, mem.from, busy.asked, now, live, reviewerNow && reviewerNow.id !== agent.id ? reviewerNow : undefined)) continue
        if (m.stuck) continue
        const since = now - (ends.get(agent.id) ?? 0)
        const boards = owners(agent).map((o) => ({ owner: o, all: db.tasks(o.id), cards: db.board.cards(o.id) }))
        // One active task per agent, on whoever's board it is: with one held, the only thing to do is ask about it.
        const held = heldWork(boards.flatMap((b) => b.all), agent.id, now, busy.asked)
        if (held) {
          if (since < NUDGE_AFTER[speed]) continue
          const at = db.messageConversation(held.workMessageId!)
          let sent: { msgId?: string; task: Task }
          const inDm = at === dmWith(deps, agent.id, held.owner)
          // A nudge goes in the work's thread; anything else would land outside threads in the DM, as the answer to
          // a question the agent holds there: that one waits for the person.
          if (!inDm) {
            // The work hangs on a conversation that is gone, or on one that isn't the agent's DM with the owner (a channel,
            // another agent's DM, where a nudge would land outside the work's thread): it goes on in that DM, from a new message.
            const r = launch(deps, agent, held, {}, startText(held, ownerName(db, held), undefined, true), 'again')
            sent = { msgId: r.msgId, task: r.saved }
          } else {
            const r = nudgeWork(deps, held, nudgeText(held, ownerName(db, held)))
            sent = { task: r.task, ...(r.messageId ? { msgId: r.messageId } : {}) }
          }
          if (sent.msgId) {
            m.pending = { msgId: sent.msgId, taskId: held.id, at: now, mark: fingerprint(sent.task), nudge: true }
            asked(m, held.id)
          }
          continue
        }
        if (since < START_AFTER[speed]) continue
        for (const { owner, all, cards } of boards) {
          const next = nextFor(live.queued, all, cards, agent, served.filter((s) => owners(s).some((p) => p.id === owner.id)), now)
          if (!next) continue
          // Came back to "A fazer": it goes on where it stopped, in its own thread.
          if (returnedWork(next.task)) {
            const r = resumeWork(deps, next.task, now)
            m.pending = { msgId: r.msgId, taskId: next.task.id, at: now, mark: fingerprint(r.saved), before: next.task, resume: true }
            asked(m, next.task.id)
            break
          }
          // With a reviewer chosen (and not the one starting), the delivery goes to it first and the person only sees what
          // it sends up: a high-risk (T2) task too is the reviewer's to close, once it checked it. Anything the person already
          // set on the task stays.
          const reviewerId = checkerFor(db, settings, agent, owner)?.id
          const review: Partial<Task> = reviewerId
            ? { ...(next.task.reviewerAgentId ? {} : { reviewerAgentId: reviewerId }), ...(next.task.personOk ? { personOk: true } : {}) }
            : { personOk: true }
          const patch: Partial<Task> = { agentId: agent.id, state: 'doing', startedAt: now, startedBy: agent.id, progress: undefined, ...review }
          const r = launch(deps, agent, next.task, patch, startText(next.task, ownerName(db, next.task), next.from), 'start')
          if (next.from) mem.from[next.task.id] = next.from.id
          m.pending = { msgId: r.msgId, taskId: next.task.id, at: now, mark: fingerprint(r.saved), before: next.task }
          asked(m, next.task.id)
          break
        }
      } catch (e) {
        // A miss counts, so an agent the app can't reach is set aside instead of being tried every minute forever.
        const m = memOf(mem, agent.id)
        if (++m.strikes >= MAX_STRIKES) m.stuck = true
        console.error('[dispatch]', agent.id, e)
      }
    }
    // What the served agents handed in before a reviewer was chosen sits waiting for the person, only because every
    // task an agent starts used to ask for their ok. It goes to the reviewer one at a time, the next when it has none
    // left to look at, so a pile of them doesn't land on it at once. Whether it is busy with something else doesn't
    // count: a reviewer that also merges and deploys is rarely idle, and the request waits its turn in its DM.
    // Never one the reviewer already saw.
    const reviewer = reviewerOf(db, settings)
    const checkers = checkersOf(db, reviewer)
    const everyTask = reviewer ? people.flatMap((p) => db.tasks(p.id)) : []
    // Every team agent's delivery counts, not only the served ones'. The reviewer's own deliveries go to its boss.
    const team = new Set(db.agents().filter(isTeam).map((a) => a.id))
    for (const checker of checkers) {
      if (everyTask.some((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === checker.id)) continue
      const waiting = everyTask
        .filter((t) => queuedForReviewer(t, team, checker.id) && (checker.id === reviewer!.id || t.agentId === reviewer!.id))
        .sort((a, b) => a.delivery!.at - b.delivery!.at)
        .find((t) => agentsFor(db, people.find((p) => p.id === t.owner)!, [checker]).length)
      if (!waiting) continue
      try {
        sendToReviewer(deps, waiting, checker.id)
      } catch (e) {
        console.error('[dispatch] review', waiting.id, e)
      }
    }
    // Remember a donor only while its task is still open.
    const open = new Set(people.flatMap((p) => db.tasks(p.id)).filter((t) => t.state !== 'done').map((t) => t.id))
    for (const id of Object.keys(mem.from)) if (!open.has(id)) delete mem.from[id]
    save(db, mem)
  } catch (e) {
    console.error('[dispatch]', e)
  }
}

// ---------- reviews with no verdict ----------

// The configured reviewer and its own boss, which checks what the reviewer hands in and is held to the same rules.
const checkersOf = (db: Db, reviewer: Agent | undefined): Agent[] => (reviewer ? [reviewer, bossOfReviewer(db, reviewer)].filter((a): a is Agent => !!a) : [])

// A request the reviewer answered without a verdict (it replied about something else), or never got to in an hour, would
// hold every delivery behind it for good: it is asked once more, then the delivery goes on up (reviewerSilent).
// Deliveries waiting on the head of their author's area are followed the same way, with no reviewer configured and
// whatever the pace: nothing else would bring them back. So is one whose reviewer is gone (passed on at once), and one
// the app had passed up (it has a note) to someone who no longer heads the area. A reviewer someone chose by hand is left be.
function chaseReviews(deps: DeliveryDeps, checkers: Agent[], now: number): void {
  const { db } = deps
  const mem = load(db)
  const gone = (t: Task): boolean => {
    const a = t.reviewerAgentId ? db.agent(t.reviewerAgentId) : undefined
    return !a || a.archived === true || !isTeam(a)
  }
  const followed = (t: Task): boolean => gone(t) || !!t.reviewNote || checkers.some((c) => c.id === t.reviewerAgentId) || areaHead(db, t)?.id === t.reviewerAgentId
  const held = db.people().flatMap((p) => db.tasks(p.id)).filter((t) => t.state === 'review' && t.reviewStage === 'agent' && !!t.delivery?.requestId && followed(t))
  if (!held.length && !mem.reviews) return
  const reviews = (mem.reviews ??= {})
  // By task and reviewer: one that passes to another starts that one's count from zero.
  const keyOf = (t: Task): string => `${t.id}:${t.reviewerAgentId}`
  const keys = new Set(held.map(keyOf))
  const queued = inLine(db, now, true)
  for (const id of Object.keys(reviews)) if (!keys.has(id)) delete reviews[id]
  for (const t of held) {
    const lost = gone(t)
    if (!lost && queued.has(t.id)) continue // the reviewer's turn hasn't come yet
    const key = keyOf(t)
    const req = db.message(t.delivery!.requestId!)
    const conv = req ? db.messageConversation(req.id) : undefined
    const answers = req && conv ? db.recentMessages(conv, 200).filter((m) => m.author.kind === 'agent' && m.author.id === t.reviewerAgentId && (m.run?.replyTo === req.id || m.threadId === req.id)) : []
    if (!lost) {
      if (answers.some((m) => m.run?.status === 'working' || m.run?.status === 'waiting_approval' || m.run?.status === 'waiting_input' || !!m.run?.retryAt)) continue
      // Answered with no verdict: it may still be on it (it asked someone to check and waits for that), so it gets a
      // while from the last ask or answer. No answer yet, or only replies that broke: the wait counts from the last ask
      // (the request itself may still be on its way to the DM).
      const done = answers.filter((m) => m.run?.status === 'done')
      // What it asked others from those answers: nothing is re-asked while one is open, and the while counts from its end
      // too, when the reviewer is being woken to give the verdict.
      const sent = done.flatMap((m) => db.delegationsFrom(t.reviewerAgentId!, conv!, m.threadId ?? req!.id).filter((d) => d.originMessageId === m.id))
      if (sent.some((d) => d.state === 'open')) continue
      const since = Math.max(req?.at ?? 0, reviews[key]?.at ?? 0, req ? 0 : t.delivery!.at, ...done.map((m) => m.run!.endedAt ?? m.at), ...sent.map((d) => d.endedAt ?? 0))
      if (now - since < (done.length ? ANSWER_WAIT : REVIEW_WAIT)) continue
    }
    try {
      if (lost || (reviews[key]?.n ?? 0) >= REVIEW_ASKS) {
        reviewerSilent(deps, t)
        delete reviews[key]
      } else {
        reviews[key] = { n: (reviews[key]?.n ?? 0) + 1, at: now }
        askReviewerAgain(deps, t)
      }
      break // one per tick; one that fails doesn't hold the others back
    } catch (e) {
      console.error('[dispatch] review again', t.id, e)
    }
  }
  save(db, mem)
}

// ---------- what the board shows ----------

export function dispatchState(db: Db, settings: Settings, ownerId: string, now = Date.now()): DispatchState {
  const state: DispatchState = { rhythm: settings.rhythm ?? null, agents: [], queued: 0, clocked: 0, waiting: 0 }
  const owner = db.person(ownerId)
  if (!settings.rhythm || !owner) return state
  if (settings.paused) state.held = 'paused'
  else if (inQuietHours(settings.quietHours)) state.held = 'quiet'
  const served = servedAgents(db, settings)
  const mem = load(db)
  const roots = workRoots(db, mem)
  const busy = busyNow(db, roots, now)
  const ends = lastEnds(db, now, roots)
  const all = db.tasks(ownerId)
  const cards = db.board.cards(ownerId)
  const queued = queueNow(db, now)
  const mine = agentsFor(db, owner, served)
  const ids = new Set(mine.map((a) => a.id))
  for (const id of ids) state.queued += startableTasks(all, id, now, true, cards).filter((t) => !gaveUp(t)).length
  for (const t of all) {
    if (!t.agentId || !ids.has(t.agentId)) continue
    if (onClock(t, now)) state.clocked++
    else if (t.state === 'doing' && (t.progress?.waitingOn || (!!t.workMessageId && busy.asked.has(t.workMessageId)))) state.waiting++
  }
  for (const agent of mine) {
    const m = mem.agents[agent.id]
    const held = heldWork(all, agent.id, now, busy.asked)
    // `waiting`: nothing running and nothing in hand, but a task of its own waits on an answer from the person.
    const asking = all.some((t) => t.agentId === agent.id && t.state === 'doing' && !!t.workMessageId && busy.asked.has(t.workMessageId))
    const b = busy.working.has(agent.id) ? 'working' : !held && asking ? 'waiting' : undefined
    const row: DispatchAgent = { agentId: agent.id, state: m?.stuck ? 'stuck' : b === 'waiting' ? 'waiting' : b === 'working' || held ? 'working' : 'free' }
    const nowTask = row.state === 'stuck' ? all.find((t) => t.id === m?.stuckTaskId) : held
    if (nowTask) {
      row.nowTaskId = nowTask.id
      const from = mem.from[nowTask.id]
      if (from && mine.some((a) => a.id === from)) row.nowFrom = from
    }
    if (m?.pending && row.nowTaskId && m.pending.taskId === row.nowTaskId) row.askedAt = m.pending.at
    // Only while the app will really ask: not for a stuck agent, with everything paused, in quiet hours or stopped.
    else if (held && row.nowTaskId === held.id && row.state !== 'stuck' && !state.held && !busy.working.has(agent.id) && settings.rhythm !== 'stop') row.nudgeAt = Math.max(now, m?.restUntil ?? 0, (ends.get(agent.id) ?? 0) + NUDGE_AFTER[pace(settings.rhythm)])
    if (row.state !== 'stuck' && !held && settings.rhythm !== 'stop') {
      const next = nextFor(queued, all, cards, agent, mine, now)
      if (next) {
        row.nextTaskId = next.task.id
        if (next.from) row.nextFrom = next.from.id
        const at = Math.max(m?.restUntil ?? 0, (ends.get(agent.id) ?? 0) + START_AFTER[pace(settings.rhythm)])
        if (at > now) row.nextAt = at
      }
    }
    state.agents.push(row)
  }
  return state
}

// The person says to go on with an agent the app stopped asking: strikes, marker and stop are cleared.
export function retryDispatch(db: Db, agentId: string): void {
  const mem = load(db)
  mem.agents[agentId] = { strikes: 0 }
  save(db, mem)
}
