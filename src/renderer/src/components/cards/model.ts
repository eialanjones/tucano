// The board as the screens read it: cards with their tasks, each task's standing and what waits on the person.
// Pure: it takes what the store has and derives, so every view (Quadro, Projetos, Time) reads the same thing.
import type { BoardChecker } from '../../../../shared/board-now'
import { bossOf } from '../../../../shared/org'
import { byRank, cardColumn, cardPriority, inCard, isFree, standingOf, taskPriority, type Card, type CardColumn, type CardDoc, type CardNote, type CardsState, type Priority, type Standing } from '../../../../shared/cards'
import { onClock, onTrain, queuedForReviewer, returnedWork } from '../../../../shared/board-work'
import { L, locale } from '../../../../shared/lang'
import type { Approval, Inbox, Task } from '../../../../shared/types'
import { dayStart, type BoardCard } from '../../board'
import { repliesIndex, workCardId } from '../epics/epics'
import { clockLabel, waitWords } from '../epics/WorkStatus'
import type { Agent } from '../../store'

export const NO_PROJECT_COLOR = 'var(--c-graphite)'
const PALETTE = ['violet', 'indigo', 'sky', 'teal', 'rose', 'amber', 'green', 'graphite']
// A project has no color of its own: its id picks one, the same everywhere.
export function projectColor(epicId: string | undefined): string {
  if (!epicId) return NO_PROJECT_COLOR
  let h = 0
  for (const ch of epicId) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `var(--c-${PALETTE[h % PALETTE.length]})`
}

// What a task's agent left the person: a question or an approval (`card` is where it was asked), or a run that stopped.
export interface Asked {
  card: BoardCard
  approval?: Approval
  question?: Inbox['questions'][number]
  stuck?: boolean
}

export interface CardView {
  key: string // the card's id, or "t:<task id>" for a task shown as a card of one
  card?: Card
  title: string
  epicId?: string
  priority: Priority
  position: number
  tasks: Task[] // in their order inside the card
  column: CardColumn
  docs: CardDoc[] // of the card and of its tasks
  notes: CardNote[]
  foreign?: true // someone else's task that was given to me: only what a person does with it
}

export interface Board {
  views: CardView[] // in the board's one order
  all: Task[] // every task read: mine, and the ones given to me from other boards
  you: string
  now: number
  asked: Map<string, Asked> // by task id
  queued: Set<string> // deliveries on their way to a checking agent
}

export interface BoardModelInput {
  you: string
  now: number
  tasks: Task[] // my board's
  forMe: Task[]
  cards: CardsState
  talk: BoardCard[] // boardCards() of the conversations
  approvals: Map<string, Approval>
  questions: Map<string, Inbox['questions'][number]>
  team: Agent[]
  checkers?: BoardChecker[] | undefined // who checks deliveries now (team agents); none while nothing is handed out
}

export const isForeign = (t: Task, you: string): boolean => !!you && t.owner !== you

function askedOf(input: BoardModelInput): Map<string, Asked> {
  const byId = new Map(input.talk.map((c) => [c.id, c]))
  const byReply = repliesIndex(input.talk)
  // The card, or a part handed on under it, that waits on the person.
  const waiting = (card: BoardCard | undefined, seen = new Set<string>()): BoardCard | undefined => {
    if (!card || seen.has(card.id)) return undefined
    seen.add(card.id)
    if (card.column === 'you') return card
    for (const p of card.parts) {
      const found = waiting(byId.get(p), seen)
      if (found) return found
    }
    return undefined
  }
  const out = new Map<string, Asked>()
  for (const t of input.tasks) {
    if (!t.workMessageId || t.state === 'done') continue
    const id = workCardId(t.workMessageId, byId, byReply)
    const card = id ? byId.get(id) : undefined
    if (!card) continue
    const q = waiting(card)
    if (q) {
      const approval = q.state === 'approval' ? input.approvals.get(q.last?.run?.approvalId ?? '') : undefined
      const question = q.state === 'question' && q.last ? input.questions.get(q.last.id) : undefined
      out.set(t.id, { card: q, ...(approval ? { approval } : {}), ...(question ? { question } : {}) })
    } else if (card.column === 'stuck' && t.state === 'doing') out.set(t.id, { card, stuck: true })
  }
  return out
}

