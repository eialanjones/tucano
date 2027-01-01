// What an agent's open session on a card is owed: an answer, the end of a wait, a reminder. Asked by the engine to send it
// and by the screen to say whose turn it is.
import { paceFor } from '../../shared/board-now'
import { inPlan, stepsOf, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowSent, FlowWork } from '../../shared/flow/types'
import { answersSince, changed, seenOf, type EngineDeps } from './engine-send'

const MIN = 60_000

export const answered = (deps: Pick<EngineDeps, 'db'>, work: FlowWork): boolean => answersSince(deps.db, work.cardId, work.agentId, work.sent?.at ?? work.startedAt).length > 0

// What an open session is owed, if anything; whether it may be sent now is whyNot's.
export function dueOf(deps: Pick<EngineDeps, 'db'>, w: FlowWorld, c: FlowCard, work: FlowWork): FlowSent['kind'] | undefined {
  if (work.state === 'going' || work.stuck || work.asked) return undefined
  const { sent, seen } = work
  // Its turn isn't settled yet: it waits on a colleague or on a command.
  if (sent && (work.turnAt ?? 0) < sent.at) return undefined
  const news = seenOf(w, c, work.agentId)
  if (seen && changed(seen, news)) {
    const waited = stepsOf(w, c.id).some((s) => news.ready.includes(s.id) && !seen.ready.includes(s.id) && s.wait)
    return waited ? 'wait' : answered(deps, work) ? 'answer' : 'again'
  }
  if (work.state !== 'back') return undefined
  if (!sent) return 'again'
  if (work.again === 'due' && inPlan(w.board, c, work.agentId)) return work.stageId === c.stageId ? 'nudge' : 'again'
  if (w.at - (work.turnAt ?? 0) < paceFor(w.now, work.agentId).speed.nudge * MIN) return undefined
  // Moved on since it was last told: it gets the whole of it again, with that stage's rules.
  return work.stageId === c.stageId ? 'nudge' : 'again'
}
