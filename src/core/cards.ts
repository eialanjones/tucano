// The board's cards (src/shared/cards.ts): creating and editing them, what goes on each, their one order, the documents
// hung on them and the indicators' rows. Every call takes the board's owner and checks that what it touches is theirs.
import { randomUUID } from 'node:crypto'
import {
  cardPriority,
  dropBetween,
  epicPriority,
  isPriority,
  MAX_CARD_TEXT,
  MAX_CARD_TITLE,
  METRICS,
  taskPriority,
  type Card,
  type CardDoc,
  type CardInput,
  type CardNote,
  type CardsState,
  type DocPlace,
  type Metric,
  type Priority,
  type Rank,
  type StatRow
} from '../shared/cards'
import { visibleFolderIds, type Requester } from '../shared/doc-access'
import { folderPathWithin, type DocFolder } from '../shared/docs'
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import type { Agent, Person, Task } from '../shared/types'
import type { Db } from './db'
import type { DocRow } from './db-cards'
import type { Docs } from './docs'
import { trashedError } from './docs-core'
import { cleanTaskText } from './task-tools'

export interface CardDeps {
  db: Db
  emit: (e: CoreEvent) => void
}

const MAX_LINK = 2_000
const MAX_LINK_NAME = 200

const cardGone = (): UserError => new UserError(L('core.cards.thatCardNoLongerExists'))
const taskGone = (): UserError => new UserError(L('core.goals.thatTaskNoLongerExists'))
const epicGone = (): UserError => new UserError(L('core.goals.thatEpicNoLongerExists'))
const linkGone = (): UserError => new UserError(L('core.cards.thatLinkIsNoLongerThere'))
const oneLine = (s: unknown, max: number): string => cleanTaskText(s, max).replace(/\s+/g, ' ')

const mineCard = (db: Db, id: string, owner: string): Card => {
  const c = db.board.card(id)
  if (!c || c.owner !== owner) throw cardGone()
  return c
}
// A card work can still be put on.
export const liveCard = (db: Db, id: string, owner: string): Card => {
  const c = mineCard(db, id, owner)
  if (c.archivedAt) throw new UserError(L('core.cards.thatCardIsArchived'))
  return c
}
const mineTask = (db: Db, id: string, owner: string): Task => {
  const t = db.task(id)
  if (!t || t.owner !== owner) throw taskGone()
  return t
}
const mineEpicId = (db: Db, id: string, owner: string): string => {
  if (db.epic(id)?.owner !== owner) throw epicGone()
  return id
}
// The card a task may be put on by someone else's hand (the saveTask RPC).
export const checkCard = (db: Db, id: string, owner: string): void => void liveCard(db, id, owner)
export function checkPriority(p: unknown): asserts p is Priority | null {
  if (p !== null && !isPriority(p)) throw new UserError(L('core.cards.pickAValidPriority'))
}

const tasksOn = (tasks: Task[], cardId: string): Task[] => tasks.filter((t) => t.cardId === cardId)
const changed = (deps: CardDeps, owner: string): void => deps.emit({ type: 'tasks', for: owner })

// ---------- cards ----------

// `by`: the agent writing it, when it isn't the person: what it writes about the card is a draft until they edit it.
export function saveCard(deps: CardDeps, input: CardInput, owner: string, by?: string): Card {
  const { db } = deps
  const prev = input.id ? mineCard(db, input.id, owner) : undefined
  const title = input.title === undefined ? (prev?.title ?? '') : oneLine(input.title, MAX_CARD_TITLE)
  if (!title) throw new UserError(L('core.cards.giveTheCardAName'))
  const description = input.description === undefined ? prev?.description : cleanTaskText(input.description, MAX_CARD_TEXT) || undefined
  const draft = description === prev?.description ? prev?.draft : by && description ? (true as const) : undefined
  const epicId = input.epicId === undefined ? prev?.epicId : input.epicId ? mineEpicId(db, input.epicId, owner) : undefined
  const now = Date.now()
  const base: Card = prev ?? { id: randomUUID(), owner, title, position: now, createdAt: now, ...(by ? { createdBy: by } : {}) }
  const { description: _d, draft: _r, epicId: _e, ...kept } = base
  const position = epicId && epicId !== prev?.epicId ? placeByProject(db, { ...base, epicId }, owner) : base.position
  const saved: Card = { ...kept, position, title, ...(description ? { description } : {}), ...(draft ? { draft } : {}), ...(epicId ? { epicId } : {}) }
  db.board.saveCard(saved)
  changed(deps, owner)
  return saved
}

