// The watch's two buttons, on whichever board is on: yes or no to a suggestion, yes or "change this" to what was handed
// in. The watch knows one address for each (server/watch-api.ts) and sends back the item's `ref`.
import { L } from '../../shared/lang'
import type { Params } from '../../shared/rpc'
import { flowOn, type Person, type Settings } from '../../shared/types'
import type { Db } from '../db'

type Does<P> = (p: P, ctx: { person: Person }) => unknown
export interface WatchDoor {
  db: Db
  settings: () => Settings
  old: { acceptTask: Does<{ id: string }>; removeTask: Does<{ id: string }>; decideDelivery: Does<Params<'decideDelivery'>> }
  // The screens' own methods, never the ops: they check who sees the card and wake its agent.
  flow: { flowAnswerSuggestion: Does<Params<'flowAnswerSuggestion'>>; flowAnswerStep: Does<Params<'flowAnswerStep'>>; flowAnswerCard: Does<Params<'flowAnswerCard'>> }
}

export async function watchBoard(door: WatchDoor, { kind, id, ok, note }: Params<'watchBoard'>, ctx: { person: Person }): Promise<{ ok: true }> {
  const { old, flow } = door
  if (!flowOn(door.settings())) {
    if (kind === 'task') await (ok ? old.acceptTask : old.removeTask)({ id }, ctx)
    else await old.decideDelivery({ taskId: id, decision: ok ? 'accepted' : 'adjust', ...(note !== undefined ? { note } : {}) }, ctx)
    return { ok: true }
  }
  if (kind === 'task') {
    await flow.flowAnswerSuggestion({ cardId: id, yes: ok }, ctx)
    return { ok: true }
  }
  // The board asks for a reason; the watch lets one press the button and say nothing. Too long, the op refuses it whole.
  const answer = { ok, ...(ok ? {} : { reason: note?.trim() ? note : L('core.flow.watch.adjustNoNote') }) }
  await (door.db.flow.step(id) ? flow.flowAnswerStep({ stepId: id, ...answer }, ctx) : flow.flowAnswerCard({ cardId: id, ...answer }, ctx))
  return { ok: true }
}
