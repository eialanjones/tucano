// The cards that wait on pull requests while still in "Fazendo" or "Aguardando", and which PRs those are. Read by the
// PR watch (src/core/pr-watch.ts) and by the release announcement (src/core/train-prs.ts).
import { L } from '../shared/lang'
import { checkersIn } from '../shared/board-now'
import { MAX_WAITING_ON, onTrain } from '../shared/board-work'
import type { Settings, Task, TrainPr } from '../shared/types'
import { taskRef } from './board-sight'
import { isOpenPause } from './board-wait'
import { namesAgent } from './board-work'
import type { Db } from './db'
import { oneLine } from './delivery'
import { citedPrs } from './train-prs'

// Parked on a pause still open, on any board: its PRs go on moving meanwhile.
function onPause(db: Db, t: Task): boolean {
  const blocker = t.blockedBy ? db.task(t.blockedBy) : undefined
  return !!blocker && isOpenPause(blocker)
}
// What a wake says of the pause the card leaves by it: what it held back still is.
export function pauseNote(db: Db, t: Task): string | undefined {
  const pause = t.blockedBy ? db.task(t.blockedBy) : undefined
  return pause && isOpenPause(pause) ? L('core.prWatch.pauseStillOpen', { ref: taskRef(pause), title: oneLine(pause.title.replace(/[<>]{3,}/g, ' '), 80) }) : undefined
}
// A card someone's agent parked on a wait that the app may end.
export const followed = (db: Db, t: Task): boolean =>
  t.state === 'doing' && !!t.progress?.waitingOn && !!t.workMessageId && !!t.agentId && !onTrain(t) && t.progress.stuckAt === undefined && !t.personId && !t.suggestedBy && !t.routineId && (!t.blockedBy || onPause(db, t))

// The PRs the card waits for: the ones the agent gave, else the ones its sentence cites (`inferred`).
export function prsOf(db: Db, t: Task, settings: Settings | undefined): { prs: TrainPr[]; unresolved: boolean; inferred: boolean } {
  const p = t.progress!
  // Blocked, its sentence is the pause's title: PRs are never read from it.
  if (t.blockedBy) return { prs: p.prs ?? [], unresolved: false, inferred: false }
  if (p.prs?.length) return { prs: p.prs, unresolved: false, inferred: false }
  const waitingOn = p.waitingOn!
  // Waiting on anyone who checks deliveries counts.
  const reviewer = (settings ? checkersIn(settings) : [])
    .flatMap((c) => db.agent(c.id)?.name ?? [])
    .find((name) => namesAgent(p.about ?? '', name) || namesAgent(waitingOn, name))
  return { ...citedPrs(waitingOn, reviewer, waitingOn.length >= MAX_WAITING_ON - 5), inferred: true }
}
