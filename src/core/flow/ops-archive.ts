// An agent that runs the board puts away a card that repeats another. Only that: finished cards leave by themselves, and
// bringing one back is a person's (ops-card.ts, archiveCard).
import { UserError } from '../../shared/errors'
import { canEdit, doerOf, isSettled, leadOf, stepsOf } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Db } from '../db'
import { endWork, listOf, MAX_REASON, moveBlockText, nameOf, need, openWorksOf, runOp, text, type Op, type OpResult } from './ops-base'
import { writeNote } from './ops-talk'
import { agentRole, roleOf, type Actor, type FlowDeps } from './world'

// Its own role has to be the admin's; who it works for only has to be able to do the same: to change cards. `cardId`: the
// card of its session counts by its own role alone (roleOf).
export const mayArchive = (db: Db, b: FlowBoard, who: Actor, cardId?: string): boolean =>
  who.kind === 'agent' && !who.outside && agentRole(db, b, who.id) === 'admin' && canEdit(roleOf(db, b, who, cardId))

// Who would lose something they are in the middle of. A session that waits or rests is work begun too. The person who
// asks for it here already knows.
function whoIsOn(op: Op, c: FlowCard): { agents: string[]; people: string[] } {
  const { actor } = op
  const w = op.world()
  const works = openWorksOf(op, c.id)
  const open = stepsOf(w, c.id).filter((s) => !s.doneAt)
  const ids = [
    leadOf(w, c), c.you?.who, ...c.people,
    ...open.flatMap((s) => [doerOf(w, c, s), s.wait?.kind === 'person' ? s.wait.about : undefined]),
    ...works.map((x) => (x.asked ? c.askedBy : undefined))
  ]
  return {
    agents: [...new Set(works.filter((x) => x.agentId !== actor.id && (x.state === 'going' || w.canWork(x.agentId))).map((x) => x.agentId))],
    people: [...new Set(ids)].filter((id): id is string => !!id && w.isPerson(id) && !(actor.asked && id === actor.for))
  }
}

export function archiveRepeated(deps: FlowDeps, actor: Actor, input: { cardId: string; reason?: string | undefined }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const c = op.card(input.cardId)
    if (!mayArchive(deps.db, op.board, actor, c.id)) throw new UserError(L('core.flow.ops.agentNotAdmin'))
    if (isSettled(op.board, c)) throw new UserError(L('core.flow.ops.blockDone'))
    // A person is deciding on it.
    if (c.suggestedBy) throw new UserError(moveBlockText(op, c, { why: 'suggested' }))
    const reason = need(text(input.reason, MAX_REASON), L('core.flow.ops.sayWhyArchive'))
    const on = whoIsOn(op, c)
    const names = (ids: string[]): string => listOf([...new Set(ids.map((id) => nameOf(op, id)))])
    if (on.people.length) throw new UserError(L('core.flow.ops.archivePersonOn', { names: names(on.people) }))
    if (on.agents.length) throw new UserError(L('core.flow.ops.archiveAgentOn', { names: names(on.agents) }))
    for (const work of openWorksOf(op, c.id)) endWork(op, work)
    writeNote(op, { cardId: c.id }, reason)
    op.saveCard({ ...c, archivedAt: op.now })
    op.out.card = c
    op.event = { what: 'archived', cardId: c.id, data: { reason } }
  })
}
