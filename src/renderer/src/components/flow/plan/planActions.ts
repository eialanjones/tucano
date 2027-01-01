// What a person does to the plan: shown as it goes through, said once, undone where it can be.
import { L } from '../../../../../shared/lang'
import type { FlowFocus } from '../../../../../shared/flow/types'
import { call } from '../../../rpc'
import { act } from '../../../store/flow'
import { confirmDialog } from '../../Dialogs'

const undoOf = (boardId: string, planId: string | undefined): (() => Promise<unknown>) | undefined => (planId ? () => call('flowUndoPlan', { boardId, planId }) : undefined)

export const approvePlan = (boardId: string, planId: string): Promise<unknown> =>
  act(() => call('flowApprovePlan', { boardId, planId }), { board: boardId, say: L('ui.flow.plan.approved'), undo: () => undoOf(boardId, planId) })

export const undoPlan = (boardId: string, planId: string): Promise<unknown> =>
  act(() => call('flowUndoPlan', { boardId, planId }), { board: boardId, say: L('ui.flow.plan.undone') })

export const swapFront = (boardId: string, up: string, down?: string): Promise<unknown> =>
  act(() => call('flowSwapFront', { boardId, up, ...(down ? { down } : {}) }), { board: boardId, say: L('ui.flow.plan.swapped'), undo: (r) => undoOf(boardId, r.id) })

export const askPlan = (boardId: string, text?: string): Promise<unknown> =>
  act(() => call('flowAskPlan', { boardId, ...(text ? { text } : {}) }), { board: boardId, say: L('ui.flow.plan.asked') })

export const cleanUp = (boardId: string, planId: string, cardId: string): Promise<unknown> =>
  act(() => call('flowCleanUp', { boardId, planId, cardIds: [cardId] }), {
    board: boardId,
    say: (r) => (r.ids?.length ? L('ui.flow.plan.cleaned') : L('ui.flow.plan.notCleaned')),
    undo: (r) => (r.ids?.length ? () => Promise.all(r.ids!.map((id) => call('flowArchiveCard', { cardId: id, archived: false }))) : undefined)
  })

export const setFocus = (boardId: string, mode: FlowFocus['mode'], planner?: string, say?: string): Promise<unknown> =>
  act(() => call('flowSetFocus', { boardId, mode, ...(planner ? { planner } : {}) }), { board: boardId, ...(say ? { say } : {}) })

export const setFree = (boardId: string, mode: FlowFocus['mode'], free: string[]): Promise<unknown> =>
  act(() => call('flowSetFocus', { boardId, mode, free }), { board: boardId })

export async function startFollowing(boardId: string): Promise<void> {
  if (await confirmDialog({ title: L('ui.flow.plan.followTitle'), body: L('ui.flow.plan.followText'), confirm: L('ui.flow.plan.follow') })) await setFocus(boardId, 'on', undefined, L('ui.flow.plan.following'))
}
export async function turnOff(boardId: string): Promise<void> {
  if (await confirmDialog({ title: L('ui.flow.plan.offTitle'), body: L('ui.flow.plan.offText'), confirm: L('ui.flow.plan.turnOff') })) await setFocus(boardId, 'off', undefined, L('ui.flow.plan.turnedOff'))
}