export function archiveCard(deps: CardDeps, id: string, archived: boolean, owner: string): void {
  const { archivedAt, ...card } = mineCard(deps.db, id, owner)
  deps.db.board.saveCard({ ...card, ...(archived ? { archivedAt: archivedAt ?? Date.now() } : {}) })
  changed(deps, owner)
}

// Puts tasks on a card, or (null) takes them off the one they are on.
export function setCard(deps: CardDeps, taskIds: string[], cardId: string | null, owner: string): void {
  const { db } = deps
  if (cardId) liveCard(db, cardId, owner)
  // All checked before any is moved.
  const tasks = taskIds.map((id) => mineTask(db, id, owner))
  const coming = tasks.filter((t) => t.cardId !== (cardId ?? undefined)).sort((a, b) => a.createdAt - b.createdAt)
  db.tx(() => {
    if (cardId) append(db, coming, cardId, owner)
    else coming.forEach((t) => db.setTaskCard(t.id, null))
  })
  changed(deps, owner)
}

// On a card the steps run by position: these go after the ones already there, in the order given.
function append(db: Db, tasks: Task[], cardId: string, owner: string): void {
  let last = Math.max(0, ...tasksOn(db.allTasks(owner), cardId).map((t) => t.position))
  for (const t of tasks) {
    db.saveTask({ ...t, position: ++last })
    db.setTaskCard(t.id, cardId)
  }
}

// "Virar cartão": the task gets a card of its own, in the same project.
export function splitTask(deps: CardDeps, taskId: string, owner: string): Card {
  const { db } = deps
  const task = mineTask(db, taskId, owner)
  const old = task.cardId ? db.board.card(task.cardId) : undefined
  // Already alone on a card: that one is its own.
  if (old && !old.archivedAt && !db.allTasks(owner).some((t) => t.cardId === old.id && t.id !== task.id)) return old
  const now = Date.now()
  const epicId = old?.epicId ?? task.epicId
  const card: Card = {
    id: randomUUID(),
    owner,
    title: oneLine(task.title, MAX_CARD_TITLE),
    // A loose task keeps its place in line: it sorted by when it was made.
    position: task.cardId ? now : task.createdAt,
    createdAt: now,
    ...(epicId ? { epicId } : {})
  }
  db.tx(() => {
    db.board.saveCard(card)
    db.setTaskCard(task.id, card.id)
  })
  changed(deps, owner)
  return card
}

// `from`'s tasks, documents and notes go to `into`; `from` is archived, not deleted.
export function mergeCards(deps: CardDeps, from: string, into: string, owner: string): void {
  const { db } = deps
  if (from === into) throw new UserError(L('core.cards.pickAnotherCardToJoin'))
  const source = mineCard(db, from, owner)
  liveCard(db, into, owner)
  db.tx(() => {
    append(db, tasksOn(db.allTasks(owner), from).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt), into, owner)
    db.board.moveContents(from, into)
    db.board.saveCard({ ...source, archivedAt: Date.now() })
  })
  changed(deps, owner)
}

// ---------- priority and order ----------

export function setPriority(deps: CardDeps, p: { kind: 'card' | 'task' | 'epic'; id: string; priority: Priority | null }, owner: string): void {
  const { db } = deps
  checkPriority(p.priority)
  if (p.kind === 'card') {
    const { priority: _p, ...card } = mineCard(db, p.id, owner)
    db.board.saveCard({ ...card, ...(p.priority !== null ? { priority: p.priority } : {}) })
  } else if (p.kind === 'task') {
    db.setTaskPriority(mineTask(db, p.id, owner).id, p.priority)
  } else if (p.kind === 'epic') {
    setProjectPriority(deps, mineEpicId(db, p.id, owner), p.priority, owner)
    deps.emit({ type: 'goals', for: owner })
  } else throw new UserError(L('core.cards.pickAValidPriority'))
  changed(deps, owner)
}

