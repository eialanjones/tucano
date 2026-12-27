// A card in "Fazendo" has someone on it. Work whose turn ended without a hand-in, or whose wait is over while its agent is on
// another task, goes back to "A fazer" (progress.back), keeping its thread, its delivery history and its reviewer. Its
// own agent goes on from there later: by the dispatcher (src/core/dispatch.ts), by the person ("Continuar"), or by any run
// of that agent in the task's thread (backToDoing).
import { L } from '../shared/lang'
import { activeWork, askPending, carriedBack, gaveUp, isPause, lastNews, MAX_BACKS, MAX_PROGRESS_TEXT, onClock, returnedWork } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import { isTeam, type Agent, type Message, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import { taskRef } from './board-sight'
import type { Db } from './db'
import { batchNote, batchWith, resumeBatchText, saveWithBatch, startBatchText } from './board-batch'
import { escalateAll, lastSaid, nudgeWork, oneLine, ownerName, type DeliveryDeps } from './delivery'
import { launch, startText } from './dispatch'
import { raiseHandHint } from './raise-hand'
import { checkerFor } from './review-split'

const MIN = 60_000
const JUST_NOW = 2 * MIN // work with news this recent is left alone: its next run may not show yet
const QUEUE_GRACE = 5 * MIN // a message queued longer than this, for an agent busy elsewhere, means the card can wait in "A fazer"
const IDLE_WAIT = 10 * MIN // for agents the dispatcher does not serve
const QUEUE_LOOKBACK = 7 * 24 * 60 * MIN
const RESUME_KEY = 'resumes' // db.meta: how often the app resumed each returned card in the current day
const RESUME_GAP = 30 * MIN
const RESUME_WINDOW = 24 * 60 * MIN
const MAX_RESUMES = 8 // per card in each RESUME_WINDOW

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

// The replies still going on work the board handed out that nobody holds any more (its last task was just sent back to
// A fazer). None while another task of the batch goes on, nor for work that began in a conversation (a question asked on
// a card included): that reply is a person's.
export function repliesLeftOver(db: Db, was: Task, now: number): string[] {
  const root = was.workMessageId
  const board = root ? db.message(root)?.board : undefined
  if (!root || !board || board.kind === 'question') return []
  if (db.tasks(was.owner).some((t) => t.workMessageId === root && t.state === 'doing')) return []
  return liveWork(db, now).runs.filter((m) => m.author.kind === 'agent' && m.author.id === was.agentId && (m.threadId === root || m.run?.replyTo === root)).map((m) => m.id)
}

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
  const own = new Set(batchWith(db, task).map((t) => t.id)) // its batch is the same work, not another
  return db.people().some((p) => db.tasks(p.id).some((t) => !own.has(t.id) && t.agentId === task.agentId && t.state === 'doing' && !!t.workMessageId && (runningOn(live, t) || queuedFor(live.queued, t) !== undefined)))
}

// Work that may leave "Fazendo": an agent's, with no wait, nothing running or asked on it, and no changes that wait for the hours to be told.
function canReturn(live: Live, t: Task): boolean {
  if (t.state !== 'doing' || !t.agentId || !t.workMessageId || t.personId || t.routineId || t.suggestedBy || t.blockedBy || t.delivery?.held) return false
  const p = t.progress
  if (p?.waitingOn || p?.until !== undefined || p?.stuckAt !== undefined) return false
  return !live.open.has(t.workMessageId)
}

