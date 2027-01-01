// The new board's door for people: every method a screen calls. It checks what came, that the person sees the board it
// is about, and hands it to the op, which says who may. What a write answers is only what a screen says.
import { UserError } from '../../shared/errors'
import { canSee } from '../../shared/flow/rules'
import type { FlowNote } from '../../shared/flow/types'
import type { FlowDone } from '../../shared/flow/view'
import { L } from '../../shared/lang'
import type { Api, Method, Params } from '../../shared/rpc'
import { SHAPES, shapeError } from '../../shared/rpc-shapes'
import { flowOn, type Person } from '../../shared/types'
import type { EngineDeps } from './engine-send'
import { applyEffects } from './engine'
import type { OpResult } from './ops-base'
import type { BoardResult } from './ops-board'
import type { ProjectResult } from './ops-project'
import type { StartResult } from './ops-start'
import { cardMethods } from './rpc-cards'
import { planMethods } from './rpc-plan'
import { readMethods } from './rpc-read'
import { ruleMethods } from './rpc-rules'
import type { FlowApp } from './view-board'
import { personRole, type Actor } from './world'

export type FlowMethod = Extract<Method, `flow${string}`>
export type Has<M extends FlowMethod> = { [K in M]: (p: Params<K>, x: Call) => Awaited<ReturnType<Api[K]>> }
type FlowHandlers = { [M in FlowMethod]: (p: Params<M>, ctx: { person: Person }) => ReturnType<Api[M]> }

export interface FlowDoor extends FlowApp { halt: (replyIds: string[]) => void } // ends replies as a person's stop
// One call: who asks and what a handler needs to answer.
export interface Call extends FlowDoor {
  person: Person
  me: Actor
  ran: <R extends OpResult>(out: R, made?: string) => FlowDone
}

// ---------- what came ----------

// An item of a list or an object inside the params: the door only knows it is one.
export function checked<T>(v: T, shape: Record<string, string>): T {
  const wrong = shapeError(shape, v, true)
  if (wrong) throw new UserError(wrong)
  return clean(v as object, shape) as T
}
// Null in a field that can only be left out is that.
function clean(p: object, shape: Record<string, string>): object {
  return Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== undefined && (v !== null || !!shape[k]?.includes('|null'))))
}

// ---------- the board it is about ----------

const boardOf = (door: FlowApp, at: FlowNote | { cardId: string } | { projectId: string } | undefined): string | undefined =>
  !at ? undefined : 'projectId' in at ? door.deps.db.flow.project(at.projectId)?.boardId : door.deps.db.flow.card(at.cardId)?.boardId

// Something on a board this person can't see is told the same way as something that isn't there. The ops look at what
// they are given first, and would say more.
function assertSeen(door: FlowApp, person: Person, method: FlowMethod, p: Record<string, unknown>): void {
  const { db } = door.deps
  const sees = (boardId: string | undefined, gone: string): void => {
    const b = boardId ? db.flow.board(boardId) : undefined
    // An archived board is only for bringing back.
    if (!b || (b.archivedAt && method !== 'flowArchiveBoard') || !canSee(personRole(db, b, person.id))) throw new UserError(gone)
  }
  const cardGone = L('core.flow.ops.cardGone')
  if (typeof p['boardId'] === 'string') sees(p['boardId'], L('core.flow.ops.boardGone'))
  for (const key of ['cardId', ...(method === 'flowLinkCards' ? ['afterId'] : [])]) if (typeof p[key] === 'string') sees(db.flow.card(p[key])?.boardId, cardGone)
  if (typeof p['projectId'] === 'string' && method !== 'flowCreateCard' && method !== 'flowEditCard') sees(db.flow.project(p['projectId'])?.boardId, L('core.flow.project.gone'))
  const steps = [...(typeof p['stepId'] === 'string' ? [p['stepId']] : []), ...(Array.isArray(p['stepIds']) ? (p['stepIds'] as string[]) : [])]
  if (Array.isArray(p['stepIds']) && !steps.length) throw new UserError(L('core.flow.ops.stepGone'))
  for (const id of new Set(steps)) sees(boardOf(door, db.flow.step(id)), L('core.flow.ops.stepGone'))
  if (typeof p['noteId'] === 'string') sees(boardOf(door, db.flow.note(p['noteId'])), L('core.flow.ops.commentGone'))
  if (typeof p['rowId'] === 'string') sees(boardOf(door, db.flow.doc(p['rowId'])), cardGone)
}

// ---------- what a write answers ----------

type Out = OpResult & Omit<BoardResult, 'moved'> & Omit<ProjectResult, 'moved'> & Pick<StartResult, 'block'> & { moved?: number | true; halted?: number }
// `made`: the id of what was written, where the op says it in its line of history.
function done(out: Out, made?: string): FlowDone {
  const { event } = out
  const id = made ? event?.data?.[made] : (out.card?.id ?? out.project?.id ?? out.board?.id)
  const boardId = out.board?.id ?? out.card?.boardId ?? out.project?.boardId
  const stopped = out.halted ?? out.stopped.filter((x) => x.state === 'going').length
  const noLeads = (out.noLeads?.length ?? 0) + (out.noLead ? 1 : 0)
  // Another place in the same stage has nothing worth undoing.
  const moved = event && ['moved', 'sent_back'].includes(event.what) && event.data?.['from'] !== event.data?.['to']
  const answer: FlowDone = {
    id: typeof id === 'string' ? id : undefined,
    ids: Array.isArray(id) ? (id as string[]) : undefined,
    boardId,
    eventId: moved ? event.id : undefined,
    stopped: stopped || undefined,
    openSteps: out.openSteps || undefined,
    missing: out.missing,
    full: out.full,
    noLeads: noLeads || undefined,
    running: out.running?.length || undefined,
    version: out.board?.version,
    moved: typeof out.moved === 'number' ? out.moved || undefined : undefined,
    finished: out.finished || undefined,
    unwaited: out.unwaited?.length || undefined,
    access: out.access?.length ? out.access : undefined,
    changed: out.changed?.length ? out.changed : undefined,
    unlinked: out.unlinked?.length ? out.unlinked : undefined,
    dates: out.moved === true && out.project ? { start: out.project.start, end: out.project.end } : undefined,
    pushed: out.pushed?.length ? out.pushed.map((p) => ({ id: p.id, start: p.start, end: p.end })) : undefined,
    block: out.block
  }
  return JSON.parse(JSON.stringify(answer)) as FlowDone // only what there is
}

// ---------- all of them ----------

export function flowApi(door: FlowDoor): FlowHandlers {
  const deps: EngineDeps = door.deps
  const all = { ...readMethods, ...cardMethods, ...ruleMethods, ...planMethods } as Record<FlowMethod, (p: unknown, x: Call) => unknown>
  const gated = Object.entries(all).map(([name, fn]) => {
    const method = name as FlowMethod
    return [method, (given: unknown, ctx: { person: Person }): unknown => {
      if (!flowOn(deps.settings())) throw new UserError(L('core.flow.run.off'))
      const p = checked((given ?? {}) as Record<string, unknown>, SHAPES[method])
      assertSeen(door, ctx.person, method, p)
      const ran = (out: OpResult, made?: string): FlowDone => {
        applyEffects(deps, out)
        return done(out as Out, made)
      }
      return fn(p, { ...door, person: ctx.person, me: { id: ctx.person.id, kind: 'person' }, ran })
    }]
  })
  return Object.fromEntries(gated) as unknown as FlowHandlers
}
