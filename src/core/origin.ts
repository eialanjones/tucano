// Where a piece of work came from. It decides whether the end of that work calls the person: what a
// person asked for does, what the board, a routine or another agent set off on its own does not
// (src/shared/attention.ts). Computed once per reply (runs.ts startReply) and kept on its run and its job.
import type { Origin } from '../shared/attention'
import type { Message } from '../shared/types'
import type { Db } from './db'

type Source = Pick<Db, 'message' | 'delegation'>

// What the message that set the work off says about it: undefined when it says nothing (an agent's).
function ofRoot(root: Message | undefined): Origin | undefined {
  if (!root) return undefined
  if (root.origin === 'board') return 'board'
  if (root.author.kind === 'routine') return 'routine'
  if (root.author.kind === 'person') return 'person'
  return undefined
}

// Work an agent handed to another: it came from where the asking reply's own work came from.
function handedOrigin(db: Source, delegationId: string, seen: Set<string>): Origin {
  if (seen.has(delegationId)) return 'agent' // a request that comes back around to itself
  seen.add(delegationId)
  const d = db.delegation(delegationId)
  const asking = d ? db.message(d.originMessageId) : undefined
  if (!asking) return 'agent'
  if (asking.run?.origin) return asking.run.origin
  if (asking.run?.handed) return handedOrigin(db, asking.run.handed, seen)
  const root = asking.run?.replyTo ? db.message(asking.run.replyTo) : asking.run?.job ? db.message(asking.run.job) : undefined
  return ofRoot(root) ?? 'agent'
}

export function originOf(
  db: Source,
  opts: { existing?: { run?: { origin?: Origin } }; origin?: Origin; job?: { origin?: Origin }; routine?: unknown; outside?: unknown; handed?: string },
  root?: Message
): Origin {
  // A reply tried again keeps its own run's origin. A fresh reply says where it came from (opts.origin, e.g. a
  // person's message, even one that resumes a job the board started): that wins over the job's origin below.
  const known = opts.existing?.run?.origin ?? opts.origin
  if (known) return known
  if (opts.routine) return 'routine'
  if (opts.outside) return 'outside'
  if (opts.job?.origin) return opts.job.origin
  const fromRoot = ofRoot(root)
  if (fromRoot) return fromRoot
  if (opts.handed) return handedOrigin(db, opts.handed, new Set())
  return 'person'
}
