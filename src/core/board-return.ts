// A card in "Fazendo" has someone on it. Work whose turn ended without a hand-in, or whose wait is over while its agent is on
// another task, goes back to "A fazer" (progress.back), keeping its thread, its delivery history and its reviewer. Its
// own agent goes on from there later: by the dispatcher (src/core/dispatch.ts), by the person ("Continuar"), or by any run
// of that agent in the task's thread (backToDoing).
import { L } from '../shared/lang'
import { activeWork, askPending, carriedBack, gaveUp, lastNews, MAX_BACKS, MAX_PROGRESS_TEXT, onClock, returnedWork } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import { isTeam, type Agent, type Message, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import type { Db } from './db'
import { escalateWork, lastSaid, nudgeWork, oneLine, ownerName, type DeliveryDeps } from './delivery'
import { checkerFor, launch, startText } from './dispatch'
import { raiseHandHint } from './raise-hand'

const MIN = 60_000
const JUST_NOW = 2 * MIN // work with news this recent is left alone: its next run may not show yet
const QUEUE_GRACE = 5 * MIN // a message queued longer than this, for an agent busy elsewhere, means the card can wait in "A fazer"
const IDLE_WAIT = 10 * MIN // for agents the dispatcher does not serve
const QUEUE_LOOKBACK = 7 * 24 * 60 * MIN
const RESUME_KEY = 'resumes' // db.meta: how often the app resumed each returned card with nothing to show for it
const RESUME_GAP = 30 * MIN
const MAX_RESUMES = 5

// What is going on right now, read once per pass. Keys are the messages a reply hangs on (itself, its thread, what it answers,
// its job), values who replies there. `running`: working, about to try again or just cut by a restart. `open`: that, or
// waiting on a question or an approval (the card stays, but the agent is free). `queued`: messages still waiting their turn.
export interface Live {
  running: Map<string, Set<string>>
  open: Map<string, Set<string>>
  busy: Set<string> // agents with a reply running, on anything
  queued: Message[]
  runs: Message[] // the replies all this was read from
}
export const queueNow = (db: Db, now: number): Message[] => db.queuedSince(now - QUEUE_LOOKBACK)
export function liveWork(db: Db, now: number): Live {
  const live: Live = { running: new Map(), open: new Map(), busy: new Set(), queued: queueNow(db, now), runs: db.liveRuns(now - IDLE_WAIT) }
  const add = (map: Map<string, Set<string>>, key: string, who: string): void => void (map.get(key) ?? map.set(key, new Set()).get(key)!).add(who)
  for (const m of live.runs) {
    const run = m.run
    if (m.author.kind !== 'agent' || !run) continue
    const asking = run.status === 'waiting_approval' || run.status === 'waiting_input'
    for (const k of [m.id, m.threadId, run.replyTo, run.job]) {
      if (!k) continue
      add(live.open, k, m.author.id)
      if (!asking) add(live.running, k, m.author.id)
    }
    if (!asking) live.busy.add(m.author.id)
  }
  return live
}
const on = (map: Map<string, Set<string>>, t: Task): boolean => !!t.workMessageId && !!t.agentId && !!map.get(t.workMessageId)?.has(t.agentId)
export const runningOn = (live: Live, t: Task): boolean => on(live.running, t)
export const openOn = (live: Live, t: Task): boolean => on(live.open, t)

// When the oldest message still waiting its turn on this task was written; undefined with none queued.
export function queuedFor(queued: Message[], t: Task): number | undefined {
  const root = t.workMessageId
  return queued.find((m) => m.board?.taskId === t.id || (!!root && (m.id === root || m.threadId === root)))?.at
}

// Whether the agent is on another task of its own right now: running it, with a message queued for it, or (`woken`) just sent one.
// An open question or approval there doesn't count: the agent is free.
export function holderBusy(db: Db, task: Task, live: Live, woken?: ReadonlySet<string>): boolean {
  if (!task.agentId) return false
  if (woken?.has(task.agentId)) return true
  return db.people().some((p) => db.tasks(p.id).some((t) => t.id !== task.id && t.agentId === task.agentId && t.state === 'doing' && !!t.workMessageId && (runningOn(live, t) || queuedFor(live.queued, t) !== undefined)))
}

// Work that may leave "Fazendo": an agent's, with no wait, and nothing running or asked on it.
function canReturn(live: Live, t: Task): boolean {
  if (t.state !== 'doing' || !t.agentId || !t.workMessageId || t.personId || t.routineId || t.suggestedBy || t.blockedBy) return false
  const p = t.progress
  if (p?.waitingOn || p?.until !== undefined || p?.stuckAt !== undefined) return false
  return !live.open.has(t.workMessageId)
}

// Takes the card back to "A fazer" with where it stopped. `count`: its agent ended a turn there without handing in; at
// MAX_BACKS of those, the reviewer takes it over (when there is one). Returns the task as saved, or undefined when it can't go.
export function returnToDo(deps: DeliveryDeps, task: Task, now: number, opts: { count?: boolean; reviewerId?: string | undefined; live: Live }): Task | undefined {
  const { db, emit } = deps
  if (!canReturn(opts.live, task)) return undefined
  const p = task.progress
  const back = (p?.back ?? 0) + (opts.count ? 1 : 0)
  const root = task.workMessageId!
  const conversationId = db.messageConversation(root)
  const said = p?.text.trim() || (conversationId ? (lastSaid(db, conversationId, root, task.agentId) ?? '') : '')
  const owner = db.person(task.owner)
  const reviewer = opts.count && back >= MAX_BACKS && opts.reviewerId ? db.agent(opts.reviewerId) : undefined
  if (reviewer && owner && agentsFor(db, owner, [reviewer]).length) {
    try {
      return escalateWork(deps, { ...task, progress: { text: p?.text ?? '', at: now, back } }, reviewer.id, now)
    } catch (e) {
      console.error('[board-return] escalate', task.id, e)
    }
  }
  // The wait's kind, about, rounds and start stay: the same wait renewed later must not look new.
  const saved: Task = {
    ...task,
    state: undefined,
    askedAt: undefined,
    progress: { text: oneLine(said, MAX_PROGRESS_TEXT), at: now, back, ...(p?.kind ? { kind: p.kind } : {}), ...(p?.about ? { about: p.about } : {}), ...(p?.rounds !== undefined ? { rounds: p.rounds } : {}), ...(p?.since !== undefined ? { since: p.since } : {}) }
  }
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  return saved
}

// The returned card as work again. The note is left behind; the count of returns stays.
const resumed = (task: Task, now: number): Task => ({ ...task, state: 'doing', startedAt: task.startedAt ?? now, startedBy: task.agentId, progress: { ...task.progress, ...carriedBack(task.progress), text: '', at: now } })

// A run of the task's agent in the task's thread puts a returned card back in "Fazendo", so it can hand in or give news.
export function backToDoing(db: Db, emit: (e: CoreEvent) => void, task: Task, agentId: string, now = Date.now()): Task {
  if (!returnedWork(task) || task.agentId !== agentId) return task
  const saved = resumed(task, now)
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  return saved
}

// Tells the agent to go on from where it stopped, in the same thread (a new one when that is gone).
export function resumeWork(deps: DeliveryDeps, task: Task, now = Date.now()): { msgId: string; saved: Task } {
  const { db, emit } = deps
  const agent = db.agent(task.agentId!)!
  const owner = ownerName(db, task)
  const note = task.progress?.text.trim()
  const noted = note ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${oneLine(note, MAX_PROGRESS_TEXT).replace(/[<>]{3,}/g, ' ')}\nNOTA>>>\n\n` : ' '
  const saved = resumed(task, now)
  db.saveTask(saved)
  emit({ type: 'tasks', for: task.owner })
  try {
    if (db.messageConversation(task.workMessageId!)) {
      const r = nudgeWork(deps, saved, `${L('core.dispatch.goOnAfterReturn', { title: task.title, noted })}\n\n${raiseHandHint(owner)}`, { kind: 'again', ...(note ? { body: note } : {}) })
      if (r.messageId) return { msgId: r.messageId, saved: r.task }
    }
    const r = launch(deps, agent, saved, {}, `${startText(saved, owner, undefined, true)}${noted}`, 'again')
    return { msgId: r.msgId, saved: r.saved }
  } catch (e) {
    db.saveTask(task)
    emit({ type: 'tasks', for: task.owner })
    throw e
  }
}

// A served agent works on one task: its other plain ones in "Fazendo" go back, so there are never several. `keep`: the one
// it was last asked about, else the one it holds. Being set aside like this doesn't count as a return.
export function returnExtra(deps: DeliveryDeps, agent: Agent, tasks: Task[], keep: string | undefined, live: Live, now: number): void {
  for (const t of tasks) {
    if (t.agentId !== agent.id || !t.startedBy || !activeWork(t, now) || runningOn(live, t)) continue
    const queued = queuedFor(live.queued, t)
    // Queued: it goes back only when its turn is far (the agent is on something else); else it is about to run.
    if (queued !== undefined) {
      if (now - queued < QUEUE_GRACE || !live.busy.has(agent.id)) continue
    } else if (t.id === keep || now - lastNews(t) < JUST_NOW || askPending(t, now)) continue
    returnToDo(deps, t, now, { live })
  }
}

// When the agent's last reply on the task ended, and whether it ran to its end (not failed, stopped or out of quota).
function lastReply(db: Db, t: Task): { at: number; ok: boolean } | undefined {
  const root = t.workMessageId!
  const conversationId = db.messageConversation(root)
  if (!conversationId) return undefined
  const last = db.recentMessages(conversationId, 200).filter((m) => m.author.kind === 'agent' && m.author.id === t.agentId && (m.id === root || m.threadId === root || m.run?.replyTo === root)).at(-1)
  return last && { at: last.run?.endedAt ?? last.at, ok: last.run?.status === 'done' }
}

// Work no one will nudge (an agent the dispatcher does not serve, or one the person started): back to "A fazer" after a
// while with nothing running. It waits there for the person's "Continuar".
export function sweepStalled(deps: DeliveryDeps, settings: Settings, served: ReadonlySet<string>, live: Live, now: number): void {
  const { db } = deps
  for (const p of db.people())
    for (const t of db.tasks(p.id)) {
      try {
        if (t.state !== 'doing' || !t.agentId || !t.workMessageId || (served.has(t.agentId) && t.startedBy)) continue
        if (!canReturn(live, t) || askPending(t, now)) continue
        const queued = queuedFor(live.queued, t)
        if (queued !== undefined) {
          if (now - queued >= QUEUE_GRACE && live.busy.has(t.agentId)) returnToDo(deps, t, now, { live })
          continue
        }
        if (now - lastNews(t) < IDLE_WAIT) continue
        const replied = lastReply(db, t)
        if (replied && now - replied.at < IDLE_WAIT) continue
        const agent = db.agent(t.agentId)
        returnToDo(deps, t, now, { live, count: replied?.ok === true, reviewerId: agent ? checkerFor(db, settings, agent, p)?.id : undefined })
      } catch (e) {
        console.error('[board-return]', t.id, e)
      }
    }
}

// ---------- agents the dispatcher does not serve ----------

type Resumes = Record<string, { n: number; at: number }> // task id -> attempts, and when the last one was

function loadResumes(db: Db): Resumes {
  try {
    const raw = JSON.parse(db.meta(RESUME_KEY) ?? 'null') as Resumes | null
    if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).filter(([, r]) => !!r && typeof r.n === 'number' && typeof r.at === 'number'))
  } catch {
    // corrupt: start from nothing
  }
  return {}
}

// Whether the card moved since the app resumed it: handed in, or a note of the agent's on work in "Fazendo". A resumed
// card starts with an empty note, and one back in "A fazer" may carry the agent's last words (returnToDo): neither is news.
const movedSince = (t: Task, at: number): boolean =>
  t.state === 'review' || (t.delivery?.at ?? 0) > at || (t.state === 'doing' && !t.progress?.auto && !!t.progress?.text.trim() && t.progress.at > at)

// Work sent back to "A fazer" for an agent the dispatcher does not serve would wait there for ever: once the agent is
// free, it goes on with its oldest such card (one per tick), never with a new task or one a person started. A reply that
// breaks counts no return (sweepStalled), so the attempts are counted here: spaced out, and past MAX_RESUMES the card
// waits for the person's "Continuar".
export function resumeReturned(deps: DeliveryDeps, served: ReadonlySet<string>, now: number): void {
  const { db } = deps
  const tries = loadResumes(db)
  const people = db.people()
  const tasks = people.flatMap((p) => db.tasks(p.id))
  const byId = new Map(tasks.map((t) => [t.id, t]))
  for (const [id, r] of Object.entries(tries)) {
    const t = byId.get(id)
    if (!t || t.state === 'done') delete tries[id]
    // News starts the count over; the gap since the last resume still holds.
    else if (movedSince(t, r.at)) r.n = 0
  }
  const save = (): void => {
    const next = JSON.stringify(tries)
    if (next !== (db.meta(RESUME_KEY) ?? '{}')) db.setMeta(RESUME_KEY, next)
  }
  const live = liveWork(db, now)
  for (const agent of db.agents()) {
    if (served.has(agent.id) || agent.archived || !isTeam(agent) || live.busy.has(agent.id)) continue
    try {
      const sees = new Set(people.filter((p) => agentsFor(db, p, [agent]).length > 0).map((p) => p.id))
      const next = tasks
        .filter((t) => {
          if (t.agentId !== agent.id || t.startedBy !== agent.id || !sees.has(t.owner)) return false
          if (!returnedWork(t) || gaveUp(t) || onClock(t, now) || queuedFor(live.queued, t) !== undefined) return false
          if (t.blockedBy && byId.has(t.blockedBy) && byId.get(t.blockedBy)!.state !== 'done') return false
          const r = tries[t.id]
          return !r || (r.n < MAX_RESUMES && now - r.at >= RESUME_GAP)
        })
        .sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))[0]
      if (!next || holderBusy(db, next, live)) continue
      // Counted before it is tried: one that fails to send must not be tried again every minute.
      tries[next.id] = { n: (tries[next.id]?.n ?? 0) + 1, at: now }
      save()
      resumeWork(deps, next, now)
    } catch (e) {
      console.error('[board-return] resume', agent.id, e)
    }
  }
  save()
}
