// The dispatcher's part of the checking (src/core/dispatch.ts calls these each tick): requests the reviewer answered without
// a verdict or never got to, deliveries that waited for the board's hours, and old ones still waiting for the person.
import { checkersIn } from '../shared/board-now'
import { checkersLeft } from './board-pace'
import { queuedForReviewer } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import { isTeam, type Agent, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import { hoursLet, waitsForHours } from './board-sight'
import { askReviewerAgain, areaHead, reviewerSilent, sendToReviewer, type DeliveryDeps } from './delivery'
import { routeAll, sendBack } from './delivery-route'
import { inLine, load, save } from './dispatch'
import { bossOfReviewer, checkerFor, liveAgent, splitReviews } from './review-split'
import type { Db } from './db'

const MIN = 60_000
const REVIEW_WAIT = 60 * MIN // a review request the reviewer never got to (its DM is busy) is asked again after this
const REVIEW_ASKS = 3 // asked again this many times; then the delivery goes to the area's head, or the person
const ANSWER_WAIT = 15 * MIN // an answer with no verdict: a while before it is asked again
const QUEUE_WAIT = 3 * 60 * MIN // a request still in the queue of replies is waited for this long

// A checker and its own boss, which checks what the reviewer hands in and is held to the same rules.
export const checkersOf = (db: Db, reviewer: Agent | undefined): Agent[] => (reviewer ? [reviewer, bossOfReviewer(db, reviewer)].filter((a): a is Agent => !!a) : [])

// Who was taken off the list: what they still have in review is followed like the others', so it isn't left there for good.
const LEFT_KEY = 'boardCheckersLeft'
function leftList(db: Db): string[] {
  try {
    const raw: unknown = JSON.parse(db.meta(LEFT_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

// Everyone on the list, who left it, and their bosses, each once.
export function allCheckers(db: Db, settings: Settings): Agent[] {
  // Before the list is saved, a second reviewer with no first one still has its requests followed.
  const ids = [...checkersIn(settings).map((c) => c.id), ...(settings.boardCheckers ? leftList(db) : [settings.rhythmSiteReviewer])]
  return [...new Map(ids.flatMap((id) => checkersOf(db, liveAgent(db, id))).map((a) => [a.id, a])).values()]
}

// A request the reviewer answered without a verdict (it replied about something else), or never got to in an hour, would
// hold every delivery behind it for good: it is asked once more, then the delivery goes on up (reviewerSilent).
// Deliveries waiting on the head of their author's area are followed the same way, with no reviewer configured and
// whatever the pace: nothing else would bring them back. So is one whose reviewer is gone (passed on at once), and one
// the app had passed up (it has a note) to someone who no longer heads the area. A reviewer someone chose by hand is left be.
// Tasks asked about in one request are asked again together: only the ones still with no verdict.
export function chaseReviews(deps: DeliveryDeps, checkers: Agent[], now: number, settings = deps.settings?.()): void {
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
  const waiting = new Set(db.queuedSince(now - QUEUE_WAIT).map((m) => m.id))
  for (const id of Object.keys(reviews)) if (!keys.has(id)) delete reviews[id]
  const requests = new Map<string, Task[]>()
  for (const t of held) requests.set(t.delivery!.requestId!, [...(requests.get(t.delivery!.requestId!) ?? []), t])
  for (const [requestId, group] of requests) {
    // Outside the hours, what waits for them isn't asked again.
    const due = settings ? group.filter((x) => !waitsForHours(settings, db, x, now)) : group
    if (!due.length) continue
    const t = group[0]!
    const lost = gone(t)
    // A request about several names only the first task: the request itself may be the one still queued.
    if (!lost && (group.some((x) => queued.has(x.id)) || (group.length > 1 && waiting.has(requestId)))) continue // the reviewer's turn hasn't come yet
    const counts = group.map((x) => reviews[keyOf(x)])
    const asks = Math.max(0, ...counts.map((c) => c?.n ?? 0))
    const req = db.message(requestId)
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
      const since = Math.max(req?.at ?? 0, ...counts.map((c) => c?.at ?? 0), req ? 0 : t.delivery!.at, ...done.map((m) => m.run!.endedAt ?? m.at), ...sent.map((d) => d.endedAt ?? 0))
      if (now - since < (done.length ? ANSWER_WAIT : REVIEW_WAIT)) continue
    }
    try {
      if (lost || asks >= REVIEW_ASKS) {
        reviewerSilent(deps, due, now)
        for (const x of due) delete reviews[keyOf(x)]
      } else {
        for (const x of due) reviews[keyOf(x)] = { n: asks + 1, at: now }
        askReviewerAgain(deps, due, now)
      }
      break // one per tick; one that fails doesn't hold the others back
    } catch (e) {
      console.error('[dispatch] review again', t.id, e)
    }
  }
  save(db, mem)
}

// Deliveries that waited for the board's hours are sent once they don't have to any more, one request per owner,
// reviewer and work message; so are the changes a reviewer asked for meanwhile. Returns the agents told just now.
export function releaseHeld(deps: DeliveryDeps, settings: Settings, now: number): Set<string> {
  const { db } = deps
  const told = new Set<string>()
  const back = new Map<string, Task[]>()
  const groups = new Map<string, Task[]>()
  for (const p of db.people())
    for (const t of db.tasks(p.id)) {
      if (t.state === 'doing' && t.delivery?.held && t.reviewerAgentId && hoursLet(settings, db, t, now)) back.set(t.reviewerAgentId, [...(back.get(t.reviewerAgentId) ?? []), t])
      if (t.state !== 'review' || t.reviewStage !== 'agent' || !t.delivery?.held || waitsForHours(settings, db, t, now)) continue
      const key = `${t.owner}|${t.reviewerAgentId}|${t.workMessageId}`
      groups.set(key, [...(groups.get(key) ?? []), t])
    }
  for (const group of groups.values()) {
    // Passed up to a head, or a wait that got stuck: it was sent to that one agent.
    const chosen = group.some((t) => t.delivery!.unfinished || t.reviewNote)
    try {
      // One whose reviewer was cleared meanwhile goes to the person: with neither, it would be accepted unseen.
      routeAll(deps, group.map((t) => (t.reviewerAgentId ? t : { ...t, personOk: true })), false, { hold: false, now, ...(chosen ? { split: false } : {}) })
    } catch (e) {
      console.error('[dispatch] review', group[0]!.id, e)
    }
  }
  for (const [id, tasks] of back) {
    const reviewer = db.agent(id)
    const items = tasks.map((t, at) => {
      const { held: _h, ...delivery } = t.delivery!
      const task: Task = { ...t, delivery }
      db.saveTask(task)
      if (t.agentId) told.add(t.agentId)
      return { at, task, note: t.reviewNote ?? '' }
    })
    try {
      if (reviewer) sendBack(deps, items, reviewer, now)
      if (leftList(db).includes(id) && !checkersIn(settings).some((c) => c.id === id)) for (const { task } of items) passOn(db, settings, db.task(task.id) ?? task)
    } catch (e) {
      console.error('[dispatch] changes', tasks[0]!.id, e)
    }
  }
  return told
}

// What the served agents handed in before a checker was chosen sits waiting for the person, only because every task an
// agent starts used to ask for their ok. It goes to a checker one at a time, the next when it has none left to look at,
// so a pile of them doesn't land on it at once. Whether it is busy with something else doesn't count: a checker that also
// merges and deploys is rarely idle, and the request waits its turn in its DM. Never one a reviewer already saw, and one
// of a kind no one covers stays with the person. Every team agent's delivery counts, not only the served ones'.
export function sendPile(deps: DeliveryDeps, settings: Settings, now: number): void {
  const { db } = deps
  const ids = checkersIn(settings).map((c) => c.id)
  if (!ids.length) return
  const listed = new Set(ids)
  const people = db.people()
  const team = new Set(db.agents().filter(isTeam).map((a) => a.id))
  const tasks = people.flatMap((p) => db.tasks(p.id))
  const free = (id: string): boolean => !tasks.some((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === id)
  // One bucket for what goes to the list and one per boss standing in for a checker: at most one from each a tick.
  const buckets = new Map<string, Task[]>()
  for (const t of tasks) {
    if (!queuedForReviewer(t, team, 'any') || waitsForHours(settings, db, t, now)) continue
    const owner = people.find((p) => p.id === t.owner)!
    const base = checkerFor(db, settings, t.agentId ? db.agent(t.agentId) : undefined, owner)
    if (!base || base.id === t.agentId || !agentsFor(db, owner, [base]).length) continue
    // Before the list is saved, the second reviewer is never the boss that takes the first one's own deliveries.
    if (!settings.boardCheckers && base.id !== ids[0] && listed.has(base.id)) continue
    const key = listed.has(base.id) ? '' : base.id
    buckets.set(key, [...(buckets.get(key) ?? []), { ...t, reviewerAgentId: base.id }])
  }
  for (const list of buckets.values()) {
    const next = list
      .sort((a, b) => a.delivery!.at - b.delivery!.at)
      .map((t) => splitReviews(deps, [t], false)[0]!)
      .find((t) => !!t.reviewerAgentId && free(t.reviewerAgentId))
    if (!next) continue
    try {
      sendToReviewer(deps, next, next.reviewerAgentId!, now)
    } catch (e) {
      console.error('[dispatch] review', next.id, e)
    }
  }
}

// To another checker, or to the person when there is none.
function passOn(db: Db, settings: Settings, t: Task): void {
  const checker = checkerFor(db, settings, t.agentId ? db.agent(t.agentId) : undefined, db.person(t.owner))
  db.saveTask({ ...t, reviewerAgentId: checker?.id, ...(checker ? {} : { personOk: true, ...(t.state === 'review' ? { reviewStage: 'person' as const } : {}) }) })
}

// Someone was taken off the list: what was not handed in yet passes to another checker, or to the person when there is
// none. What is already in review stays.
export function reassignCheckers(db: Db, emit: (e: CoreEvent) => void, before: Settings, after: Settings): void {
  const left = new Set(checkersLeft(before, after))
  if (!left.size) return
  db.setMeta(LEFT_KEY, JSON.stringify([...new Set([...leftList(db), ...left])].filter((id) => !!liveAgent(db, id))))
  for (const p of db.people()) {
    let changed = false
    for (const t of db.tasks(p.id)) {
      // Changes already asked for go out in the name of who asked; a delivery not sent yet passes on like the rest.
      const unsent = t.state === 'review' && t.reviewStage === 'agent' && !!t.delivery?.held
      if ((t.state && t.state !== 'todo' && t.state !== 'doing' && !unsent) || (t.state === 'doing' && t.delivery?.held) || !t.reviewerAgentId || !left.has(t.reviewerAgentId)) continue
      passOn(db, after, t)
      changed = true
    }
    if (changed) emit({ type: 'tasks', for: p.id })
  }
}