// A card that just joined a project goes ahead of the cards that matter the same in less important projects.
function placeByProject(db: Db, card: Card, owner: string): number {
  const epics = new Map(db.epics(owner).map((e) => [e.id, e]))
  const tasks = db.tasks(owner)
  const weight = (c: Card): Priority => epicPriority(c.epicId ? epics.get(c.epicId) : undefined)
  const priority = cardPriority(card, tasksOn(tasks, card.id))
  const peers = db.board.cards(owner).filter((c) => c.id !== card.id && cardPriority(c, tasksOn(tasks, c.id)) === priority)
  const at = peers.findIndex((c) => weight(c) > weight(card))
  if (at < 0 || peers[at]!.position > card.position) return card.position
  return at ? (peers[at - 1]!.position + peers[at]!.position) / 2 : peers[at]!.position - 60_000
}

// Among cards that matter the same, the ones of more important projects take the earlier places.
export function setProjectPriority(deps: CardDeps, epicId: string, priority: Priority | null, owner: string): void {
  const { db } = deps
  db.setEpicPriority(epicId, priority)
  const epics = new Map(db.epics(owner).map((e) => [e.id, e]))
  const tasks = db.tasks(owner)
  const groups = new Map<Priority, Card[]>()
  for (const c of db.board.cards(owner)) {
    const p = cardPriority(c, tasksOn(tasks, c.id))
    groups.set(p, [...(groups.get(p) ?? []), c])
  }
  const weight = (c: Card): Priority => epicPriority(c.epicId ? epics.get(c.epicId) : undefined)
  db.tx(() => {
    for (const group of groups.values()) {
      const inPlace = [...group].sort((a, b) => a.position - b.position)
      const places = inPlace.map((c) => c.position)
      inPlace.sort((a, b) => weight(a) - weight(b)).forEach((c, i) => {
        if (c.position !== places[i]) db.board.saveCard({ ...c, position: places[i]! })
      })
    }
  })
}

// Dragged between two neighbours. Each id is a card's or a loose task's; moving a loose task gives it its own card.
export function placeCard(deps: CardDeps, p: { id: string; above?: string; below?: string }, owner: string): Card {
  const { db } = deps
  const tasks = db.tasks(owner)
  const rankOfCard = (c: Card): Rank => ({ priority: cardPriority(c, tasksOn(tasks, c.id)), position: c.position })
  const rankOf = (id: string | undefined): Rank | undefined => {
    if (!id || id === p.id) return undefined
    const card = db.board.card(id)
    if (card) return rankOfCard(mineCard(db, id, owner))
    const task = mineTask(db, id, owner)
    const on = task.cardId ? db.board.card(task.cardId) : undefined
    return on && !on.archivedAt ? rankOfCard(on) : { priority: taskPriority(task), position: task.createdAt }
  }
  const above = rankOf(p.above)
  const below = rankOf(p.below)
  let card = db.board.card(p.id)
  if (card) card = liveCard(db, p.id, owner)
  else {
    const task = mineTask(db, p.id, owner)
    const on = task.cardId ? db.board.card(task.cardId) : undefined
    card = on && !on.archivedAt ? on : splitTask(deps, task.id, owner)
  }
  const id = card.id
  const was = cardPriority(card, tasksOn(db.tasks(owner), id))
  const to = dropBetween(was, above, below)
  const saved: Card = { ...card, position: to.position, ...(to.priority !== was ? { priority: to.priority } : {}) }
  db.board.saveCard(saved)
  changed(deps, owner)
  return saved
}

// ---------- notes ----------

// A note as it is read. One asked of an agent (src/core/card-talk.ts) says which thread holds the answers, read off its
// message; with the message gone it is a plain note again.
export function noteView(db: Db, note: CardNote): CardNote {
  if (!note.messageId) return note
  const m = db.message(note.messageId)
  if (m) return { ...note, threadId: m.threadId ?? m.id }
  const { agentId: _a, messageId: _m, ...plain } = note
  return plain
}

