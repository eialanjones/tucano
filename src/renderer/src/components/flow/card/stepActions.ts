// Everything a person does to the subtasks of a card, and to the cards that wait for it. Shown at once, like the rest
// (cardActions.ts): what each gives back is act()'s answer, undefined when it didn't go through.
import { L } from '../../../../../shared/lang'
import type { FlowCardRef, FlowCardView, FlowDone, FlowStepView, FlowTile } from '../../../../../shared/flow/view'
import type { FlowWait } from '../../../../../shared/flow/types'
import { call } from '../../../rpc'
import { getState } from '../../../store'
import { act, flowCard, flowNow, type Act } from '../../../store/flow'

type Done = Promise<FlowDone | undefined>
type Patch = Pick<Act<FlowDone>, 'card' | 'tile'>
// null takes it off; what is left out stays.
export interface StepChange { title?: string; notes?: string; stageId?: string | null; dueAt?: number | null; ok?: boolean }

// Shown before the core gave it an id: it can't be changed until then.
export const isNew = (id: string): boolean => id.startsWith('new-')

const withSteps = (t: FlowTile, done: number, total: number): FlowTile => {
  const { steps: _s, ...rest } = t
  return total > 0 ? { ...rest, steps: [Math.max(0, Math.min(done, total)), total] } : rest
}
// The open card counts its own list; the board's card, which has only the numbers, goes up or down with it.
function change(t: FlowTile, to: (all: FlowStepView[]) => FlowStepView[], by: { done?: number; total?: number } = {}): Patch {
  return {
    tile: { id: t.id, to: (now) => (by.done || by.total ? withSteps(now, (now.steps?.[0] ?? 0) + (by.done ?? 0), (now.steps?.[1] ?? 0) + (by.total ?? 0)) : now) },
    card: {
      id: t.id,
      to: (c: FlowCardView) => {
        const steps = to(c.steps)
        return { ...c, steps, tile: withSteps(c.tile, steps.filter((s) => s.doneAt).length, steps.length) }
      }
    }
  }
}
// Without the keys whose value is undefined, so it looks like one the core sends.
const clean = (s: FlowStepView): FlowStepView => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as unknown as FlowStepView
const each = (ids: string[], to: (s: FlowStepView) => FlowStepView) => (all: FlowStepView[]): FlowStepView[] => all.map((s) => (ids.includes(s.id) ? clean(to(s)) : s))

function add(t: FlowTile, titles: string[]): Done {
  const known = new Set(flowCard(t.id)?.steps.map((s) => s.id))
  const rows = titles.map((title): FlowStepView => ({ id: `new-${crypto.randomUUID()}`, title }))
  // An answer that left after the core made them already brings them.
  const there = (all: FlowStepView[], title: string): boolean => all.some((s) => s.title === title && !known.has(s.id) && !isNew(s.id))
  return act(() => call('flowAddSteps', { cardId: t.id, steps: titles.map((title) => ({ title })) }), change(t, (all) => [...all, ...rows.filter((r) => !there(all, r.title))], { total: rows.length }))
}

// `base`: the notes when their writing began, so they aren't saved over someone else's newer ones.
function edit(t: FlowTile, s: FlowStepView, c: StepChange, base?: string): Done {
  return act(() => call('flowEditStep', { stepId: s.id, ...c, ...(base !== undefined ? { base } : {}) }), change(t, each([s.id], (now) => ({
    ...now,
    ...(c.title !== undefined ? { title: c.title } : {}),
    ...(c.notes !== undefined ? { notes: c.notes || undefined } : {}),
    ...('stageId' in c ? { stageId: c.stageId ?? undefined } : {}),
    ...('dueAt' in c ? { dueAt: c.dueAt ?? undefined } : {}),
    ...('ok' in c ? { ok: c.ok || undefined } : {})
  } as FlowStepView))))
}

function give(t: FlowTile, s: FlowStepView, who: string | null): Done {
  return act(() => call('flowStepWho', { stepIds: [s.id], who }), change(t, each([s.id], (now) => ({ ...now, who: who ?? undefined } as FlowStepView))))
}

