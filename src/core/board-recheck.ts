// A wait that nobody looked at for a day is asked about again: a reason often ends (a freeze lifted, a release done)
// and the card goes on saying otherwise. One message per agent and board lists its old waits and the pauses it opened,
// in the DM, and its answer is not task work. At most one message per pass, only while the board hands out work.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { clockWords, isPause, onTrain, prLabel, stuckWait } from '../shared/board-work'
import { boardNow } from '../shared/board-now'
import { inOrder } from '../shared/cards'
import { inQuietHours, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import { liveWork, type Live } from './board-return'
import { taskRef } from './board-sight'
import { startedBy } from './board-work'
import type { Db } from './db'
import { oneLine, type DeliveryDeps } from './delivery'
import { load, servedAgents } from './dispatch'
import { dmOf, dmWith, isBlocked } from './goals'
import { fromBoard } from './request-priority'

const HOUR = 60 * 60_000
const OLD = 24 * HOUR // no news for this long
const GAP = 12 * HOUR // between two messages to the same agent about the same board
const PAUSE_GAP = 24 * HOUR // pauses are asked about only this long after the last message
const MAX_WAITS = 15
const META_KEY = 'rechecks' // db.meta: when each `agent id:person id` was last asked, and with `:pauses` when about its pauses

export interface Recheck {
  agentId: string
  ownerId: string
  waits: Task[] // urgent first, at most MAX_WAITS
  left: number // old waits that didn't fit
  pauses: Task[] // open ones the agent made
}

function lastAsked(db: Db): Record<string, number> {
  try {
    const raw = JSON.parse(db.meta(META_KEY) ?? 'null') as Record<string, unknown> | null
    if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number'))
  } catch {
    // corrupt: start from nothing
  }
  return {}
}

// A wait only its holder can end: not one on a task, the train, the person or the app's own clock about to ring.
const oldWait = (db: Db, t: Task, now: number): boolean => {
  const p = t.progress
  if (!p?.waitingOn || p.auto || t.personId || onTrain(t) || stuckWait(t)) return false
  if (isBlocked(db, t)) return false // on any board: a pause may be another's
  return now - p.at >= OLD && (p.until === undefined || p.until > now + HOUR)
}

// What is due now. Only reads, so it can be rehearsed on a copy of a real board.
export function rechecksDue(db: Db, settings: Pick<Settings, 'rhythm' | 'rhythmAgents'>, now: number): Recheck[] {
  const asked = lastAsked(db)
  const served = servedAgents(db, settings)
  const out: Recheck[] = []
  for (const person of db.people()) {
    const all = db.tasks(person.id)
    const cards = db.board.cards(person.id)
    for (const agent of served) {
      const last = asked[`${agent.id}:${person.id}`] ?? 0
      if (now - last < GAP || !agentsFor(db, person, [agent]).length) continue
      const waits = inOrder(startedBy(all, agent.id).filter((t) => oldWait(db, t, now)), all, cards)
      const pauses = now - (asked[`${agent.id}:${person.id}:pauses`] ?? 0) < PAUSE_GAP ? [] : all.filter((t) => (t.createdBy ?? t.acceptedFrom) === agent.id && t.state !== 'done' && !t.suggestedBy && isPause(t) && now - t.createdAt >= OLD)
      if (!waits.length && !pauses.length) continue
      out.push({ agentId: agent.id, ownerId: person.id, waits: waits.slice(0, MAX_WAITS), left: Math.max(0, waits.length - MAX_WAITS), pauses })
    }
  }
  return out
}

// Nothing running, nothing of the board in line for it, and the dispatcher neither owed an answer nor letting it be.
function free(db: Db, agentId: string, live: Live, now: number): boolean {
  if (live.busy.has(agentId)) return false
  const mem = load(db).agents[agentId]
  if (mem?.stuck || mem?.pending || (mem?.restUntil ?? 0) > now) return false
  const dms = new Set(db.people().flatMap((p) => dmOf(db, agentId, p.id) ?? []))
  return !live.queued.some((m) => fromBoard(m) && (dms.has(m.conversationId) || (!!m.board?.taskId && db.task(m.board.taskId)?.agentId === agentId)))
}

// What tasks and notes say, on one line and unable to close the block it is quoted in.
const data = (s: string): string => oneLine(s, 200).replace(/[<>]{3,}/g, ' ')
const quoted = (lines: string[]): string => `<<<NOTA\n${lines.join('\n')}\nNOTA>>>`

function recheckText(r: Recheck): string {
  const waits = r.waits.map((t) => {
    const p = t.progress!
    return L('core.boardRecheck.wait', { ref: taskRef(t), title: data(t.title), waitingOn: data(p.waitingOn!), since: clockWords(p.since ?? p.at), hasUntil: p.until !== undefined, until: p.until !== undefined ? clockWords(p.until) : '', hasPrs: !!p.prs?.length, prs: (p.prs ?? []).map(prLabel).join(', ') })
  })
  const pauses = r.pauses.map((t) => L('core.boardRecheck.pause', { ref: taskRef(t), title: data(t.title), since: clockWords(t.createdAt) }))
  return [
    L('core.boardRecheck.intro'),
    ...(waits.length ? [quoted(waits), ...(r.left ? [L('core.boardRecheck.leftOut', { count: r.left })] : []), L('core.boardRecheck.whatToDoWithWaits')] : []),
    ...(pauses.length ? [L('core.boardRecheck.pausesYouOpened'), quoted(pauses), L('core.boardRecheck.whatToDoWithPauses')] : [])
  ].join('\n\n')
}

// One pass: at most one message, to the first free agent with something due.
export function sweepRechecks(deps: DeliveryDeps, now = Date.now()): void {
  const { db } = deps
  const settings = deps.settings?.()
  if (!settings?.rhythm || settings.paused || inQuietHours(settings.quietHours)) return
  const board = boardNow(settings, now)
  if (board.closed || board.doing === 'stop' || board.doing === 'off' || board.doing === 'paused') return
  const due = rechecksDue(db, settings, now)
  if (!due.length) return
  const live = liveWork(db, now)
  for (const r of due) {
    if (!free(db, r.agentId, live, now)) continue
    try {
      const body = L('core.boardRecheck.checkOldWaits', { count: r.waits.length + r.pauses.length })
      // No task on the note: the dispatcher never reads the answer as task work, and origin 'board' notifies no one.
      deps.send(dmWith(deps, r.agentId, r.ownerId), recheckText(r), undefined, r.ownerId, { id: randomUUID(), fresh: true, origin: 'board', board: { kind: 'other', by: 'board', body } })
      const asked = Object.entries(lastAsked(db)).filter(([key]) => !!db.agent(key.split(':')[0]!))
      db.setMeta(META_KEY, JSON.stringify({ ...Object.fromEntries(asked), [`${r.agentId}:${r.ownerId}`]: now, ...(r.pauses.length ? { [`${r.agentId}:${r.ownerId}:pauses`]: now } : {}) }))
      return
    } catch (e) {
      console.error('[board-recheck]', r.agentId, e)
    }
  }
}
