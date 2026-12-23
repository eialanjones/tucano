// The agents' side of creating work on cards (`criar_tarefa` with `cartao` or `subtarefas`, the similar-card check and
// the `prioridade` word): used by task-tools.ts and the other places that make tasks.
import { randomUUID } from 'node:crypto'
import { clockWords, parseClock } from '../shared/board-work'
import { MAX_CARD_TASKS, MAX_CARD_TITLE, similarOpenCard, type Card, type Priority } from '../shared/cards'
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import { MAX_AGENT_TASKS, MAX_TASK_NOTES, type Agent, type Person, type Routine, type Task } from '../shared/types'
import { findTask, notFound, taskRef } from './board-sight'
import { MAX_ABOUT } from './board-wait'
import { saveCard } from './cards'
import type { Db } from './db'
import { cleanTaskText, cleanTaskTitle, madeInToDo } from './task-tools'

const PRIORITIES: Record<string, Priority> = { urgente: 0, alta: 1, normal: 2, baixa: 3 }
export const PRIORITY_WORDS = Object.keys(PRIORITIES)
export const priorityFrom = (v: unknown): Priority | undefined => (typeof v === 'string' && Object.hasOwn(PRIORITIES, v.trim().toLowerCase()) ? PRIORITIES[v.trim().toLowerCase()] : undefined)

const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

// The owner's cards work can still be put on: not archived, and not with everything done.
export function openCards(db: Db, ownerId: string, tasks: Task[] = db.tasks(ownerId)): Card[] {
  return db.board.cards(ownerId).filter((c) => {
    const on = tasks.filter((t) => t.cardId === c.id)
    return !on.length || on.some((t) => t.state !== 'done')
  })
}
export function likeCard(db: Db, ownerId: string, title: string): Card | undefined {
  const tasks = db.tasks(ownerId)
  return similarOpenCard(title, openCards(db, ownerId, tasks), tasks)
}

// By its code (8 hex, like a task's) or its exact name.
export function findCard(cards: Card[], typed: string): Card | undefined {
  const raw = typed.trim().replace(/^\[|\]$/g, '')
  const id = raw.toLowerCase().replace(/-/g, '')
  if (/^[0-9a-f]{8,32}$/.test(id)) {
    const hit = cards.filter((c) => c.id.replace(/-/g, '').startsWith(id))
    if (hit.length === 1) return hit[0]
  }
  return cards.find((c) => plain(c.title) === plain(raw))
}
export const cardRef = (c: Pick<Card, 'id'>): string => c.id.replace(/-/g, '').slice(0, 8)

// Puts tasks after the ones a card already has, in the order given.
export function putOnCard(db: Db, taskIds: string[], cardId: string, ownerId: string): void {
  db.tx(() => {
    let last = Math.max(0, ...db.allTasks(ownerId).filter((t) => t.cardId === cardId && !taskIds.includes(t.id)).map((t) => t.position))
    for (const id of taskIds) {
      const t = db.task(id)
      if (!t) continue
      db.saveTask({ ...t, position: ++last })
      db.setTaskCard(id, cardId)
    }
  })
}

// The refusal when a card about the same is already open: what is in it, and how to add to it or insist.
export function similarRefusal(db: Db, card: Card): string {
  const on = db.tasks(card.owner).filter((t) => t.cardId === card.id && t.state !== 'done')
  const list = on.slice(0, 8).map((t) => `- [${taskRef(t)}] ${t.title}`).join('\n')
  return L('core.batch.thereIsASimilarCard', { code: cardRef(card), title: card.title, list: list || '-' })
}

// The text of `cartao`, or what a new card is called.
export const cardArg = (args: Record<string, unknown>): string => cleanTaskText(args['cartao'], MAX_CARD_TITLE).replace(/\s+/g, ' ')

type Outcome = { reply: string; error?: boolean; task?: Task }