function tick(t: FlowTile, s: FlowStepView, done: boolean): Done {
  return act(() => call('flowStepDone', { stepIds: [s.id], done }), change(t, each([s.id], (now) => ({
    ...now,
    doneAt: done ? flowNow() : undefined,
    doneBy: done ? (now.wait?.kind === 'person' && now.doneBy) || getState().you : undefined,
    ...(done ? { wait: undefined, mine: undefined } : {})
  } as FlowStepView)), { done: done ? 1 : -1 }))
}

const inOrder = (ids: string[]) => (all: FlowStepView[]): FlowStepView[] => {
  const at = new Map(ids.map((id, i) => [id, i]))
  return [...all].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || all.indexOf(a) - all.indexOf(b))
}
// `ids`: every one of them, the hidden ones too, or the core would send those to the end.
function order(t: FlowTile, ids: string[]): Done {
  return act(() => call('flowOrderSteps', { cardId: t.id, stepIds: ids }), change(t, inOrder(ids)))
}

// `undo`: only for one with nothing on it that would be lost.
function remove(t: FlowTile, s: FlowStepView, all: FlowStepView[], undo: boolean): Done {
  const back = async (): Promise<void> => {
    const made = await call('flowAddSteps', { cardId: t.id, steps: [{ title: s.title, ...(s.notes ? { notes: s.notes } : {}), ...(s.who ? { who: s.who } : {}), ...(s.stageId ? { stageId: s.stageId } : {}), ...(s.dueAt ? { dueAt: s.dueAt } : {}), ...(s.ok ? { ok: true } : {}) }] })
    const id = made.ids?.[0]
    if (!id) return
    // In its old place, among the ones still there.
    const now = new Set((await call('flowCard', { cardId: t.id })).steps.map((x: FlowStepView) => x.id))
    await call('flowOrderSteps', { cardId: t.id, stepIds: all.map((x) => (x.id === s.id ? id : x.id)).filter((x) => now.has(x)) })
  }
  return act(() => call('flowRemoveSteps', { stepIds: [s.id] }), {
    ...change(t, (now) => now.filter((x) => x.id !== s.id), { total: -1, done: s.doneAt ? -1 : 0 }),
    say: L('ui.flow.step.removed'),
    ...(undo ? { undo: () => back } : {})
  })
}

export interface WaitFor { kind: Exclude<FlowWait['kind'], 'person' | 'train'>; about: string; text: string; until?: number; label?: string }
function wait(t: FlowTile, s: FlowStepView, w: WaitFor | null): Done {
  const { label, until, ...rest } = w ?? ({} as WaitFor)
  const sent = w && { ...rest, ...(until ? { until: new Date(until).toISOString() } : {}) }
  return act(() => call('flowStepWait', { stepIds: [s.id], wait: sent }), change(t, each([s.id], (now) => ({
    ...now,
    wait: w ? { ...rest, since: flowNow(), ...(until ? { until } : {}), ...(label ? { label } : {}) } : undefined,
    ...(w ? { mine: undefined } : {})
  } as FlowStepView))))
}

// Yes closes it; no gives it back to who did it, with what is missing.
function answer(t: FlowTile, s: FlowStepView, ok: boolean, reason?: string): Done {
  return act(() => call('flowAnswerStep', { stepId: s.id, ok, ...(reason ? { reason } : {}) }), {
    ...(ok ? change(t, each([s.id], (now) => ({ ...now, doneAt: flowNow(), wait: undefined, mine: undefined } as unknown as FlowStepView)), { done: 1 }) : {}),
    ...(ok ? {} : { say: L('ui.flow.step.sentBack') }) // approved, it is ticked right there
  })
}

export const step = { add, edit, give, tick, order, remove, wait, answer }

// `other` waits, or no longer waits, for this card. The link belongs to the other one, but it is this window that shows it.
export function frees(t: FlowTile, other: FlowCardRef, on: boolean): Done {
  return act(() => call('flowLinkCards', { cardId: other.id, afterId: t.id, linked: on }), {
    tile: { id: other.id, to: (now) => {
      const left = (now.after ?? []).filter((id) => id !== t.id)
      const { after: _a, ...rest } = now
      return on ? { ...rest, after: [...left, t.id] } : left.length ? { ...rest, after: left } : rest
    } },
    card: { id: t.id, to: (c) => ({ ...c, next: [...c.next.filter((x) => x.id !== other.id), ...(on ? [other] : [])] }) }
  })
}

