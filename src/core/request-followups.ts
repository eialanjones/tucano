// What the asker adds to a request after asking it (delegate with continues, an answer to its question),
// and the replies that wait to answer it.
import type { Delegation, Message } from '../shared/types'
import type { Db } from './db'

// The messages the asker wrote about a request in the thread it is worked in, oldest first.
export function askerMessages(db: Pick<Db, 'recentMessages'>, d: Delegation): Message[] {
  return db.recentMessages(d.conversationId, 50, d.threadId ?? d.rootId).filter((m) => m.author.kind === 'agent' && m.author.id === d.from && m.run?.delegation?.id === d.id)
}

// The newest of them written after the reply that started at `since`: that reply didn't read it.
export function unansweredAsk(db: Pick<Db, 'recentMessages'>, d: Delegation, since: number): Message | undefined {
  return askerMessages(db, d).filter((m) => m.at > since).at(-1)
}

type Waiting = { opts: { handed?: string; replyTo?: string; existing?: unknown; continues?: string; for?: string[]; clarify?: string; task?: string; job?: string } }

// A reply about to start on a request reads everything added to it so far, so the replies parked only to
// answer those additions are folded into it: left there, each would hold the request open and run again
// for nothing. `taken` leave the line; `opts` is the starting reply's, carrying what they were told.
export function absorbParked<P extends Waiting, O extends Waiting['opts']>(line: P[], opts: O): { left: P[]; taken: P[]; opts: O } {
  const same = (p: P): boolean => p.opts.handed === opts.handed && !p.opts.replyTo && !p.opts.existing && !p.opts.continues && !p.opts.for && !p.opts.clarify
  const taken = line.filter(same)
  if (!taken.length) return { left: line, taken, opts }
  const task = [...new Set([opts.task, ...taken.map((p) => p.opts.task)].filter(Boolean))].join('\n\n')
  const job = opts.job ?? taken.find((p) => p.opts.job)?.opts.job
  return { left: line.filter((p) => !same(p)), taken, opts: { ...opts, ...(task ? { task } : {}), ...(job ? { job } : {}) } }
}
