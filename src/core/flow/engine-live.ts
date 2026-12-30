// What is running for the new board, read from the messages: nothing here is remembered between ticks.
import type { FlowWork } from '../../shared/flow/types'
import type { Message } from '../../shared/types'
import type { Db } from '../db'

const MIN = 60_000
const CUT_GRACE = 10 * MIN // a reply just cut by a restart is picked up again by the runner
const QUEUE_LOOKBACK = 7 * 24 * 60 * MIN
const THREAD = 100

// Working, about to try again by itself, or just cut and about to be resumed.
const running = (m: Message, now: number): boolean => {
  const r = m.run!
  return r.status === 'working' || (r.status === 'failed' && !!r.retryAt) || (r.status === 'interrupted' && now - (r.endedAt ?? m.at) < CUT_GRACE)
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

export interface BoardRun { message: Message; work: FlowWork }
// Every live or queued reply to board work, ended works included: its agent is busy until the reply ends.
export function boardRuns(db: Db, now: number): BoardRun[] {
  const out: BoardRun[] = []
  for (const message of db.liveRuns(now - CUT_GRACE)) {
    if (message.author.kind !== 'agent' || !message.run || !running(message, now)) continue
    const work = workOfMessage(db, message)
    if (work) out.push({ message, work })
  }
  for (const message of db.queuedSince(now - QUEUE_LOOKBACK)) {
    const work = workOfMessage(db, message)
    if (work) out.push({ message, work })
  }
  return out
}

function threadOf(db: Db, work: FlowWork): Message[] {
  const root = db.message(work.messageId)
  const conversationId = root && db.messageConversation(root.id)
  return root && conversationId ? [root, ...db.recentMessages(conversationId, THREAD, root.id)] : []
}
const repliesIn = (thread: Message[], agentId: string): Message[] => thread.filter((m) => m.author.kind === 'agent' && m.author.id === agentId && !!m.run)

// The replies of this work that still go on or hang on a person: what stopping it has to cancel or close.
export function liveRepliesOf(db: Db, work: FlowWork, now = Date.now()): string[] {
  return repliesIn(threadOf(db, work), work.agentId).filter((m) => running(m, now) || asking(m)).map((m) => m.id)
}

export interface WorkLive {
  running: boolean
  queued: boolean // a message there waits its turn
  asking: boolean // a question or an approval is open
  delegating: boolean // it asked a colleague from that thread and the answer hasn't come
  background: boolean // it left a command running and will be called back
  reply?: Message // its last reply since the last message the app sent
  owed?: number // a person wrote after that reply: when
}
export function look(db: Db, work: FlowWork, now: number): WorkLive {
  const thread = threadOf(db, work)
  const since = work.sent?.at ?? work.startedAt
  const all = repliesIn(thread, work.agentId)
  const reply = all.filter((m) => (m.run!.endedAt ?? m.at) >= since || running(m, now)).at(-1)
  const conversationId = db.messageConversation(work.messageId)
  const words = thread.filter((m) => m.author.kind === 'person' && m.origin !== 'board').at(-1)
  return {
    running: all.some((m) => running(m, now)),
    queued: thread.some((m) => m.sendMode === 'queue'),
    asking: all.some(asking),
    delegating: !!conversationId && db.openDelegationsFrom(work.agentId, conversationId, work.messageId).length > 0,
    background: !!reply?.run?.background?.some((b) => b.state === 'running'),
    ...(reply ? { reply } : {}),
    ...(reply && words && words.at > (reply.run!.endedAt ?? reply.at) ? { owed: words.at } : {})
  }
}
