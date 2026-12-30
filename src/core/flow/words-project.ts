// A project whole, as an agent reads it: why, dates, milestones, its cards by where they are, documents and notes.
import { isSettled, stageOf, type FlowWorld } from '../../shared/flow/rules'
import type { FlowProject } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Db } from '../db'
import type { Docs } from '../docs'
import type { Actor } from './world'
import { cardLine } from './words-board'
import { documents } from './words-card'
import { block, fence, labelIn, nameOf, one, sightOf, stepRef } from './words-sight'

const MOST = 25_000 // the whole answer: the oldest notes are left out first
const MAX_OPEN = 80
const MAX_DONE = 30

const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

// Only for who may see the board: the caller checks.
export function projectBrief(db: Db, who: Actor, w: FlowWorld, p: FlowProject, docs?: Docs): string {
  const b = w.board
  const others = db.flow.projects(b.id)
  const named = (all: FlowProject[]): string => all.map((x) => `${one(x.name, 80)}${x.doneAt ? ` (${L('core.flow.words.finished')})` : ''}`).join(', ')
  const category = b.categories.find((c) => c.id === p.categoryId)
  const out = [
    L('core.flow.project.stands', { name: one(p.name, 200), dates: `${p.start ?? '?'} → ${p.end ?? '?'}` }),
    [
      p.doneAt ? L('core.flow.words.doneOn', { date: day(p.doneAt) }) : '',
      p.lead ? L('core.flow.words.leadIs', { who: nameOf(db, who, p.lead) }) : L('core.flow.words.noLead'),
      category ? L('core.flow.words.categoryIs', { name: one(category.name, 60) }) : ''
    ].filter(Boolean).join(' · ')
  ]
  const section = (title: string, lines: string[]): void => void (lines.length && out.push('', title, ...lines))
  const words = (title: string, s?: string): void => section(title, s ? [block(s, Infinity)] : [])
  words(L('core.flow.words.projectWhy'), p.why)
  words(L('core.flow.words.projectDoneWhen'), p.doneWhen)
  words(L('core.flow.words.projectOutOfScope'), p.outOfScope)
  section(L('core.flow.project.milestonesTitle'), p.milestones.map((m) => `- ${m.date} ${one(m.name, 200)}${m.done ? ' ✓' : ''}`))
  section(L('core.flow.project.before'), others.some((x) => p.after.includes(x.id)) ? [named(others.filter((x) => p.after.includes(x.id)))] : [])
  section(L('core.flow.project.next'), others.some((x) => x.after.includes(p.id)) ? [named(others.filter((x) => x.after.includes(p.id)))] : [])

  const cards = db.flow.cardsOfProject(p.id)
  const open = cards.filter((c) => !isSettled(b, c))
  let room = MAX_OPEN
  for (const s of b.stages) {
    const here = open.filter((c) => c.stageId === s.id)
    section(`${one(s.name, 60)} (${here.length}):`, here.slice(0, room).map((c) => cardLine(db, who, w, c)))
    room = Math.max(0, room - here.length)
  }
  if (open.length > MAX_OPEN) out.push(L('core.flow.words.moreCards', { n: open.length - MAX_OPEN }))
  // One put away unfinished isn't told as finished.
  const over = cards.filter((c) => isSettled(b, c)).sort((x, y) => (y.doneAt ?? y.archivedAt!) - (x.doneAt ?? x.archivedAt!))
  const sight = sightOf(db, who, w)
  section(L('core.flow.project.cardsOver', { n: over.length }), [
    ...over.slice(0, MAX_DONE).map((c) => `- ${labelIn(sight, c)} · ${stageOf(b, c.stageId)?.done ? L('core.flow.words.doneOn', { date: day(c.doneAt ?? c.stageAt) }) : L('core.flow.words.archivedOn', { date: day(c.archivedAt!) })}`),
    ...(over.length > MAX_DONE ? [L('core.flow.words.leftOut', { n: over.length - MAX_DONE })] : [])
  ])
  section(L('core.flow.words.documentsTitle'), documents(db, who, db.flow.docs({ projectId: p.id }), docs))

  const notes = db.flow.notes({ projectId: p.id }).map((n) => `- ${day(n.at)} ${nameOf(db, who, n.by)}${n.stepId ? ` [${stepRef({ id: n.stepId })}]` : ''}:\n${block(n.text, Infinity)}`)
  let from = notes.length
  for (let left = MOST - out.join('\n').length; from > 0 && ((left -= notes[from - 1]!.length + 1) > 0 || notes.length - from < 10); from--);
  section(L('core.flow.project.notesTitle', { n: notes.length }), [...(from ? [L('core.flow.words.leftOut', { n: from })] : []), ...notes.slice(from)])
  return fence(out)
}
