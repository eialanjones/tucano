// An agent that ended its turn with a request still open to a colleague is waiting on them, though it didn't say so. The app
// records that wait (progress.auto), so the card shows in "Aguardando", and takes it off when the request is over.
import { L } from '../shared/lang'
import { carriedBack, onTrain } from '../shared/board-work'
import type { Delegation, Task } from '../shared/types'
import { matesIn, waitsAlone } from './board-batch'
import { openOn, queuedFor, type Live } from './board-return'
import type { DeliveryDeps } from './delivery'

const HOUR = 60 * 60_000

// The oldest open request each task in progress has with a colleague. One just answered still counts until whoever asked
// hears of it. Looked up by the delegations' own indexes, never by reading every message.
function openAsks({ db }: DeliveryDeps, now: number): Map<string, Delegation> {
  const out = new Map<string, Delegation>()
  const untold = db.untoldDelegations(now).filter((d) => d.state !== 'open' && now - (d.endedAt ?? 0) < HOUR)
  for (const d of [...db.openDelegations(), ...untold]) {
    if (d.private) continue
    const origin = db.message(d.originMessageId)
    for (const key of [d.originThreadId, d.originMessageId, origin?.threadId, origin?.run?.replyTo]) {
      const on = key ? db.tasksByWorkMessage(key).filter((t) => t.state === 'doing' && t.agentId === d.from) : []
      if (!on.length) continue
      // Asked from a batch's thread: the whole batch waits on it, never part of it.
      const batch = on.filter((t) => matesIn(on, t).length > 1)
      for (const t of batch.length ? batch : [on.find((x) => !waitsAlone(x)) ?? on[0]!]) {
        const had = out.get(t.id)
        if (!had || d.createdAt < had.createdAt) out.set(t.id, d)
      }
      break
    }
  }
  return out
}

export function syncAskWaits(deps: DeliveryDeps, live: Live, now: number): void {
  const { db, emit } = deps
  const asks = openAsks(deps, now)
  for (const p of db.people())
    for (const t of db.tasks(p.id)) {
      if (t.state !== 'doing') continue
      const d = asks.get(t.id)
      const prog = t.progress
      let next: Task | undefined
      if (prog?.auto) {
        if (!d) next = { ...t, progress: { ...carriedBack(prog), text: prog.text, at: now } }
      } else if (d && !t.blockedBy && !prog?.waitingOn && prog?.until === undefined && prog?.stuckAt === undefined && !onTrain(t) && !openOn(live, t) && queuedFor(live.queued, t) === undefined) {
        const name = db.agent(d.to)?.name ?? L('core.boardWait.agent')
        next = { ...t, progress: { ...carriedBack(prog), text: prog?.text ?? '', at: now, kind: 'teammate', about: name, waitingOn: L('core.boardAsks.answerFromName', { name }), since: d.createdAt, auto: true } }
      }
      if (!next) continue
      db.saveTask(next)
      emit({ type: 'tasks', for: t.owner })
    }
}