// Takes the card back to "A fazer" with where it stopped. `count`: its agent ended a turn there without handing in; at
// MAX_BACKS of those, the reviewer takes it over (when there is one). The tasks of its batch go back with it, all or
// none. Returns the task as saved, or undefined when it can't go.
export function returnToDo(deps: DeliveryDeps, task: Task, now: number, opts: { count?: boolean; reviewerId?: string | undefined; live: Live }): Task | undefined {
  const { db, emit } = deps
  const group = batchWith(db, task)
  if (!group.every((t) => canReturn(opts.live, t))) return undefined
  const owner = db.person(task.owner)
  const reviewer = opts.count && opts.reviewerId ? db.agent(opts.reviewerId) : undefined
  const usable = !!reviewer && !!owner && agentsFor(db, owner, [reviewer]).length > 0
  const backs = (t: Task): number => (t.progress?.back ?? 0) + (opts.count ? 1 : 0)
  // Those the agent gave up on too many times go to the reviewer, in one request.
  const spent = usable ? group.filter((t) => backs(t) >= MAX_BACKS) : []
  const done = new Map<string, Task>()
  if (spent.length) {
    try {
      const sent = escalateAll(deps, spent.map((t) => ({ ...t, progress: { text: t.progress?.text ?? '', at: now, back: backs(t) } })), reviewer!.id, now)
      sent.forEach((t) => done.set(t.id, t))
    } catch (e) {
      console.error('[board-return] escalate', task.id, e)
    }
  }
  const rest = group.filter((t) => !done.has(t.id))
  const saved = rest.map((t): Task => {
    const p = t.progress
    const root = t.workMessageId!
    const conversationId = db.messageConversation(root)
    const said = p?.text.trim() || (conversationId ? (lastSaid(db, conversationId, root, t.agentId) ?? '') : '')
    // The wait's kind, about, rounds and start stay: the same wait renewed later must not look new.
    return {
      ...t,
      state: undefined,
      askedAt: undefined,
      progress: { text: oneLine(said, MAX_PROGRESS_TEXT), at: now, back: backs(t), ...(p?.kind ? { kind: p.kind } : {}), ...(p?.about ? { about: p.about } : {}), ...(p?.rounds !== undefined ? { rounds: p.rounds } : {}), ...(p?.since !== undefined ? { since: p.since } : {}) }
    }
  })
  if (saved.length) {
    db.tx(() => saved.forEach((t) => db.saveTask(t)))
    emit({ type: 'tasks', for: task.owner })
  }
  saved.forEach((t) => done.set(t.id, t))
  return done.get(task.id)
}

// The returned card as work again. The note is left behind; the count of returns stays.
const resumed = (task: Task, now: number): Task => ({ ...task, state: 'doing', startedAt: task.startedAt ?? now, startedBy: task.agentId, progress: { ...task.progress, ...carriedBack(task.progress), text: '', at: now } })

// A run of the task's agent in the task's thread puts a returned card back in "Fazendo", so it can hand in or give news.
export function backToDoing(db: Db, emit: (e: CoreEvent) => void, task: Task, agentId: string, now = Date.now()): Task {
  if (!returnedWork(task) || task.agentId !== agentId) return task
  const [saved, ...mates] = batchWith(db, task).map((t) => resumed(t, now))
  db.tx(() => [saved!, ...mates].forEach((t) => db.saveTask(t)))
  emit({ type: 'tasks', for: task.owner })
  return saved!
}

