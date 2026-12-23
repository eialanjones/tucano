// What each project adds up to. Progress counts both ways a task belongs to one (its card's project or its own
// epicId), each task once. Pure.
import { epicPriority, type Card, type CardDoc } from '../../../../shared/cards'
import type { Epic } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import { holderOf, isForeign, standing, type Board, type CardView } from './model'

export interface ProjectData {
  epic: Epic
  tasks: Task[]
  cards: CardView[]
  done: number
  you: number
  doing: number
  holders: string[] // who has something open in it
  due?: number
}

// The tasks of a project: its own (task.epicId) and those of its cards (the card's epicId). Each task once: the filter
// is over the list, so a task that counts both ways is still one. Shared by every project count.
export function epicTasks(list: Task[], cards: Card[], epicId: string): Task[] {
  const cardProject = new Map(cards.flatMap((c) => (c.epicId ? [[c.id, c.epicId] as const] : [])))
  return list.filter((t) => t.epicId === epicId || (!!t.cardId && cardProject.get(t.cardId) === epicId))
}

export function projectData(b: Board, epics: Epic[], cards: Card[]): ProjectData[] {
  const mine = b.all.filter((t) => !isForeign(t, b.you) && !t.suggestedBy)
  return epics
    .map((epic) => {
      const tasks = epicTasks(mine, cards, epic.id)
      const open = tasks.filter((t) => t.state !== 'done')
      const due = open.flatMap((t) => (t.dueAt ? [t.dueAt] : [])).sort((a, z) => a - z)[0]
      return {
        epic,
        tasks,
        cards: b.views.filter((v) => !v.foreign && (v.epicId === epic.id || v.tasks.some((t) => t.epicId === epic.id))),
        done: tasks.length - open.length,
        you: open.filter((t) => standing(b, t) === 'you').length,
        doing: open.filter((t) => standing(b, t) === 'doing').length,
        holders: [...new Set(open.flatMap((t) => holderOf(b, t) ?? []))],
        ...(due !== undefined ? { due } : {})
      }
    })
    .sort((a, z) => epicPriority(a.epic) - epicPriority(z.epic) || a.epic.position - z.epic.position)
}

export interface ProjectDoc {
  doc: CardDoc
  cards: CardView[] // the project's cards it hangs on; none: it is the project's own
}

// The project's documents: its own and its cards', each file or link once. The project's own place comes first.
export function projectDocs(p: ProjectData, all: CardDoc[]): ProjectDoc[] {
  const key = (d: CardDoc): string => (d.kind === 'doc' ? d.docId : d.kind === 'link' ? d.url : d.id)
  const out = new Map<string, ProjectDoc>()
  for (const doc of all) if ('epicId' in doc && doc.epicId === p.epic.id) out.set(key(doc), { doc, cards: [] })
  for (const v of p.cards)
    for (const doc of v.docs) {
      const found = out.get(key(doc))
      if (!found) out.set(key(doc), { doc, cards: [v] })
      else if (!('epicId' in found.doc) && !found.cards.includes(v)) found.cards.push(v)
    }
  return [...out.values()].sort((a, z) => z.doc.at - a.doc.at)
}
