// A draft becomes a card: the card, its subtasks in order, their documents and links, whole or not at all. Documents are
// another database, so they go in first and come out again if the rest fails; the board's part is one transaction, and
// nobody is told of anything until it is in. Then, when asked, the agents' first steps start.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { MAX_CARD_NOTE, MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, NORMAL, type Card, type DraftSubtask } from '../shared/cards'
import { effectiveAccess, personMay, visibleFolderIds } from '../shared/doc-access'
import { actorOfPerson, folderPathWithin, type Doc } from '../shared/docs'
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import { isTeam, MAX_TASK_NOTES, type Person, type Task } from '../shared/types'
import { agentsFor, hiddenAgentError } from './access-policy'
import { wall } from './attention-rpc'
import { isPause } from '../shared/board-work'
import { claim } from './board-claim'
import type { CardDrafts } from './card-drafts'
import { saveCard } from './cards'
import type { Draft, StoredFile } from './db-card-drafts'
import { trashedError } from './docs-core'
import { assignTo } from './human-tasks'
import { cleanTaskText, cleanTaskTitle } from './task-tools'
import type { NoticeInput } from '../shared/attention'

const SHARED = 'cardAttachRoot' // the folder the whole team reads attachments in, made once

// 18:00 of that day where the person is: as their screen says it, else in the zone their notices are set in, else the server's.
function dueAt(deps: CardDrafts['deps'], person: Person, day: string, said?: number): number {
  if (said !== undefined && Math.abs(said - Date.parse(`${day}T18:00:00Z`)) <= 14 * 3_600_000) return said
  const prefs = deps.db.attentionPrefs(person.id)
  const tz = prefs?.quiet?.tz ?? prefs?.digest?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const guess = Date.parse(`${day}T18:00:00Z`)
  const first = guess - (wall(tz, guess) - guess)
  return guess - (wall(tz, first) - first) // twice, for a day the clocks change
}

// The steps that have a name, each `after` still pointing at the right one.
function steps(list: DraftSubtask[], title: string): DraftSubtask[] {
  const at: (number | undefined)[] = []
  const out: DraftSubtask[] = []
  list.slice(0, MAX_CARD_TASKS).forEach((s, i) => {
    const { after: was, ...rest } = s
    const after = was !== undefined && was < i ? at[was] : undefined
    const name = cleanTaskTitle(s.title)
    at[i] = name ? out.length : after // one with no name hands its place on
    if (name) out.push({ ...rest, title: name, ...(after !== undefined ? { after } : {}) })
  })
  return out.length ? out : [{ title: cleanTaskTitle(title) }]
}

