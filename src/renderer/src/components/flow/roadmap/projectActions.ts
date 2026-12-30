// Everything a person does to a project, from the timeline, the list or its page: shown at once, with what its dates
// push, and undone where it can be. What each gives back is act()'s answer: undefined when it didn't go through.
import { L } from '../../../../../shared/lang'
import { daysTo, moveMilestones, push } from '../../../../../shared/flow/progress'
import { leadsTo } from '../../../../../shared/flow/rules'
import type { FlowMilestone, FlowProject } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowDone, FlowProjectRow, FlowProjectView } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { act, flowNow, type Act } from '../../../store/flow'
import { confirmDialog } from '../../Dialogs'

type Done = Promise<FlowDone | undefined>
export interface Span { start: string; end: string }
export interface Dates { start?: string | null; end?: string | null } // null takes it off; left out stays
export interface ProjectChange { name?: string; categoryId?: string | null; lead?: string | null; why?: string | null; doneWhen?: string | null; outOfScope?: string | null }

// ---------- dates, and what they push ----------

// As the core does it: open milestones go along when the project changes place, not length.
export function withDates<P extends Pick<FlowProject, 'start' | 'end' | 'milestones'>>(p: P, d: Dates): P {
  const start = d.start === undefined ? p.start : (d.start ?? undefined)
  const end = d.end === undefined ? p.end : (d.end ?? undefined)
  if (start === p.start && end === p.end) return p
  const whole = start && end && p.start && p.end && daysTo(p.start, p.end) === daysTo(start, end)
  return { ...p, start, end, milestones: whole ? moveMilestones(p, daysTo(p.start!, start)) : p.milestones }
}
// The projects as they would be. Those that stay are the same objects, so only what moves is drawn again.
function pushing(all: FlowProjectRow[], from: string, change: (p: FlowProjectRow) => FlowProjectRow): { all: FlowProjectRow[]; moved: string[] } {
  const next = all.map(change)
  const copies = next.map((p) => ({ ...p })) // push() writes on what it gets
  const moved = new Map(push(copies, from).map((p) => [p.id, p]))
  return { all: next.map((p) => moved.get(p.id) ?? p), moved: [...moved.keys()] }
}
export const datesPlan = (all: FlowProjectRow[], id: string, d: Dates): { all: FlowProjectRow[]; moved: string[] } => pushing(all, id, (p) => (p.id === id ? withDates(p, d) : p))
export const linkPlan = (all: FlowProjectRow[], id: string, before: string): { all: FlowProjectRow[]; moved: string[] } =>
  pushing(all, before, (p) => (p.id === id && !p.after.includes(before) ? { ...p, after: [...p.after, before] } : p))
// Would each wait for the other?
export const circles = (all: FlowProjectRow[], id: string, before: string): boolean => id === before || leadsTo(all, before, id)

// Puts dates back as they were, the first to change first. A date put back may push again who came after it, so whoever
// moved on the way goes back too; as nothing comes after itself, it ends.
async function putBack(was: FlowProjectRow[], ids: string[]): Promise<void> {
  const queue = [...ids]
  for (let left = 200; queue.length && left; left--) {
    const p = was.find((x) => x.id === queue[0])
    queue.shift()
    if (!p) continue
    const r = await call('flowEditProject', { projectId: p.id, start: p.start ?? null, end: p.end ?? null })
    for (const x of r.pushed ?? []) if (!queue.includes(x.id)) queue.push(x.id)
  }
}

const inView = (v: FlowBoardView, id: string, to: (all: FlowProjectRow[]) => FlowProjectRow[], own?: (p: FlowProject) => FlowProject): Pick<Act<FlowDone>, 'board' | 'patch' | 'project'> => ({
  board: v.board.id,
  patch: (b) => ({ ...b, projects: to(b.projects) }),
  ...(own ? { project: { id, to: (x: FlowProjectView) => ({ ...x, project: own(x.project) }) } } : {})
})

export function setDates(v: FlowBoardView, p: FlowProjectRow, d: Dates): Done {
  const was = v.projects
  if (withDates(p, d) === p) return Promise.resolve({})
  return act(() => call('flowEditProject', { projectId: p.id, ...d }), {
    ...inView(v, p.id, (all) => datesPlan(all, p.id, d).all, (x) => withDates(x, d)),
    say: (r) => L('ui.flow.road.datesChanged', { n: r.pushed?.length ?? 0 }),
    undo: (r) => () => putBack(was, [p.id, ...(r.pushed ?? []).map((x) => x.id)])
  })
}

// `p` comes after `before`, or stops coming after it.
export function link(v: FlowBoardView, p: FlowProjectRow, before: FlowProjectRow, on = true): Done {
  const was = v.projects
  const drop = (x: FlowProjectRow): FlowProjectRow => ({ ...x, after: x.after.filter((id) => id !== before.id) })
  const own = (x: FlowProject): FlowProject => {
    if (!on) return { ...x, after: x.after.filter((id) => id !== before.id) }
    const to = linkPlan(was, p.id, before.id).all.find((y) => y.id === p.id)
    return to ? { ...withDates(x, { start: to.start, end: to.end }), after: to.after } : x
  }
  return act(() => call('flowLinkProjects', { projectId: p.id, afterId: before.id, linked: on }), {
    ...inView(v, p.id, (all) => (on ? linkPlan(all, p.id, before.id).all : all.map((x) => (x.id === p.id ? drop(x) : x))), own),
    say: (r) => {
      if (!on) return L('ui.flow.road.unlinked', { name: p.name, before: before.name })
      const n = (r.pushed?.length ?? 0) + (r.dates ? 1 : 0)
      return n ? L('ui.flow.road.linkedMoved', { name: p.name, before: before.name, n }) : L('ui.flow.road.linked', { name: p.name, before: before.name })
    },
    undo: (r) => async () => {
      const back = await call('flowLinkProjects', { projectId: p.id, afterId: before.id, linked: !on })
      const moved = on ? r : back // linked again, it may be pushed away from where it was
      await putBack(was, [...(moved.dates ? [p.id] : []), ...(moved.pushed ?? []).map((x) => x.id)])
    }
  })
}