// Only one's own, on one's own board.
export function removeCardNote(deps: CardDeps, id: string, owner: string): void {
  const note = deps.db.board.note(id)
  if (!note || note.by !== owner || deps.db.board.card(note.cardId)?.owner !== owner) return
  deps.db.board.removeNote(id)
  changed(deps, owner)
}

// ---------- documents and links ----------

const placeOf = (p: { cardId?: string; taskId?: string; epicId?: string }): DocPlace => (p.cardId ? { cardId: p.cardId } : p.taskId ? { taskId: p.taskId } : { epicId: p.epicId! })

function checkPlace(db: Db, place: DocPlace, owner: string): void {
  if ('cardId' in place) liveCard(db, place.cardId, owner)
  else if ('taskId' in place) mineTask(db, place.taskId, owner)
  else mineEpicId(db, place.epicId, owner)
}

// The folders, read once for a whole answer. Undefined: Documentos didn't open.
function foldersOf(docs: Docs, person: Person): { all: DocFolder[]; seen: Set<string> } | undefined {
  if (!docs.ready) return undefined
  const all = docs.index.folders()
  return { all, seen: visibleFolderIds(person, all) }
}

// A kept document or link as this person may see it now; undefined: nothing to show (deleted for good, or thrown away
// where they can't see it).
function viewOf(docs: Docs, folders: ReturnType<typeof foldersOf>, row: DocRow): CardDoc | undefined {
  const base = { ...placeOf(row as { cardId?: string; taskId?: string; epicId?: string }), id: row.id, at: row.at, by: row.by }
  if (!row.docId) return row.url ? { ...base, kind: 'link', url: row.url, name: row.name ?? row.url } : undefined
  // Nothing can be checked, so nothing is told.
  if (!folders) return { ...base, kind: 'restricted' }
  const d = docs.index.doc(row.docId)
  if (!d) return undefined
  if (!folders.seen.has(d.folderId)) return d.trashedAt ? undefined : { ...base, kind: 'restricted' }
  return {
    ...base,
    kind: 'doc',
    docId: d.id,
    name: d.name,
    ...(d.summary ? { summary: d.summary } : {}),
    size: d.size,
    updatedAt: d.updatedAt,
    version: d.version,
    folder: folderPathWithin(folders.all, d.folderId, folders.seen).join(' › '),
    ...(d.trashedAt ? { trashed: true as const } : {})
  }
}

export function listCards(db: Db, docs: Docs, person: Person): CardsState {
  const cards = db.board.cards(person.id)
  const on = new Set(cards.map((c) => c.id))
  const folders = foldersOf(docs, person)
  return {
    cards,
    docs: db.board.docRows(person.id).flatMap((row) => ('cardId' in row && !on.has(row.cardId) ? [] : (viewOf(docs, folders, row) ?? []))),
    notes: db.board.notes(person.id).filter((n) => on.has(n.cardId)).map((n) => noteView(db, n)),
    targets: db.board.targets(person.id)
  }
}

export function linkDoc(deps: CardDeps, docs: Docs, p: { cardId?: string; taskId?: string; epicId?: string; docId?: string; url?: string; name?: string }, person: Person): CardDoc {
  const { db } = deps
  if ([p.cardId, p.taskId, p.epicId].filter(Boolean).length !== 1) throw new UserError(L('core.cards.sayWhereItGoes'))
  if (!p.docId === !p.url) throw new UserError(L('core.cards.pickOneDocumentOrLink'))
  const place = placeOf(p)
  checkPlace(db, place, person.id)
  let what: { docId: string } | { url: string; name: string }
  if (p.docId) {
    docs.need()
    const d = docs.docFor(person, p.docId) // throws when they may not see it
    if (d.trashedAt) throw trashedError()
    what = { docId: d.id }
  } else {
    let link: URL | undefined
    try {
      link = new URL(p.url!.trim())
    } catch {}
    if (!link || (link.protocol !== 'http:' && link.protocol !== 'https:') || link.href.length > MAX_LINK) throw new UserError(L('core.cards.thatIsNotAWebAddress'))
    what = { url: link.href, name: oneLine(p.name, MAX_LINK_NAME) || oneLine(`${link.hostname}${link.pathname === '/' ? '' : link.pathname}`, MAX_LINK_NAME) }
  }
  // Already there: not hung twice.
  const had = db.board.docRowsOn([place]).find((r) => ('docId' in what ? r.docId === what.docId : r.url === what.url))
  const row: DocRow = had ?? { ...place, ...what, id: randomUUID(), by: person.id, at: Date.now() }
  if (!had) {
    db.board.addDoc(row)
    changed(deps, person.id)
  }
  return viewOf(docs, foldersOf(docs, person), row)!
}