export async function makeCard(drafts: CardDrafts, person: Person, d: Draft, p: { start: boolean; share?: string[]; dueAt?: number }): Promise<Card> {
  const { deps } = drafts
  const { db, docs } = deps
  const draft = d.card
  const title = cleanTaskTitle(draft?.title).slice(0, MAX_CARD_TITLE)
  if (!draft || !title) throw new UserError(L('core.cards.giveTheCardAName'))
  const list = steps(draft.subtasks, title)
  // All checked before anything is written.
  const agents = new Map(agentsFor(db, person, db.agents()).filter((a) => !a.deleted && isTeam(a)).map((a) => [a.id, a]))
  const people = db.people()
  for (const s of list) {
    if (s.agentId && !agents.has(s.agentId)) throw new Error(hiddenAgentError())
    if (s.personId && !people.some((x) => x.id === s.personId)) throw new UserError(L('core.index.thatPersonIsNoLongerHere'))
  }
  const epic = draft.epicId ? db.epic(draft.epicId) : undefined
  const epicId = epic?.owner === person.id ? epic.id : undefined
  const start = p.start && !deps.settings().paused

  const made: Doc[] = []
  const later: (() => void)[] = []
  const boards = new Set([person.id]) // whose boards read again, once each, however many steps there are
  const quiet = {
    ...deps.delivery,
    emit: (e: CoreEvent) => void (e.type === 'tasks' && e.for ? boards.add(e.for) : later.push(() => deps.emit(e))),
    notice: (n: NoticeInput) => void later.push(() => deps.delivery.notice?.(n))
  }
  let card: Card
  const ids: string[] = []
  try {
    const docIds = await attach(drafts, person, d, new Set(p.share ?? []), made)
    card = db.tx(() => {
      const saved = saveCard(quiet, { title, description: cleanTaskText(draft.description, MAX_CARD_TEXT), ...(epicId ? { epicId } : {}) }, person.id)
      // Normal is left unset, so the card still takes after its most pressing task.
      if (draft.priority !== NORMAL) db.board.saveCard({ ...saved, priority: draft.priority })
      const now = Date.now()
      for (const docId of docIds) db.board.addDoc({ cardId: saved.id, docId, id: randomUUID(), by: person.id, at: now })
      const due = draft.due ? dueAt(deps, person, draft.due, p.dueAt) : undefined
      const folders = docIds.length ? docs.index.folders() : []
      list.forEach((s, i) => {
        const blockedBy = s.after === undefined ? undefined : ids[s.after]
        // A person's card shows them nothing of its documents (forAssignee): the ones they can open are named in the task.
        const who = s.personId && s.personId !== person.id ? people.find((x) => x.id === s.personId) : undefined
        const named = who
          ? docIds.flatMap((id) => {
              const doc = docs.index.doc(id)
              return doc && personMay(who, folders, doc.folderId, 'view') ? [`- ${[...folderPathWithin(folders, doc.folderId, visibleFolderIds(who, folders)), doc.name].join(' › ')}`] : []
            })
          : []
        const notes = named.length ? `${L('core.cardMake.attached')}\n${named.join('\n')}`.slice(0, MAX_TASK_NOTES) : undefined
        const task: Task = {
          id: randomUUID(),
          owner: person.id,
          title: s.title,
          position: i + 1,
          createdAt: now + i,
          cardId: saved.id,
          ...(notes ? { notes } : {}),
          ...(s.agentId ? { agentId: s.agentId } : {}),
          ...(due ? { dueAt: due } : {}),
          ...(blockedBy ? { blockedBy } : {}),
          // Freed, or left out of the first start, an agent's starts by itself (board-order.ts).
          // "Only create" holds it: the app hands out tasks by itself where that is on. Paused, no one chose: as any other.
          ...(start && (s.agentId || blockedBy) ? { autoStart: true } : !p.start && !deps.settings().paused && s.agentId ? { autoStart: false } : {}),
          // One's own step, or one that waits, is theirs without a notice; its turn is told when it is freed.
          ...(s.personId && (blockedBy || !who) ? { personId: s.personId, ...(blockedBy ? {} : { assignedAt: now }) } : {})
        }
        db.saveTask(task)
        db.setTaskCard(task.id, saved.id)
        if (who && !blockedBy) assignTo(quiet, task, who.id, { name: person.name, agentId: null })
        ids.push(task.id)
      })
      // The helper's thread is the card's conversation from here on (card-talk.ts).
      if (d.helper && d.threadId && db.message(d.threadId)) {
        const text = cleanTaskText(d.text, MAX_CARD_NOTE) || title
        db.board.addNote({ id: randomUUID(), cardId: saved.id, at: now, by: person.id, text, agentId: d.helper, messageId: d.threadId })
      }
      return db.board.card(saved.id)!
    })
  } catch (e) {
    for (const doc of made) {
      try {
        docs.purgeDoc(docs.trashDoc(doc, actorOfPerson(person.id)))
      } catch (x) {
        console.error('[card-make] a document stayed behind', x)
      }
    }
    throw e
  } finally {
    if (made.length) docs.deps.emit()
  }
  drafts.remove(d)
  for (const tell of later) tell()
  for (const id of boards) deps.emit({ type: 'tasks', for: id })

  // Only the steps that wait for nothing, each agent's together. One that doesn't start leaves the card as it is.
  if (start)
    for (const agentId of new Set(list.flatMap((s) => (s.after === undefined && s.agentId ? [s.agentId] : [])))) {
      try {
        const tasks = list.flatMap((s, i) => (s.after === undefined && s.agentId === agentId ? [db.task(ids[i]!)!] : [])).filter((t) => !isPause(t))
        if (!tasks.length) continue
        claim(deps.delivery, deps.settings(), agents.get(agentId)!, tasks, person, tasks) // ranked among themselves: no read of the board
      } catch (e) {
        console.error('[card-make] could not start', e)
      }
    }
  return card
}

// The draft's files as documents the card can point at. A new one goes to the person's own folder (their agents open it
// there), or, when they said so, to the one the whole team reads. `made`: what to take out again if the card fails.
async function attach(drafts: CardDrafts, person: Person, d: Draft, share: Set<string>, made: Doc[]): Promise<string[]> {
  const { docs } = drafts.deps
  if (!d.files.length) return []
  docs.need()
  const by = actorOfPerson(person.id)
  const keep = async (folderId: string, name: string, data: Buffer): Promise<string> => {
    const doc = await docs.create({ folderId, name, data, by })
    made.push(doc)
    return doc.id
  }
  const mine = (): string => {
    const find = () => docs.personalRoot(docs.index.folders(), person.id)
    if (!find()) docs.tree(person) // makes it
    return find()!.id
  }
  const team = (): string => {
    const known = docs.index.meta(SHARED)
    // One whose access was narrowed since no longer does what the person was told: another is made.
    if (known && docs.index.folders().some((f) => f.id === known && !!f.access?.everyone)) return known
    // Not saveFolder: sharing one's own file must not need an admin.
    const folder = docs.createFolder({ parentId: null, name: L('core.cardMake.sharedFolder'), rule: L('core.cardMake.sharedFolderRule'), access: { everyone: 'view', allAgents: 'read', people: {}, agents: {}, sectors: {} }, by })
    docs.index.setMeta(SHARED, folder.id)
    return folder.id
  }
  const ids: string[] = []
  for (const file of d.files) {
    if (!file.docId) {
      ids.push(await keep(share.has(file.id) ? team() : mine(), file.name, read(drafts, d, file)))
      continue
    }
    const doc = docs.docFor(person, file.docId) // throws when they may no longer see it
    if (doc.trashedAt) throw trashedError()
    // Only their own personal one can be given to the team, as a copy: the team's own keep who sees them.
    const copy = share.has(file.id) && effectiveAccess(docs.index.folders(), doc.folderId).privateTo === person.id
    ids.push(copy ? await keep(team(), doc.name, docs.bytes(doc)) : doc.id)
  }
  return ids
}

const read = (drafts: CardDrafts, d: Draft, file: StoredFile): Buffer => {
  try {
    return readFileSync(drafts.path(d.id, file))
  } catch {
    throw new UserError(L('core.cardDrafts.fileGone', { name: file.name }))
  }
}