// ---------- its facts ----------

const taken = <P extends object>(p: P, c: ProjectChange): P => Object.fromEntries(Object.entries({ ...p, ...c }).map(([k, x]) => [k, x ?? undefined])) as P
const short = ({ why: _w, doneWhen: _d, outOfScope: _o, ...row }: ProjectChange): ProjectChange => row // the board doesn't carry the long texts
// `base`: each long text as it was when its writing began, so it isn't saved over someone else's newer one.
export function edit(v: FlowBoardView, p: FlowProjectRow, c: ProjectChange, base?: Partial<Record<'why' | 'doneWhen' | 'outOfScope', string>>): Done {
  return act(() => call('flowEditProject', { projectId: p.id, ...c, ...(base ? { base } : {}) }), inView(v, p.id, (all) => all.map((x) => (x.id === p.id ? taken(x, short(c)) : x)), (x) => taken(x, c)))
}

// ---------- milestones ----------

const sorted = (all: FlowMilestone[]): FlowMilestone[] => [...all].sort((a, b) => a.date.localeCompare(b.date))
const milestones = (v: FlowBoardView, id: string, to: (all: FlowMilestone[]) => FlowMilestone[]): ReturnType<typeof inView> =>
  inView(v, id, (all) => all.map((x) => (x.id === id ? { ...x, milestones: to(x.milestones) } : x)), (x) => ({ ...x, milestones: to(x.milestones) }))

export function addMilestone(v: FlowBoardView, p: FlowProjectRow, name: string, date: string): Done {
  const made: FlowMilestone = { id: `new-${crypto.randomUUID()}`, name, date }
  return act(() => call('flowSaveMilestone', { projectId: p.id, name, date }), milestones(v, p.id, (all) => (all.some((m) => m.name === name && m.date === date) ? all : sorted([...all, made]))))
}
// `say`: moved on the timeline, away from any field.
export function saveMilestone(v: FlowBoardView, p: FlowProjectRow, m: FlowMilestone, c: { name?: string; date?: string; done?: boolean }, say?: string): Done {
  const to = (x: FlowMilestone): FlowMilestone => {
    const { done, ...rest } = { ...x, ...c }
    return { ...rest, ...(done ? { done: true as const } : {}) }
  }
  return act(() => call('flowSaveMilestone', { projectId: p.id, milestoneId: m.id, ...c }), {
    ...milestones(v, p.id, (all) => sorted(all.map((x) => (x.id === m.id ? to(x) : x)))),
    ...(say ? { say, undo: () => () => call('flowSaveMilestone', { projectId: p.id, milestoneId: m.id, name: m.name, date: m.date, done: !!m.done }) } : {})
  })
}
export function removeMilestone(v: FlowBoardView, p: FlowProjectRow, m: FlowMilestone): Done {
  return act(() => call('flowRemoveMilestone', { projectId: p.id, milestoneId: m.id }), {
    ...milestones(v, p.id, (all) => all.filter((x) => x.id !== m.id)),
    say: L('ui.flow.project.milestoneGone', { name: m.name }),
    undo: () => () => call('flowSaveMilestone', { projectId: p.id, name: m.name, date: m.date, ...(m.done ? { done: true } : {}) })
  })
}

// ---------- the end ----------

export async function finish(v: FlowBoardView, p: FlowProjectRow, done: boolean): Done {
  if (done && p.sum.open && !(await confirmDialog({ title: L('ui.flow.project.finishAsk', { n: p.sum.open }), body: L('ui.flow.project.finishStay', { n: p.sum.open }), confirm: L('ui.flow.project.finish') }))) return undefined
  const to = <P extends { doneAt?: number }>(x: P): P => ({ ...x, doneAt: done ? flowNow() : undefined })
  return act(() => call('flowFinishProject', { projectId: p.id, done }), {
    ...inView(v, p.id, (all) => all.map((x) => (x.id === p.id ? to(x) : x)), to),
    say: done ? L('ui.flow.project.finished', { name: p.name }) : L('ui.flow.project.reopened', { name: p.name }),
    undo: () => () => call('flowFinishProject', { projectId: p.id, done: !done })
  })
}
// Its page closes by itself.
export async function remove(v: FlowBoardView, p: FlowProjectRow): Done {
  const body = [p.sum.cards ? L('ui.flow.project.cardsStay', { n: p.sum.cards }) : '', L('ui.flow.common.cantUndo')].filter(Boolean).join(' ')
  if (!(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: p.name }), body, confirm: L('ui.flow.project.delete'), danger: true }))) return undefined
  return act(() => call('flowDeleteProject', { projectId: p.id }), {
    board: v.board.id,
    patch: (b) => ({ ...b, projects: b.projects.filter((x) => x.id !== p.id).map((x) => (x.after.includes(p.id) ? { ...x, after: x.after.filter((id) => id !== p.id) } : x)), tiles: b.tiles.map((t) => (t.projectId === p.id ? { ...t, projectId: undefined } : t)) }),
    removes: p.id,
    say: L('ui.flow.common.wasDeleted', { name: p.name })
  })
}
