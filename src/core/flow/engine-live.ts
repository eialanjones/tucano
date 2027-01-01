// What is running for the new board, read from the messages: nothing here is remembered between ticks.
import { isHalted } from '../../shared/flow/rules'
import type { FlowWork } from '../../shared/flow/types'
import type { Message } from '../../shared/types'
import type { Db } from '../db'

const MIN = 60_000
const CUT_GRACE = 10 * MIN // a reply just cut by a restart is picked up again by the runner
const QUEUE_LOOKBACK = 7 * 24 * 60 * MIN
const THREAD = 100
const LONG_WAIT = 60 * MIN

// Out of its plan for hours or days: it tries again by itself then, and until then it is resting, not at work. Told by the
// whole wait, not by what is left of it, so it doesn't turn into work near the end.
const retriesLater = (m: Message, now: number): number | undefined => {
  const { status, retryAt, endedAt } = m.run!
  return status === 'failed' && retryAt && retryAt > now && retryAt - (endedAt ?? m.at) > LONG_WAIT ? retryAt : undefined
}
// Working, about to try again by itself, or just cut and about to be resumed.
const running = (m: Message, now: number): boolean => {
  const r = m.run!
  return r.status === 'working' || (r.status === 'failed' && !!r.retryAt && !retriesLater(m, now)) || (r.status === 'interrupted' && now - (r.endedAt ?? m.at) < CUT_GRACE)
}
const asking = (m: Message): boolean => m.run?.status === 'waiting_input' || m.run?.status === 'waiting_approval'

// The work a reply or a waiting message belongs to: the thread's (or, for one started inside a reply, that reply's).
export function workOfMessage(db: Db, m: Message): FlowWork | undefined {
  for (const id of [m.threadId, m.run?.replyTo, m.id, m.run?.job]) {
    const work = id ? db.flow.workByMessage(id) : undefined
    if (work && (m.author.kind !== 'agent' || work.agentId === m.author.id)) return work
  }
  return undefined
}

// Said by the board about a card to an agent with no session on it: the head of an area, asked to help.
export const aboutCard = (db: Db, m: Message): string | undefined => {
  const root = db.message(m.threadId ?? m.run?.replyTo ?? m.id)
  const id = root?.origin === 'board' ? root.board?.cardId : undefined
  return id && db.flow.card(id) ? id : undefined
}

export interface BoardRun { message: Message; agentId: string; work?: FlowWork | undefined; later?: true }
// Every live or queued reply to board work, ended works included: its agent is busy until the reply ends. `later`: one that
// only tries again in hours, which keeps nobody busy.
export function boardRuns(db: Db, now: number): BoardRun[] {
  const out: BoardRun[] = []
  const add = (message: Message, agentId: string | undefined, later?: true): void => {
    const work = workOfMessage(db, message)
    if (work) out.push({ message, work, agentId: work.agentId, ...(later ? { later } : {}) })
    else if (agentId && !later && aboutCard(db, message)) out.push({ message, agentId })
  }
  for (const message of db.liveRuns(now - CUT_GRACE)) {
    if (message.author.kind !== 'agent' || !message.run) continue
    if (running(message, now)) add(message, message.author.id)
    else if (retriesLater(message, now)) add(message, message.author.id, true)
  }
  for (const message of db.queuedSince(now - QUEUE_LOOKBACK)) {
    const conv = db.conversation(message.conversationId)
    add(message, conv?.kind === 'dm' ? conv.name : undefined) // a DM is named by its agent
  }
  return out
}

function threadOf(db: Db, work: FlowWork): Message[] {
  const root = db.message(work.messageId)
  const conversationId = root && db.messageConversation(root.id)
  return root && conversationId ? [root, ...db.recentMessages(conversationId, THREAD, root.id)] : []
}
const repliesIn = (thread: Message[], agentId: string): Message[] => thread.filter((m) => m.author.kind === 'agent' && m.author.id === agentId && !!m.run)

// The replies of this work that go on, may still go on by themselves, or hang on a person: what stopping it has to cancel
// or close.
export function liveRepliesOf(db: Db, work: FlowWork): string[] {
  return repliesIn(threadOf(db, work), work.agentId).filter((m) => asking(m) || m.run!.status === 'working' || m.run!.status === 'interrupted' || (m.run!.status === 'failed' && !!m.run!.retryAt)).map((m) => m.id)
}

// Whether a reply about to begin is still wanted: it may have waited in line while its card changed hands. `asked`: the
// message it answers; none for one that goes on from an earlier reply.
export function stillWanted(db: Db, at: { agentId: string; threadId?: string | undefined; asked?: string | undefined }): boolean {
  const root = at.threadId ?? at.asked
  const work = root ? db.flow.workByMessage(root) : undefined
  if (!work || work.agentId !== at.agentId) return true
  const asked = at.asked ? db.message(at.asked) : undefined
  // Stopped by a person: not what was in line, nor a colleague's answer or a command that ended. Only someone's words.
  // The session may have ended since, with the card moved or put away and back.
  const card = db.flow.card(work.cardId)
  if (((work.state !== 'ended' && work.stuck?.why === 'stopped') || (card && isHalted(card, at.agentId))) && (asked?.author.kind !== 'person' || asked.origin === 'board')) return false
  if (asked && asked.origin !== 'board') return true // a person's words are always answered
  if (work.state === 'ended' && work.cut !== undefined) return !!asked && asked.at > work.cut
  // The board wrote again since: that message has the whole of it, and has its own turn.
  const { sent } = work
  return !sent || sent.id === asked?.id || (asked ? asked.at >= sent.at : db.message(sent.id)?.sendMode !== 'queue')
}

export interface WorkLive {
  running: boolean
  queued: boolean // a message there waits its turn
  asking: boolean // a question or an approval is open
  delegating: boolean // it asked a colleague from that thread and the answer hasn't come
  background: boolean // it left a command running and will be called back
  reply?: Message // its last reply since the last message the app sent
  owed?: number // a person wrote after that reply: when
  retriesAt?: number // out of its plan: it tries again by itself then
}
export function look(db: Db, work: FlowWork, now: number): WorkLive {
  const thread = threadOf(db, work)
  const since = work.sent?.at ?? work.startedAt
  const all = repliesIn(thread, work.agentId)
  // One the app cut to send the message in its place is no answer to it.
  const reply = all.filter((m) => ((m.run!.endedAt ?? m.at) >= since && !(m.run!.cancelled && m.at < since)) || running(m, now)).at(-1)
  const conversationId = db.messageConversation(work.messageId)
  const last = all.at(-1)
  const later = last && retriesLater(last, now)
  const words = thread.filter((m) => m.author.kind === 'person' && m.origin !== 'board').at(-1)
  return {
    running: all.some((m) => running(m, now)),
    queued: thread.some((m) => m.sendMode === 'queue'),
    asking: all.some(asking),
    delegating: !!conversationId && db.openDelegationsFrom(work.agentId, conversationId, work.messageId).length > 0,
    background: !!reply?.run?.background?.some((b) => b.state === 'running'),
    ...(reply ? { reply } : {}),
    ...(later !== undefined ? { retriesAt: later } : {}),
    ...(reply && words && words.at > (reply.run!.endedAt ?? reply.at) ? { owed: words.at } : {})
  }
}