const coversAll = (list: BoardChecker[]): boolean => list.some((c) => c.part === 'all') || (list.some((c) => c.part === 'backend') && list.some((c) => c.part === 'sites'))

// Who a delivery is on its way to: another checker or, for a checker's own work, their boss. Its kind isn't known
// here, so with a kind nobody covers it stays with the person rather than being hidden from them.
function checkerOf(input: BoardModelInput, t: Task): string | undefined {
  const list = input.checkers ?? []
  const others = list.filter((c) => c.id !== t.agentId)
  if (coversAll(others)) return others[0]!.id
  if (others.length === list.length || !coversAll(list)) return undefined
  const author = input.team.find((a) => a.id === t.agentId)
  return author && bossOf(input.team, author)?.id
}

export function buildBoard(input: BoardModelInput): Board {
  const { you, now, tasks, cards } = input
  const asked = askedOf(input)
  const teamIds = new Set(input.team.map((a) => a.id))
  const queued = new Set(tasks.filter((t) => queuedForReviewer(t, teamIds, checkerOf(input, t))).map((t) => t.id))
  const foreign = input.forMe.filter((t) => isForeign(t, you))
  const all = [...tasks, ...foreign]
  // One of mine that still waits for another task isn't with me yet.
  const mine = (t: Task): boolean => !!you && t.personId === you && t.state !== 'done' && !(t.blockedBy && all.some((x) => x.id === t.blockedBy && x.state !== 'done'))
  const column = (list: Task[]): CardColumn =>
    cardColumn(list.map((t) => (queued.has(t.id) ? { ...t, reviewStage: 'agent' as const } : t)), all, now, (t) => asked.has(t.id) || mine(t))
  const listed = new Map(cards.cards.filter((c) => !c.archivedAt).map((c) => [c.id, c]))
  const groups = new Map<string, Task[]>()
  const loose: Task[] = []
  const today = dayStart(now)
  const doneAt = (t: Task): number => t.acceptedAt ?? t.doneAt ?? 0
  for (const t of tasks) {
    if (t.cardId && listed.has(t.cardId)) (groups.get(t.cardId) ?? groups.set(t.cardId, []).get(t.cardId)!).push(t)
    // Done ones without a card show for today; a done one of an archived card went with it.
    else if (t.state !== 'done' || (!t.cardId && doneAt(t) >= today)) loose.push(t)
  }
  const docsOn = (cardId: string | undefined, list: Task[]): CardDoc[] => {
    const ids = new Set(list.map((t) => t.id))
    return cards.docs.filter((d) => ('cardId' in d ? d.cardId === cardId : 'taskId' in d && ids.has(d.taskId)))
  }
  const views: CardView[] = []
  for (const card of listed.values()) {
    const list = (groups.get(card.id) ?? []).sort(inCard)
    // With no task read, an old card is one whose work was done long ago, not one still to start.
    if (!list.length && now - card.createdAt > 30 * 86_400_000) continue
    views.push({ key: card.id, card, title: card.title, ...(card.epicId ? { epicId: card.epicId } : {}), priority: cardPriority(card, list), position: card.position, tasks: list, column: column(list), docs: docsOn(card.id, list), notes: cards.notes.filter((n) => n.cardId === card.id) })
  }
  for (const t of [...loose, ...foreign.filter((t) => t.state !== 'done' || doneAt(t) >= today)]) {
    const other = isForeign(t, you)
    views.push({ key: `t:${t.id}`, title: t.title, ...(t.epicId && !other ? { epicId: t.epicId } : {}), priority: taskPriority(t), position: t.createdAt, tasks: [t], column: column([t]), docs: docsOn(undefined, [t]), notes: [], ...(other ? { foreign: true as const } : {}) })
  }
  views.sort(byRank)
  return { views, all, you, now, asked, queued }
}

