// The methods of the board's plan (ops-plan.ts). Reading is for who sees the board; the rest for a person who runs it.
import { UserError } from '../../shared/errors'
import { L } from '../../shared/lang'
import type { FlowFocus } from '../../shared/flow/types'
import { denied } from './ops-base'
import { approvePlan, cleanUp, setFocus, swapFronts, undoPlan } from './ops-plan'
import { askPlanner } from './plan-wake'
import type { Call, FlowMethod, Has } from './rpc'
import { planView } from './view-plan'
import { personRole } from './world'

type PlanMethod = Extract<FlowMethod, `flow${'Plan' | 'ApprovePlan' | 'UndoPlan' | 'SwapFront' | 'AskPlan' | 'CleanUp' | 'SetFocus'}`>

const MODES: FlowFocus['mode'][] = ['off', 'shadow', 'on']
const call = (x: Call, boardId: string, why: string): boolean => askPlanner(x.deps, x.deps.db.flow.board(boardId)!, why, x.person.id)

export const planMethods: Has<PlanMethod> = {
  flowPlan: ({ boardId }, x) => x.deps.db.reading(() => planView(x, x.person, boardId)),
  flowApprovePlan: (p, x) => x.ran(approvePlan(x.deps, x.me, p), 'planId'),
  flowUndoPlan: (p, x) => x.ran(undoPlan(x.deps, x.me, p), 'planId'),
  // What it brings may have been left unprepared: nothing of it starts until the planner sees to it.
  flowSwapFront: (p, x) => {
    const done = x.ran(swapFronts(x.deps, x.me, p), 'planId')
    const { db } = x.deps
    const plan = db.flow.activePlan(p.boardId)
    const bare = plan?.fronts.find((f) => f.projectId === p.up)?.cardIds.some((id) => !db.flow.card(id)?.ready && !plan.cards[id]?.ready)
    if (bare) call(x, p.boardId, L('core.flow.plan.prepare', { name: db.flow.project(p.up)?.name ?? '' }))
    return done
  },
  flowAskPlan: ({ boardId, text }, x) => {
    const board = x.deps.db.flow.board(boardId)!
    const role = personRole(x.deps.db, board, x.person.id)
    if (role !== 'admin') throw denied(role, x.me)
    if (!board.focus || board.focus.mode === 'off') throw new UserError(L('core.flow.plan.off'))
    if (!call(x, boardId, text?.trim() || L('core.flow.plan.askFirst'))) throw new UserError(L('core.flow.plan.noPlanner'))
    return {}
  },
  // What the op passed over (gone meanwhile) is not among the ids.
  flowCleanUp: (p, x) => {
    const done = cleanUp(x.deps, x.me, p)
    for (const out of done) x.ran(out)
    return { ids: done.flatMap((out) => (out.card?.archivedAt ? [out.card.id] : [])) }
  },
  // Starting to observe a board with no plan yet asks for the first one.
  flowSetFocus: (p, x) => {
    if (!MODES.includes(p.mode)) throw new UserError(L('shared.rpcShapes.invalidRequestField', { field: 'mode' }))
    const out = x.ran(setFocus(x.deps, x.me, p))
    const { db } = x.deps
    if (p.mode === 'shadow' && !db.flow.activePlan(p.boardId) && !db.flow.proposedPlan(p.boardId)) call(x, p.boardId, L('core.flow.plan.askFirst'))
    return out
  }
}
