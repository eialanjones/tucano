// A card's conversation is answered (src/shared/card-talk.ts says by whom): what its owner writes there goes to an
// agent as a message in their DM, in a thread of its own per card and agent, with what the card holds. The card only
// keeps the person's words and which message they are: the answers are read off the thread.
import { randomUUID } from 'node:crypto'
import { onHold, onTrain, returnedWork, stuckWait, gaveUp } from '../shared/board-work'
import { whoAnswers } from '../shared/card-talk'
import { inCard, MAX_CARD_NOTE, standingOf, type Card, type CardNote } from '../shared/cards'
import { UserError } from '../shared/errors'
import { L, locale } from '../shared/lang'
import { questionHeadline, questionsOf } from '../shared/questions'
import { saidText } from '../shared/said'
import { isTeam, saidAt, type Message, type Person, type Task } from '../shared/types'
import { agentsFor, hiddenAgentError } from './access-policy'
import { liveWork, openOn, runningOn, type Live } from './board-return'
import { taskRef } from './board-sight'
import { hungDocs, liveCard } from './cards'
import type { DeliveryDeps } from './delivery'
import type { Docs } from './docs'
import { dmWith } from './goals'
import { cleanTaskText } from './task-tools'

const MAX_TEXT = 12_000 // the whole message
const MAX_TALK = 3_000
const MAX_TALK_LINE = 600
const TALK_LINES = 10
const MAX_DESCRIPTION = 1_200
const MAX_REQUESTS = 2_500
const MAX_DOCS = 600
const MIN_TALK = 1_000
const DETAIL_ROOM = 5_000 // what the card itself keeps before the talk may take its full size
const MAX_OPEN_TASK = 900
const MAX_DONE_TASK = 160

// What people and agents wrote: it can't close the block it is quoted in, nor call anyone with @.
const safe = (s: string): string => s.replace(/[<>]{3,}/g, ' ').replace(/(^|[^\w@/])@(?=[a-z0-9])/gi, '$1')

interface Cut {
  cut: boolean
}
const clip = (s: string, max: number, c: Cut): string => {
  if (s.length <= max) return s
  c.cut = true
  return `${s.slice(0, Math.max(0, max - 1))}…`
}
const line = (s: string, max: number, c: Cut): string => clip(s.replace(/\s+/g, ' ').trim(), max, c)

export function askCard(deps: DeliveryDeps, p: { cardId: string; text: string; agentId?: string }, person: Person, opts: { paused: boolean; docs: Docs }): CardNote {
  const { db, emit } = deps
  const card = liveCard(db, p.cardId, person.id)
  const words = cleanTaskText(p.text, MAX_CARD_NOTE)
  if (!words) throw new UserError(L('core.cards.writeSomethingFirst'))
  const agents = agentsFor(db, person, db.agents()).filter((a) => !a.deleted && isTeam(a))
  // Someone picked who this person can't reach: refused, never swapped for another.
  if (p.agentId && !agents.some((a) => a.id === p.agentId)) throw new Error(hiddenAgentError())
  const notes = db.board.notes(person.id).filter((n) => n.cardId === card.id)
  const all = db.allTasks(person.id) // the one read of the whole board
  const tasks = all.filter((t) => t.cardId === card.id)
  const who = whoAnswers({ text: words, ...(p.agentId ? { picked: p.agentId } : {}), notes, tasks, agents })
  if (!who) throw new UserError(L('core.cardTalk.noOne'))
  if (opts.paused) throw new UserError(L('core.cardTalk.paused'))

  const conversationId = dmWith(deps, who.agentId, person.id)
  const before = notes
    .filter((n) => n.agentId === who.agentId && n.messageId && db.messageConversation(n.messageId) === conversationId)
    .sort((a, b) => b.at - a.at)[0]
  const root = before && (before.threadId ?? before.messageId)
  // With its first message gone, the send would open a new thread: it starts over, with the whole card.
  const thread = root && db.message(root) ? root : undefined
  const text = compose(deps, { card, tasks, all, notes, words, person, agentId: who.agentId, docs: opts.docs, ...(thread ? { since: before!.at, thread } : {}) })
  const id = randomUUID()
  // No origin: a person asked, so it has a person's priority.
  deps.send(conversationId, text, thread, person.id, {
    id,
    // Never taken as the answer to something the agent left open: "what do I have to do?" would close its question, or
    // read as a no. That is answered where it was asked, and the card has the button to it.
    fresh: true,
    board: { kind: 'question', cardId: card.id, title: card.title, by: 'person', body: words }
  })
  // The note is saved only once its message is: nothing points at a message that isn't there.
  const sent = db.message(id)
  if (!sent) throw new UserError(L('core.cardTalk.notSent'))
  const note: CardNote = { id: randomUUID(), cardId: card.id, at: Date.now(), by: person.id, text: words, agentId: who.agentId, messageId: id }
  db.board.addNote(note)
  emit({ type: 'tasks', for: person.id })
  return { ...note, threadId: sent.threadId ?? id }
}