// A done task the board no longer lists (finished before today, with no card), as a card of one: for a link to it.
export function cardOfOne(t: Task, you: string): CardView {
  const other = isForeign(t, you)
  return { key: `t:${t.id}`, title: t.title, ...(t.epicId && !other ? { epicId: t.epicId } : {}), priority: taskPriority(t), position: t.createdAt, tasks: [t], column: 'done', docs: [], notes: [], ...(other ? { foreign: true as const } : {}) }
}

// ---------- one task ----------

export function standing(b: Board, t: Task): Standing {
  if (t.state === 'done') return 'done'
  if (b.you && t.personId === b.you) return blockerIn(b, t) ? 'later' : 'you'
  if (b.queued.has(t.id)) return 'check'
  return standingOf(t, b.all, b.now, b.asked.has(t.id))
}
// A delivery the person has to decide. One still on its way to the reviewing agent (queued) is not theirs yet.
export const reviewWithPerson = (b: Board, t: Task): boolean => t.state === 'review' && !b.queued.has(t.id) && t.reviewStage !== 'agent'
export const free = (b: Board, t: Task): boolean => !isForeign(t, b.you) && isFree(t, b.all, b.now)
export function blockerIn(b: Board, t: Task): Task | undefined {
  if (!t.blockedBy) return undefined
  const here = b.all.find((x) => x.id === t.blockedBy)
  if (here) return here.state === 'done' ? undefined : here
  // A pause on another person's board isn't listed here: the card's own wait carries its title (core/board-work.ts).
  return t.state === 'doing' && t.progress?.kind === 'task' && t.progress.about ? { ...t, id: t.blockedBy, title: t.progress.about, blockedBy: undefined } : undefined
}
// Who holds it: an agent's or a person's id. Something I do myself with no one named is mine.
export const holderOf = (b: Board, t: Task): string | undefined => t.personId ?? t.suggestedBy ?? t.agentId ?? (t.state === 'doing' || t.state === 'done' ? b.you : undefined)

export function waitText(b: Board, t: Task): string {
  const blocker = blockerIn(b, t)
  if (blocker) return L('ui.cards.waitingForTitle', { title: blocker.title })
  if (onTrain(t)) return L('ui.cards.readyForNextVersion')
  if (onClock(t, b.now)) return clockLabel(t, b.now)
  return waitWords(t.progress)?.text ?? L('ui.cards.waiting')
}

// The one line under a task's title that says why it is not moving.
export function whyText(b: Board, t: Task, name: (id: string) => string): { text: string; warn?: boolean } | undefined {
  const s = standing(b, t)
  if (s === 'done') return undefined
  if (t.reviewNote && (t.reviewRound ?? 0) > 0 && s !== 'you') return { text: L('ui.cards.cameBackWithChange'), warn: true }
  if (b.asked.get(t.id)?.stuck) return { text: L('ui.cards.stoppedWithError'), warn: true }
  if (s === 'wait' || s === 'later') return { text: waitText(b, t) }
  if (s === 'check') return { text: L('ui.cards.beingChecked') }
  if (returnedWork(t)) return { text: L('ui.cards.stoppedHere') }
  if (t.personId && t.personId !== b.you && t.state !== 'doing') return { text: L('ui.cards.isWithName', { name: name(t.personId) }) }
  return undefined
}

// ---------- one card ----------

export const openTasks = (v: CardView): Task[] => v.tasks.filter((t) => t.state !== 'done')
export const doneCount = (v: CardView): number => v.tasks.length - openTasks(v).length

export function crewOf(b: Board, v: CardView): { id: string; busy: boolean }[] {
  const rank: Record<Standing, number> = { doing: 0, you: 1, check: 2, wait: 3, todo: 4, later: 4, done: 5 }
  const best = new Map<string, number>()
  for (const t of v.tasks) {
    const who = holderOf(b, t)
    const r = rank[standing(b, t)]
    if (who && (best.get(who) ?? 9) > r) best.set(who, r)
  }
  return [...best].sort((a, z) => a[1] - z[1]).map(([id, r]) => ({ id, busy: r === 0 }))
}

