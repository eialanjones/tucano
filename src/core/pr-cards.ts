// The cards that wait on pull requests while still in "Fazendo" or "Aguardando", and which PRs those are. Read by the
// PR watch (src/core/pr-watch.ts) and by the release announcement (src/core/train-prs.ts).
import { checkersIn } from '../shared/board-now'
import { MAX_WAITING_ON, onTrain } from '../shared/board-work'
import type { Settings, Task, TrainPr } from '../shared/types'
import { namesAgent } from './board-work'
import type { Db } from './db'
import { citedPrs } from './train-prs'

// A card someone's agent parked on a wait that the app may end.
export const followed = (t: Task): boolean =>
  t.state === 'doing' && !!t.progress?.waitingOn && !!t.workMessageId && !!t.agentId && !t.blockedBy && !onTrain(t) && t.progress.stuckAt === undefined && !t.personId && !t.suggestedBy && !t.routineId

// The PRs the card waits for: the ones the agent gave, else the ones its sentence cites (`inferred`).
export function prsOf(db: Db, t: Task, settings: Settings | undefined): { prs: TrainPr[]; unresolved: boolean; inferred: boolean } {
  const p = t.progress!
  if (p.prs?.length) return { prs: p.prs, unresolved: false, inferred: false }
  const waitingOn = p.waitingOn!
  // Waiting on anyone who checks deliveries counts.
  const reviewer = (settings ? checkersIn(settings) : [])
    .flatMap((c) => db.agent(c.id)?.name ?? [])
    .find((name) => namesAgent(p.about ?? '', name) || namesAgent(waitingOn, name))
  return { ...citedPrs(waitingOn, reviewer, waitingOn.length >= MAX_WAITING_ON - 5), inferred: true }
}