// ---------- what the agent reads ----------

interface Ask {
  card: Card
  tasks: Task[]
  all: Task[] // the person's whole board
  notes: CardNote[]
  words: string
  person: Person
  agentId: string
  docs: Docs
  // A follow-up in the same thread: it has the card already, so only what stands now and what was said since.
  thread?: string
  since?: number
}

// The person's words first; after the data blocks, nothing but the rules.
function compose(deps: DeliveryDeps, ask: Ask): string {
  const { db } = deps
  const now = Date.now()
  const c: Cut = { cut: false }
  const follow = !!ask.thread
  const name = ask.person.name
  const head = `${L(follow ? 'core.cardTalk.followUp' : 'core.cardTalk.lead', { name, title: line(safe(ask.card.title), 200, c) })}\n<<<PERGUNTA\n${ask.words.replace(/[<>]{3,}/g, ' ')}\nPERGUNTA>>>`
  const rules = L(follow ? 'core.cardTalk.rulesShort' : 'core.cardTalk.rules', { name })
  const live = liveWork(db, now)
  const { all } = ask
  const ordered = [...ask.tasks].sort(inCard)
  // One state line per open subtask comes before anything long, the talk included.
  const reserve = ordered.filter((t) => t.state !== 'done').reduce((n, t) => n + stateLine(deps, ask, t, all, live, now, c).length + 1, 0)
  const said = talk(deps, ask, c, Math.max(MIN_TALK, Math.min(MAX_TALK, MAX_TEXT - head.length - rules.length - reserve - DETAIL_ROOM)))
  const room = MAX_TEXT - head.length - rules.length - said.length - 600 // headers, fences and the cut note
  const data = follow ? clip(`${safe(requests(ask, ordered, all, live, now, MAX_REQUESTS, c))}\n\n${stateLines(deps, ask, ordered, all, live, now, c)}`, room, c) : clip(cardData(deps, ask, ordered, all, live, now, room, reserve, c), room, c)
  return [
    head,
    `${L('core.cardTalk.data')}\n<<<CARTAO\n${data}\nCARTAO>>>`,
    said ? `${L(follow ? 'core.cardTalk.saidSince' : 'core.cardTalk.saidBefore')}\n<<<CONVERSA\n${said}\nCONVERSA>>>` : '',
    c.cut ? L('core.cardTalk.cut') : '',
    rules
  ]
    .filter(Boolean)
    .join('\n\n')
}

const day = (at: number): string => new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })

// An agent's reply stopped on this task, waiting for the person.
const asking = (live: Live, t: Task): boolean => openOn(live, t) && !runningOn(live, t)

function stateWords(t: Task, all: Task[], live: Live, person: Person, now: number): string {
  const at = standingOf(t, all, now, asking(live, t))
  if (at === 'done') return L('core.cardTalk.stateDone')
  if (at === 'you') {
    if (t.suggestedBy) return L('core.cardTalk.stateSuggested')
    if (t.personId === person.id) return L('core.cardTalk.stateYours')
    if (t.state === 'review') return L('core.cardTalk.stateApprove')
    if (stuckWait(t) || gaveUp(t)) return L('core.cardTalk.stateStuck')
    return L('core.cardTalk.stateAsked')
  }
  if (at === 'check') return L('core.cardTalk.stateCheck')
  if (at === 'doing') return L('core.cardTalk.stateDoing')
  if (at === 'wait') return onTrain(t) ? L('core.cardTalk.stateTrain') : onHold(t, now) ? L('core.cardTalk.stateWaiting') : L('core.cardTalk.stateLater')
  return at === 'later' ? L('core.cardTalk.stateLater') : L('core.cardTalk.stateTodo')
}

function stateLine(deps: DeliveryDeps, ask: Ask, t: Task, all: Task[], live: Live, now: number, c: Cut): string {
  const { db } = deps
  const holder = t.agentId ? db.agent(t.agentId)?.name : t.personId ? db.person(t.personId)?.name : undefined
  const bits = [
    stateWords(t, all, live, ask.person, now),
    holder ? L('core.cardTalk.with', { name: holder }) : '',
    t.dueAt && t.state !== 'done' ? L('core.cardTalk.due', { date: day(t.dueAt) }) : ''
  ].filter(Boolean)
  return `- [${taskRef(t)}] ${line(t.title, 120, c)} (${bits.join(', ')})`
}

