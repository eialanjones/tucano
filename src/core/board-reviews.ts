// Review requests the reviewer answered without a verdict, or never got to (src/core/dispatch.ts calls this each tick).
import { isTeam, type Agent, type Task } from '../shared/types'
import { askReviewerAgain, areaHead, reviewerSilent, type DeliveryDeps } from './delivery'
import { bossOfReviewer, inLine, load, save } from './dispatch'
import type { Db } from './db'

const MIN = 60_000
const REVIEW_WAIT = 60 * MIN // a review request the reviewer never got to (its DM is busy) is asked again after this
const REVIEW_ASKS = 3 // asked again this many times; then the delivery goes to the area's head, or the person
const ANSWER_WAIT = 15 * MIN // an answer with no verdict: a while before it is asked again
const QUEUE_WAIT = 3 * 60 * MIN // a request still in the queue of replies is waited for this long

// The configured reviewer and its own boss, which checks what the reviewer hands in and is held to the same rules.
export const checkersOf = (db: Db, reviewer: Agent | undefined): Agent[] => (reviewer ? [reviewer, bossOfReviewer(db, reviewer)].filter((a): a is Agent => !!a) : [])

// Both reviewers and their bosses, each once.
export const allCheckers = (db: Db, ...reviewers: (Agent | undefined)[]): Agent[] => [...new Map(reviewers.flatMap((r) => checkersOf(db, r)).map((a) => [a.id, a])).values()]

// A request the reviewer answered without a verdict (it replied about something else), or never got to in an hour, would
// hold every delivery behind it for good: it is asked once more, then the delivery goes on up (reviewerSilent).
// Deliveries waiting on the head of their author's area are followed the same way, with no reviewer configured and
// whatever the pace: nothing else would bring them back. So is one whose reviewer is gone (passed on at once), and one
// the app had passed up (it has a note) to someone who no longer heads the area. A reviewer someone chose by hand is left be.
// Tasks asked about in one request are asked again together: only the ones still with no verdict.
export function chaseReviews(deps: DeliveryDeps, checkers: Agent[], now: number): void {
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
        reviewerSilent(deps, group)
        for (const x of group) delete reviews[keyOf(x)]
      } else {
        for (const x of group) reviews[keyOf(x)] = { n: asks + 1, at: now }
        askReviewerAgain(deps, group)
      }
      break // one per tick; one that fails doesn't hold the others back
    } catch (e) {
      console.error('[dispatch] review again', t.id, e)
    }
  }
  save(db, mem)
}