// `criar_tarefa` with `cartao` or `subtarefas`: the card (found or made) with its tasks, in "A fazer".
export function createOnCard(db: Db, emit: (e: CoreEvent) => void, agent: Agent, owner: Person, args: Record<string, unknown>, pickable: Agent[], routine?: Routine): Outcome {
  const wanted = cardArg(args)
  const rows = (Array.isArray(args['subtarefas']) ? args['subtarefas'] : []).map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : {}))
  const asked = rows.length ? rows : [{ titulo: args['titulo'], detalhes: args['detalhes'] }]
  const tasks = db.tasks(owner.id)
  const cards = openCards(db, owner.id, tasks)
  let card = wanted ? findCard(cards, wanted) : undefined
  if (!card && /^\[?[0-9a-f]{8}\]?$/i.test(wanted)) return { reply: L('core.batch.noOpenCardWithThatCode', { code: wanted }), error: true }
  const name = wanted || cleanTaskTitle(args['titulo'])
  if (!card) {
    if (!name) return { reply: L('core.taskTools.taskTitleTituloIsMissing'), error: true }
    const like = args['cartao_novo'] === true ? undefined : similarOpenCard(name, cards, tasks)
    if (like) return { reply: similarRefusal(db, like), error: true }
  }
  const items: { title: string; doer: Agent; notes: string }[] = []
  const there: string[] = []
  for (const row of asked) {
    const title = cleanTaskTitle(row['titulo'])
    if (!title) return { reply: L('core.taskTools.taskTitleTituloIsMissing'), error: true }
    const para = String(row['para'] ?? args['para'] ?? '').trim().replace(/^@/, '').toLowerCase()
    const doer = para ? pickable.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : agent
    if (!doer) return { reply: L('core.taskTools.iCouldntFindParaOnTheTeam', { para, pickable: pickable.map((a) => `@${a.handle} (${a.name})`).join(', '), hasPickable: !!pickable.length }), error: true }
    if (tasks.some((t) => t.state !== 'done' && plain(t.title) === plain(title)) || items.some((i) => plain(i.title) === plain(title))) there.push(title)
    else items.push({ title, doer, notes: cleanTaskText(row['detalhes'], MAX_TASK_NOTES) })
  }
  if (!items.length) return { reply: L('core.taskTools.thatTaskIsAlreadyThereOn', { title: there.join('", "') }) }
  const onCard = card ? tasks.filter((t) => t.cardId === card!.id && t.state !== 'done' && t.createdBy).length : 0
  if (onCard + items.length > MAX_CARD_TASKS) return { reply: L('core.batch.tooManyTasksOnOneCard', { max: MAX_CARD_TASKS }), error: true }
  // The tasks of one card count as one of what an agent may crowd "A fazer" with.
  const made = madeInToDo(tasks, agent.id)
  const counted = !!card && tasks.some((t) => t.cardId === card!.id && t.createdBy === agent.id && !t.state)
  if (!counted && made >= MAX_AGENT_TASKS) return { reply: L('core.taskTools.youAlreadyHaveMadeTasksYou', { made, name: owner.name }), error: true }

  const now = Date.now()
  const clock = parseClock(args['comeca_em'], now)
  if (clock.error) return { reply: clock.error, error: true }
  const before = typeof args['tarefa_antes'] === 'string' && args['tarefa_antes'].trim() ? args['tarefa_antes'] : undefined
  const blocker = before ? findTask(tasks, before) : undefined
  if (before && !blocker) return { reply: L('core.taskTools.iDidNotFindTheTaskThatComesFirst', { notFound: notFound(tasks, before) }), error: true }
  if (blocker?.state === 'done') return { reply: L('core.taskTools.taskThatComesFirstIsDone', { title: blocker.title }), error: true }
  const until = clock.until
  const progress = blocker ? { text: '', at: now, kind: 'task' as const, about: blocker.title.slice(0, MAX_ABOUT), rounds: 0, ...(until !== undefined ? { until } : {}) } : until !== undefined ? { text: '', until, at: now } : undefined

  const wantedEpic = typeof args['epico'] === 'string' ? args['epico'].trim() : ''
  const open = db.epics(owner.id).filter((e) => e.state === 'open')
  const epic = wantedEpic ? open.find((e) => plain(e.title) === plain(wantedEpic)) : undefined
  if (wantedEpic && !epic) return { reply: L('core.taskTools.iCouldntFindTheEpicWanted', { wanted: wantedEpic, open: open.map((e) => `"${e.title}"`).join(', '), hasOpen: !!open.length }), error: true }

  const priority = priorityFrom(args['prioridade'])
  const saved: Task[] = items.map((i) => ({ id: randomUUID(), owner: owner.id, title: i.title, position: 0, createdAt: now, agentId: i.doer.id, createdBy: agent.id, ...(epic ? { epicId: epic.id } : {}), ...(i.notes ? { notes: i.notes } : {}), ...(routine ? { fromRoutine: routine.name } : {}), ...(blocker ? { blockedBy: blocker.id } : {}), ...(progress ? { progress } : {}) }))
  // All or nothing: never an empty card, or tasks left loose.
  card = db.tx(() => {
    const on = card ?? saveCard({ db, emit }, { title: name, ...(epic ? { epicId: epic.id } : {}) }, owner.id, agent.id)
    for (const t of saved) {
      db.saveTask(t)
      if (priority !== undefined) db.setTaskPriority(t.id, priority)
    }
    putOnCard(db, saved.map((t) => t.id), on.id, owner.id)
    return on
  })
  emit({ type: 'tasks', for: owner.id })
  const list = saved.map((t) => `- [${taskRef(t)}] ${t.title} (@${items.find((i) => i.title === t.title)!.doer.handle})`).join('\n')
  const reply = [
    L('core.batch.createdOnTheCard', { code: cardRef(card), title: card.title, list }),
    there.length ? L('core.batch.alreadyThereAndLeftOut', { titles: there.map((t) => `"${t}"`).join(', ') }) : '',
    until !== undefined ? L('core.batch.theyOnlyStartAt', { clockWords: clockWords(until) }) : ''
  ]
    .filter(Boolean)
    .join('\n')
  return { reply, task: db.task(saved[0]!.id)! }
}