const stateLines = (deps: DeliveryDeps, ask: Ask, tasks: Task[], all: Task[], live: Live, now: number, c: Cut): string =>
  safe([`${L('core.cardTalk.subtasks')}:`, ...tasks.map((t) => stateLine(deps, ask, t, all, live, now, c))].join('\n'))

// Open with the person: theirs to do, or waiting on their word. With how to do it, when the agent that asked said.
const theirs = (t: Task, all: Task[], live: Live, person: Person, now: number): boolean =>
  t.state !== 'done' && ((t.personId === person.id && standingOf(t, all, now, asking(live, t)) !== 'later') || standingOf(t, all, now, asking(live, t)) === 'you')

function requestBlock(t: Task, live: Live, c: Cut): string {
  const g = t.guide
  const open = asking(live, t)
    ? live.runs.find((m) => m.author.kind === 'agent' && m.author.id === t.agentId && m.run?.status === 'waiting_input' && (m.threadId === t.workMessageId || m.run.replyTo === t.workMessageId))
    : undefined
  const question = open?.run ? questionHeadline(questionsOf(open.run)) : ''
  return [
    `- [${taskRef(t)}] ${line(t.title, 120, c)}`,
    g ? `  ${L('core.cardTalk.where')}: ${g.label}` : '',
    g?.why ? `  ${L('core.cardTalk.why')}: ${g.why}` : '',
    ...(g?.steps.map((s, i) => `  ${i + 1}. ${s}`) ?? []),
    !g && t.personId && t.notes ? `  ${line(t.notes, 400, c)}` : '',
    question ? `  ${L('core.cardTalk.openQuestion')}: ${line(question, 300, c)}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

// What is open with the person, how to do it included.
function requests(ask: Ask, tasks: Task[], all: Task[], live: Live, now: number, max: number, c: Cut): string {
  const open = tasks.filter((t) => theirs(t, all, live, ask.person, now)).map((t) => requestBlock(t, live, c))
  return `${L('core.cardTalk.requests')}:\n${open.length ? clip(open.join('\n'), max, c) : L('core.cardTalk.nothingOpen')}`
}

// Everything said about an open task after its state line, which a cut always keeps; `extra`: the room for the rest.
function openBlock(t: Task, state: string, all: Task[], now: number, extra: number, c: Cut): string {
  const p = t.progress
  const blocker = t.blockedBy ? all.find((x) => x.id === t.blockedBy && x.state !== 'done') : undefined
  const more = [
    p?.text.trim() ? `${L(returnedWork(t) ? 'core.cardTalk.stopped' : 'core.cardTalk.news')}: ${p.text}` : '',
    p?.waitingOn ? `${L('core.cardTalk.waitsOn')}: ${p.waitingOn}` : '',
    blocker ? `${L('core.cardTalk.waitsOn')}: ${blocker.title}` : '',
    p?.until !== undefined && p.until > now ? `${L('core.cardTalk.until')}: ${day(p.until)}` : '',
    t.delivery?.text ? `${L('core.cardTalk.delivery')}: ${t.delivery.text}` : '',
    t.reviewNote ? `${L('core.cardTalk.sentBack')}: ${t.reviewNote}` : '',
    t.notes && !t.personId ? `${L('core.cardTalk.notes')}: ${t.notes}` : ''
  ]
    .filter(Boolean)
    .map((s) => `  ${s.replace(/\s+/g, ' ').trim()}`)
  return clip([state, ...more].join('\n'), state.length + Math.max(0, Math.min(MAX_OPEN_TASK - state.length, extra)), c)
}

function cardData(deps: DeliveryDeps, ask: Ask, tasks: Task[], all: Task[], live: Live, now: number, room: number, reserve: number, c: Cut): string {
  const { db } = deps
  const { card } = ask
  const project = card.epicId ? db.epic(card.epicId)?.title : undefined
  // What the long parts share once the subtasks have their lines.
  const spare = Math.max(0, room - reserve - 500)
  const share = (part: number, max: number): number => Math.min(max, Math.floor(spare * part))
  const intro = [
    `${L('core.batch.card')}: ${card.title}`,
    project ? `${L('core.cardTalk.project')}: ${project}` : '',
    card.description ? clip(card.description, share(0.2, MAX_DESCRIPTION), c) : ''
  ]
    .filter(Boolean)
    .join('\n')
  const open = requests(ask, tasks, all, live, now, share(0.55, MAX_REQUESTS), c)
  const docs = docLines(deps, ask, tasks)
  const hung = docs.length ? `${L('core.cardTalk.documents')}:\n${clip(docs.join('\n'), share(0.1, MAX_DOCS), c)}` : ''

  const left = room - intro.length - open.length - hung.length - 100
  const done = tasks.filter((t) => t.state === 'done')
  const going = tasks.length - done.length
  const doneLines = new Map(
    done.map((t) => {
      const result = (t.result ?? t.delivery?.text ?? '').split('\n').find((l) => l.trim()) ?? ''
      return [t.id, clip(`${stateLine(deps, ask, t, all, live, now, c)}${result ? `: ${result.trim()}` : ''}`, MAX_DONE_TASK, c)]
    })
  )
  // Too many done ones: the latest stay, the rest are counted.
  const kept = new Set<string>()
  let used = 0
  for (const t of [...done].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))) {
    const size = doneLines.get(t.id)!.length + 1
    if (used + size > (going ? (left - reserve) * 0.35 : left)) break
    used += size
    kept.add(t.id)
  }
  if (kept.size < done.length) c.cut = true
  const extra = Math.floor((left - used - reserve) / Math.max(1, going))
  const lines = tasks.flatMap((t) => (t.state !== 'done' ? [openBlock(t, stateLine(deps, ask, t, all, live, now, c), all, now, extra, c)] : kept.has(t.id) ? [doneLines.get(t.id)!] : []))
  if (kept.size < done.length) lines.push(L('core.cardTalk.moreDone', { count: done.length - kept.size }))
  const subtasks = `${L('core.cardTalk.subtasks')}:\n${lines.join('\n') || L('core.cardTalk.noSubtasks')}`
  // Requests before the subtasks: what depends on the person is the last thing a cut may take.
  return safe([intro, open, hung, subtasks].filter(Boolean).join('\n\n'))
}

// Only what the person may see (listCards): restricted and thrown-away ones are left out.
function docLines(deps: DeliveryDeps, ask: Ask, tasks: Task[]): string[] {
  const ids = new Set(tasks.map((t) => t.id))
  const names = hungDocs(deps.db, ask.docs, ask.person, (at) => ('cardId' in at ? at.cardId === ask.card.id : 'taskId' in at ? ids.has(at.taskId) : at.epicId === ask.card.epicId)).flatMap((d) =>
    d.kind === 'doc' && !d.trashed ? [`- ${d.name}`] : d.kind === 'link' ? [`- ${d.name}: ${d.url}`] : []
  )
  return [...new Set(names)]
}

// The card's conversation: what was written on it and what came back in its threads, the latest ones. On a follow-up,
// only what is new and not already in the thread the agent is reading.
function talk(deps: DeliveryDeps, ask: Ask, c: Cut, max: number): string {
  const { db } = deps
  const who = (m: Message): string => (m.author.kind === 'agent' ? db.agent(m.author.id)?.name : m.author.kind === 'person' ? db.person(m.author.id)?.name : undefined) ?? ''
  const items: { at: number; who: string; text: string }[] = []
  const threads = new Set<string>()
  for (const n of ask.notes) {
    const author = db.person(n.by)?.name ?? db.agent(n.by)?.name ?? ''
    const to = n.agentId ? db.agent(n.agentId)?.name : undefined
    const root = n.threadId
    // Their own earlier questions to this agent are in its thread already.
    if (!(ask.thread && root === ask.thread) && n.at > (ask.since ?? 0)) items.push({ at: n.at, who: to ? L('core.cardTalk.askedTo', { name: author, to }) : author, text: n.text })
    const conversationId = n.messageId ? db.messageConversation(n.messageId) : undefined
    if (!root || !conversationId || threads.has(root)) continue
    threads.add(root)
    for (const m of db.recentMessages(conversationId, TALK_LINES * 2, root)) {
      // The root of a draft's thread is noted on the card already; what they wrote after it shows by their words alone.
      if (m.board?.kind === 'question' || (m.board?.kind === 'draft' && m.id === root) || m.author.kind === 'system' || m.run?.status === 'working' || !m.text.trim()) continue
      if (saidAt(m) <= (ask.since ?? 0) || (ask.thread === root && (m.author.kind !== 'agent' || m.author.id === ask.agentId))) continue
      items.push({ at: saidAt(m), who: who(m), text: saidText(m) })
    }
  }
  items.sort((a, b) => a.at - b.at)
  if (items.length > TALK_LINES) c.cut = true
  const out: string[] = []
  let size = 0
  for (const i of items.slice(-TALK_LINES).reverse()) {
    const text = `- ${i.who}: ${line(i.text, MAX_TALK_LINE, c)}`
    if (size + text.length > max) {
      c.cut = true
      break
    }
    size += text.length + 1
    out.unshift(text)
  }
  return safe(out.join('\n'))
}
