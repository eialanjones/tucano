// What the old "waits for that task" (blocked_by) becomes. Inside a card it is only the order of the steps. Between
// cards, the card waits when nothing on it can go on; otherwise just the step does. A link that would close a circle is
// left out: nothing on it could ever start.
import type { OldTask } from './migrate-read'
import { isOpen, type Unit } from './migrate-plan'
import type { Report } from './migrate-types'

export function link(all: Unit[], report: Report): void {
  const unitOf = new Map<string, Unit>()
  const task = new Map<string, OldTask>()
  for (const u of all) for (const t of u.tasks) (unitOf.set(t.id, u), task.set(t.id, t))
  const edges = new Map<string, Set<string>>() // card -> the cards it waits on
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    from === to || [...(edges.get(from) ?? [])].some((next) => !seen.has(next) && !!seen.add(next) && reaches(next, to, seen))
  const add = (u: Unit, on: Unit): boolean => {
    if (reaches(on.id, u.id)) {
      report.links.left.push({ card: u.out.title, on: on.out.title })
      return false
    }
    edges.set(u.id, (edges.get(u.id) ?? new Set()).add(on.id))
    return true
  }

  for (const u of all) {
    const open = u.tasks.filter(isOpen)
    const cross = new Map<string, Unit>() // task id -> the card of the open task it waits on
    for (const t of open) {
      if (!t.blockedBy) continue
      const blocker = task.get(t.blockedBy)
      if (!blocker || !isOpen(blocker)) report.links.gone++
      else if (unitOf.get(blocker.id) === u) report.links.inside++
      else cross.set(t.id, unitOf.get(blocker.id)!)
    }
    if (!cross.size) continue
    const stuck = new Set(cross.keys())
    for (let more = true; more; ) {
      more = false
      for (const t of open) if (!stuck.has(t.id) && t.blockedBy && stuck.has(t.blockedBy)) (stuck.add(t.id), (more = true))
    }
    if (stuck.size === open.length) {
      for (const on of new Set(cross.values())) {
        if (!add(u, on)) continue
        u.out.after.push(on.id)
        report.links.after.push({ card: u.out.title, on: on.out.title })
      }
      continue
    }
    for (const [id, on] of cross) {
      const t = task.get(id)!
      const step = u.steps.get(id)!
      // What waits on a person goes on waiting on them: the other card is only said.
      if (step.wait?.kind === 'person') {
        step.wait = { ...step.wait, text: `${step.wait.text} (também: espera “${on.out.title}”)` }
        report.links.appended++
        continue
      }
      if (!add(u, on)) continue
      const also = step.wait ? ` (também: ${step.wait.text})` : '' // the wait it had on the clock or on someone
      step.wait = { kind: 'task', about: on.id, text: `Espera “${on.out.title}”${also}`, since: t.progress?.since ?? t.progress?.at ?? t.createdAt }
      report.links.waits.push({ card: u.out.title, step: t.title, on: on.out.title })
    }
  }
}