// Tells the agent to go on from where it stopped, in the same thread (a new one when that is gone). The tasks of its
// batch that can still go on go with it, in one message; `rest`: those, as saved. `only`: which of those may go now.
export function resumeWork(deps: DeliveryDeps, task: Task, now = Date.now(), only?: (t: Task) => boolean): { msgId: string; saved: Task; rest: { task: Task; before: Task }[] } {
  const { db, emit } = deps
  const agent = db.agent(task.agentId!)!
  const owner = ownerName(db, task)
  const before = batchWith(db, task).filter((t) => t.id === task.id || (!gaveUp(t) && (!only || only(t))))
  const all = before.map((t) => resumed(t, now))
  const [saved, ...mates] = all as [Task, ...Task[]]
  const note = task.progress?.text.trim()
  const noted = note ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${oneLine(note, MAX_PROGRESS_TEXT).replace(/[<>]{3,}/g, ' ')}\nNOTA>>>\n\n` : ' '
  saveWithBatch(db, all)
  emit({ type: 'tasks', for: task.owner })
  const out = (msgId: string, lead: Task): { msgId: string; saved: Task; rest: { task: Task; before: Task }[] } => ({ msgId, saved: lead, rest: mates.map((t, i) => ({ task: db.task(t.id) ?? t, before: before[i + 1]! })) })
  const words = mates.length ? resumeBatchText(before, owner) : `${L('core.dispatch.goOnAfterReturn', { title: task.title, noted })}\n\n${raiseHandHint(owner)}`
  try {
    if (db.messageConversation(task.workMessageId!)) {
      const r = nudgeWork(deps, saved, words, mates.length ? { kind: 'again', ...batchNote(all) } : { kind: 'again', ...(note ? { body: note } : {}) }, mates.length > 0)
      if (r.messageId) return out(r.messageId, r.task)
    }
    // A new thread has none of the history: the tasks go in full, with what was noted on each.
    const notes = before.flatMap((t) => (t.progress?.text.trim() ? [`[${taskRef(t)}] ${oneLine(t.progress.text, MAX_PROGRESS_TEXT).replace(/[<>]{3,}/g, ' ')}`] : []))
    const kept = notes.length ? `\n\n${L('core.delivery.whatYouHadNotedDataNotAn')}\n<<<NOTA\n${notes.join('\n')}\nNOTA>>>` : ''
    const text = mates.length ? `${startBatchText(db, all, owner, undefined, true)}${kept}` : `${startText(saved, owner, undefined, true)}${noted}`
    const r = launch(deps, agent, saved, {}, text, 'again', mates.map((t) => ({ task: t, patch: {} })))
    return out(r.msgId, r.saved)
  } catch (e) {
    saveWithBatch(db, before)
    emit({ type: 'tasks', for: task.owner })
    throw e
  }
}

// A served agent works on one task (or one batch): its other plain ones in "Fazendo" go back, so there are never several.
// `keep`: what it was last asked about, else what it holds. Being set aside like this doesn't count as a return.
export function returnExtra(deps: DeliveryDeps, agent: Agent, tasks: Task[], keep: ReadonlySet<string>, live: Live, now: number): void {
  const ours = (t: Task): boolean => t.agentId === agent.id && !!t.startedBy && activeWork(t, now) && !runningOn(live, t)
  for (const listed of tasks) {
    if (!ours(listed)) continue
    // Read again: a batch goes back whole, with its first task.
    const t = deps.db.task(listed.id)
    if (!t || !ours(t)) continue
    const group = batchWith(deps.db, t)
    const queued = queuedFor(live.queued, t)
    // Queued: it goes back only when its turn is far (the agent is on something else); else it is about to run.
    if (queued !== undefined) {
      if (now - queued < QUEUE_GRACE || !live.busy.has(agent.id)) continue
    } else if (group.some((x) => keep.has(x.id) || now - lastNews(x) < JUST_NOW || askPending(x, now))) continue
    returnToDo(deps, t, now, { live })
  }
}

// When the agent's last reply on the task ended, whether it ran to its end (not failed, stopped or out of quota), and
// whether a person stopped it (`cancelled`: the app ended it, with the request it worked on).
function lastReply(db: Db, t: Task): { at: number; ok: boolean; stopped: boolean } | undefined {
  const root = t.workMessageId!
  const conversationId = db.messageConversation(root)
  if (!conversationId) return undefined
  const last = db.recentMessages(conversationId, 200).filter((m) => m.author.kind === 'agent' && m.author.id === t.agentId && (m.id === root || m.threadId === root || m.run?.replyTo === root)).at(-1)
  return last && { at: last.run?.endedAt ?? last.at, ok: last.run?.status === 'done', stopped: last.run?.status === 'stopped' && !last.run.cancelled }
}

// Work no one will nudge (an agent the dispatcher does not serve, or one the person started): back to "A fazer" after a
// while with nothing running. It waits there for the person's "Continuar".
export function sweepStalled(deps: DeliveryDeps, settings: Settings, served: ReadonlySet<string>, live: Live, now: number): void {
  const { db } = deps
  for (const p of db.people())
    for (const listed of db.tasks(p.id)) {
      if (listed.state !== 'doing' || !listed.agentId || !listed.workMessageId) continue
      // Read again: a batch goes back whole, with its first task.
      const t = db.task(listed.id)
      if (!t) continue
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

type Resumes = Record<string, { n: number; from: number; at: number }> // task id -> resumes in the window, when the window started, and when the last one was

function loadResumes(db: Db): Resumes {
  try {
    const raw = JSON.parse(db.meta(RESUME_KEY) ?? 'null') as Resumes | null
    if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).filter(([, r]) => !!r && [r.n, r.from, r.at].every((v) => typeof v === 'number' && Number.isFinite(v))))
  } catch {
    // corrupt: start from nothing
  }
  return {}
}

// Resumes counted in the card's current window: none once that window is over (the count starts again at its next resume).
const resumesNow = (r: Resumes[string], now: number): number => (now - r.from >= RESUME_WINDOW ? 0 : r.n)

// Work sent back to "A fazer" for an agent the dispatcher does not serve would wait there for ever: once the agent is
// free, it goes on with its oldest such card (one per tick), never with a new task or one a person started. A reply that
// breaks counts no return (sweepStalled), so the resumes are counted here: spaced out, at most MAX_RESUMES a day, and
// past that the card waits for the person's "Continuar". A card whose last reply a person stopped is not resumed.
export function resumeReturned(deps: DeliveryDeps, served: ReadonlySet<string>, live: Live, now: number): void {
  const { db } = deps
  const tries = loadResumes(db)
  const people = db.people()
  const tasks = people.flatMap((p) => db.tasks(p.id))
  const byId = new Map(tasks.map((t) => [t.id, t]))
  for (const id of Object.keys(tries)) if (!byId.get(id) || byId.get(id)!.state === 'done') delete tries[id]
  const save = (): void => {
    const next = JSON.stringify(tries)
    if (next !== (db.meta(RESUME_KEY) ?? '{}')) db.setMeta(RESUME_KEY, next)
  }
  for (const agent of db.agents()) {
    if (served.has(agent.id) || agent.archived || !isTeam(agent) || live.busy.has(agent.id)) continue
    try {
      // One at a time: an agent with work of its own that is not asking anything gets no returned card meanwhile.
      if (tasks.some((t) => t.agentId === agent.id && activeWork(t, now) && !openOn(live, t))) continue
      const sees = new Set(people.filter((p) => agentsFor(db, p, [agent]).length > 0).map((p) => p.id))
      const candidates = tasks
        .filter((t) => {
          if (t.agentId !== agent.id || t.startedBy !== agent.id || !sees.has(t.owner)) return false
          if (!returnedWork(t) || isPause(t) || gaveUp(t) || onClock(t, now) || queuedFor(live.queued, t) !== undefined) return false
          if (t.blockedBy && byId.has(t.blockedBy) && byId.get(t.blockedBy)!.state !== 'done') return false
          const r = tries[t.id]
          return !r || (resumesNow(r, now) < MAX_RESUMES && now - r.at >= RESUME_GAP)
        })
        .sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))
      // The first one a person did not stop: its last reply is read only for the cards up to it.
      const next = candidates.find((t) => !lastReply(db, t)?.stopped)
      if (!next || holderBusy(db, next, live)) continue
      // Counted before it is tried: one that fails to send must not be tried again every minute.
      // Every task of its batch counts it: any of them could lead the next one.
      for (const { id } of batchWith(db, next)) {
        const prev = tries[id]
        tries[id] = prev && now - prev.from < RESUME_WINDOW ? { n: prev.n + 1, from: prev.from, at: now } : { n: 1, from: now, at: now }
      }
      save()
      resumeWork(deps, next, now)
    } catch (e) {
      console.error('[board-return] resume', agent.id, e)
    }
  }
  save()
}