export function lineOf(b: Board, v: CardView, name: (id: string) => string): { kind: 'you' | 'live' | 'ok' | 'free' | 'wait'; text: string } {
  const at = v.tasks.map((t) => ({ t, s: standing(b, t) }))
  const you = at.filter((x) => x.s === 'you')
  if (you.length) return { kind: 'you', text: you.length === 1 ? you[0]!.t.title : L('ui.cards.thingsWithYou', { n: you.length }) }
  const doing = [...new Set(at.filter((x) => x.s === 'doing').map((x) => holderOf(b, x.t) ?? ''))]
  if (doing.length) {
    if (doing[0] === b.you && doing.length === 1) return { kind: 'live', text: L('ui.cards.youAreOnIt') }
    return { kind: 'live', text: doing.length === 1 ? L('ui.cards.nameIsWorking', { name: name(doing[0]!) }) : L('ui.cards.nameAndMoreWorking', { name: name(doing[0]!), n: doing.length - 1 }) }
  }
  if (v.tasks.length && at.every((x) => x.s === 'done')) return { kind: 'ok', text: L('ui.cards.allDone') }
  const open = v.tasks.filter((t) => free(b, t)).length
  if (open) return { kind: 'free', text: L('ui.cards.freeToTake', { n: open }) }
  const waits = at.find((x) => x.s === 'wait' || x.s === 'later')
  if (waits) return { kind: 'wait', text: waitText(b, waits.t) }
  if (at.some((x) => x.s === 'check')) return { kind: 'wait', text: L('ui.cards.beingChecked') }
  return { kind: 'free', text: v.tasks.length ? L('ui.cards.notStarted') : L('ui.cards.noSubtasksYet') }
}

// ---------- due dates ----------

export const dueOf = (v: CardView): number | undefined => openTasks(v).flatMap((t) => (t.dueAt ? [t.dueAt] : [])).sort((a, b) => a - b)[0]
const daysTo = (at: number, now: number): number => Math.round((dayStart(at) - dayStart(now)) / 86_400_000)
export const dueSoon = (at: number, now: number): boolean => daysTo(at, now) <= 1
export function dueWords(at: number, now: number): string {
  const days = daysTo(at, now)
  if (days === 0) return L('ui.cards.today')
  if (days === 1) return L('ui.cards.tomorrow')
  if (days < 0) return L('ui.cards.late')
  return new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })
}

export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function matches(b: Board, v: CardView, q: string, project: string, who: string, name: (id: string) => string): boolean {
  if (project && v.epicId !== project) return false
  if (who && !v.tasks.some((t) => t.state !== 'done' && holderOf(b, t) === who)) return false
  if (!q) return true
  const words = [v.title, v.card?.description ?? '', ...v.docs.map((d) => (d.kind === 'restricted' ? '' : d.name)), ...v.tasks.map((t) => `${t.title} ${t.notes ?? ''} ${holderOf(b, t) ? name(holderOf(b, t)!) : ''}`)]
  return fold(words.join(' ')).includes(fold(q))
}

export const COLUMNS: { id: CardColumn; name: () => string; empty: () => string }[] = [
  { id: 'you', name: () => L('ui.cards.needsYou'), empty: () => L('ui.cards.emptyNeedsYou') },
  { id: 'todo', name: () => L('ui.cards.toDo'), empty: () => L('ui.cards.emptyToDo') },
  { id: 'doing', name: () => L('ui.cards.doing'), empty: () => L('ui.cards.emptyDoing') },
  { id: 'wait', name: () => L('ui.cards.waitingColumn'), empty: () => L('ui.cards.emptyWaiting') },
  { id: 'done', name: () => L('ui.cards.done'), empty: () => L('ui.cards.emptyDone') }
]