export function unlinkDoc(deps: CardDeps, id: string, owner: string): void {
  const { db } = deps
  const row = db.board.docRow(id)
  if (!row) return
  const theirs = 'cardId' in row ? db.board.card(row.cardId)?.owner : 'taskId' in row ? db.task(row.taskId)?.owner : db.epic(row.epicId)?.owner
  if (theirs !== owner) throw linkGone()
  db.board.removeDoc(id)
  changed(deps, owner)
}

// What an agent working on this task for `requester` may read of what hangs on it: its own, its card's and its
// project's. A document out of the agent's reach is left out without a word.
export function agentDocsFor(db: Db, docs: Docs, task: Task, agent: Agent, requester: Requester): { docs: { id: string; path: string; summary: string }[]; links: { url: string; name: string }[] } {
  const card = task.cardId ? db.board.card(task.cardId) : undefined
  const mine = card && card.owner === task.owner && !card.archivedAt ? card : undefined
  const epics = [...new Set([mine?.epicId, task.epicId])].filter((id): id is string => !!id && db.epic(id)?.owner === task.owner)
  const rows = db.board.docRowsOn([{ taskId: task.id }, ...(mine ? [{ cardId: mine.id }] : []), ...epics.map((epicId) => ({ epicId }))])
  const paths = new Map(docs.foldersFor(agent, requester, 'read').map((f) => [f.id, f.path]))
  const out: ReturnType<typeof agentDocsFor> = { docs: [], links: [] }
  const seen = new Set<string>()
  for (const r of rows) {
    const key = r.docId ?? r.url ?? r.id
    if (seen.has(key)) continue
    seen.add(key)
    if (r.url) out.links.push({ url: r.url, name: r.name ?? r.url })
    const d = r.docId && docs.ready ? docs.index.doc(r.docId) : undefined
    if (!d || d.trashedAt || !paths.has(d.folderId)) continue
    out.docs.push({ id: d.id, path: `${paths.get(d.folderId)}/${d.name}`, summary: docs.unapproved(d) ? '' : d.summary })
  }
  return out
}

// ---------- indicators ----------

export function setTarget(deps: CardDeps, p: { metric: Metric; agentId?: string; value: number | null }, owner: string): void {
  if (!METRICS.includes(p.metric) || (p.value !== null && !(Number.isFinite(p.value) && p.value >= 0))) throw new UserError(L('core.cards.thatTargetIsNotValid'))
  deps.db.board.setTarget(owner, p.agentId ?? '', p.metric, p.value)
  changed(deps, owner)
}

// How a task closed as a repeat was worded before closedAs existed.
const REPEATED = ['Não foi feita: foi juntada', 'Repetida de [', 'Repeated, same as [']

// Every task the board ever had, as numbers only. A suggestion nobody accepted never was on it.
export const statRows = (db: Db, owner: string): StatRow[] =>
  db.allTasks(owner).filter((t) => !t.suggestedBy).map((t) => {
    const done = t.state === 'done'
    return {
      ...(t.agentId ? { agentId: t.agentId } : {}),
      made: t.createdAt,
      ...(done && t.doneAt ? { done: t.doneAt } : {}),
      // A verdict was given on a delivery: accepted, or sent back.
      ...((t.delivery && t.acceptedAt) || t.reviewRound ? { reviewed: true as const } : {}),
      back: t.reviewRound ?? 0,
      ...(done && (t.closedAs === 'repeated' || REPEATED.some((r) => t.result?.startsWith(r))) ? { repeated: true as const } : {})
    }
  })
