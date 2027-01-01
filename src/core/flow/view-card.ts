// What a screen reads of one card and of one project, for one person. A document, a file or a conversation they may not
// open says only that it is there, or nothing.
import { UserError } from '../../shared/errors'
import { canEdit, doerOf, isSettled, openHere, stepsOf, stepWaits, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowDocRow, FlowEvent, FlowNote, FlowStep, FlowWait, FlowWork } from '../../shared/flow/types'
import type { FlowCardRef, FlowCardView, FlowDocView, FlowProjectView, FlowStepView, FlowTalkRow, FlowWorkView } from '../../shared/flow/view'
import { L } from '../../shared/lang'
import type { Person } from '../../shared/types'
import { handBlock, starterOf, stoppable } from './ops-start'
import { boardSeen, readBoard, sumsOf, tileOf, type FlowApp, type Seen } from './view-board'

const EVENTS = 60
const WORKS = 10
const OVER = 100 // of a project's finished or archived cards

// ---------- what hangs on both ----------

export function docView({ docs }: FlowApp, person: Person, r: FlowDocRow): FlowDocView {
  const at = { id: r.id, at: r.at, ...(r.stepId ? { stepId: r.stepId } : {}) }
  if (r.url) return { ...at, kind: 'link', by: r.by, url: r.url, name: r.name ?? r.url }
  try {
    if (!docs.ready || !r.docId) return { ...at, kind: 'hidden' }
    const d = docs.docFor(person, r.docId)
    return { ...at, kind: 'doc', by: r.by, docId: d.id, name: d.name, summary: docs.unapproved(d) ? '' : d.summary, folderId: d.folderId, updatedAt: d.updatedAt, ...(d.trashedAt ? { trashed: true as const } : {}) }
  } catch {
    return { ...at, kind: 'hidden' }
  }
}

function docsOf(s: Seen, rows: FlowDocRow[]): FlowDocView[] {
  const all = rows.map((r) => docView(s.app, s.person, r))
  for (const d of all) if (d.kind !== 'hidden') s.names.add(d.by)
  return all
}

const talkOf = (s: Seen, notes: FlowNote[]): FlowTalkRow[] =>
  notes.map((n) => (s.names.add(n.by), { id: n.id, at: n.at, by: n.by, text: n.text, ...(n.stepId ? { stepId: n.stepId } : {}), ...(n.by === s.person.id ? { own: true as const } : {}) }))

// Newest first. `was` is the core's own, to undo a move, and `prs` is for agents.
function eventsOf(s: Seen, all: FlowEvent[]): FlowEvent[] {
  return all.slice(-EVENTS).reverse().map(({ data, ...e }) => {
    const { was: _w, prs: _p, ...rest } = data ?? {}
    s.names.add(e.by)
    for (const v of Object.values(rest)) s.names.maybe(...(Array.isArray(v) ? v : [v]))
    return { ...e, ...(Object.keys(rest).length ? { data: rest } : {}) }
  })
}

// ---------- a card ----------

function stepView(s: Seen, w: FlowWorld, c: FlowCard, x: FlowStep): FlowStepView {
  const { app, person, names } = s
  const { db } = app.deps
  names.add(x.who, x.doneBy)
  names.maybe(x.wait?.about)
  const open = !x.doneAt && !isSettled(w.board, c) && !c.suggestedBy
  const waiting = stepWaits(w, x)
  const { prs: _p, news: _n, unread: _u, held: _h, ...wait } = x.wait ?? ({} as Partial<FlowWait>) // which changes: for agents
  const named = x.wait?.kind === 'task' && x.wait.about ? (db.flow.card(x.wait.about) ?? db.flow.step(x.wait.about)) : undefined
  // Only one of this board: the reader may not see the others.
  const about = named && ('cardId' in named ? db.flow.card(named.cardId)?.boardId : named.boardId) === c.boardId ? named : undefined
  const files = (x.artifactIds ?? []).flatMap((id) => {
    const a = db.artifact(id)
    return a && app.people.artifactVisible(person, a) && app.people.canSeeConversation(person, db.conversationOwner(a.conversationId)) ? [{ id: a.id, name: a.title || a.name }] : []
  })
  const mine = !open ? undefined : x.wait?.kind === 'person' && x.wait.about === person.id ? 'answer' : !waiting && doerOf(w, c, x) === person.id && openHere(w, c).some((o) => o.id === x.id) ? 'do' : undefined
  return {
    id: x.id, title: x.title,
    ...(x.notes ? { notes: x.notes } : {}),
    ...(x.who ? { who: x.who } : {}),
    ...(x.stageId ? { stageId: x.stageId } : {}),
    ...(x.dueAt ? { dueAt: x.dueAt } : {}),
    ...(x.ok ? { ok: true as const } : {}),
    ...(x.wait && !x.doneAt ? { wait: { ...(wait as FlowWait), ...(waiting ? {} : { over: true as const }), ...(about ? { label: about.title } : {}) } } : {}),
    ...(mine ? { mine } : {}),
    ...(x.doneAt ? { doneAt: x.doneAt } : {}),
    ...(x.doneBy ? { doneBy: x.doneBy } : {}),
    ...(x.result ? { result: x.result } : {}),
    ...(files.length ? { files } : {}),
    ...(x.guide ? { guide: x.guide } : {}) // guideFrom stays here: it names a conversation
  }
}

function workView(s: Seen, x: FlowWork): FlowWorkView {
  const { db } = s.app.deps
  const conversationId = db.messageConversation(x.messageId)
  const moment = conversationId ? db.messageMoment(x.messageId) : undefined
  const opens = !!moment && s.app.people.canSeeConversation(s.person, db.conversationOwner(conversationId!)) && s.app.people.visibleAt(s.person, moment)
  s.names.add(x.agentId)
  return {
    agentId: x.agentId, state: x.state, startedAt: x.startedAt,
    ...(x.endedAt ? { endedAt: x.endedAt } : {}),
    ...(x.said ? { said: { text: x.said.text, at: x.said.at } } : {}),
    ...(x.stuck && x.state !== 'ended' ? { stuck: x.stuck.why } : {}),
    ...(opens ? { open: { conversationId: conversationId!, messageId: x.messageId } } : {})
  }
}

export function cardView(app: FlowApp, person: Person, cardId: string, now = Date.now()): FlowCardView {
  const { db } = app.deps
  const gone = L('core.flow.ops.cardGone')
  const c = db.flow.card(cardId)
  const at = boardSeen(app, person, c?.boardId, gone)
  if (!c) throw new UserError(gone)
  const s = readBoard(app, person, at, now)
  const live = s.live.has(c.id)
  // The board's own rules, on a card it no longer shows too.
  const w: FlowWorld = live ? s.w : { ...s.w, cards: [...s.w.cards, c], steps: [...s.w.steps, ...db.flow.steps(c.id)] }
  const { names, role } = s
  const works = db.flow.works(c.id)
  const asks = live ? (s.asks.get(c.id) ?? []) : []
  for (const a of asks) names.add(a.agentId, a.to)
  const ref = (x: FlowCard): FlowCardRef => ({ id: x.id, title: x.title, stageId: x.stageId, ...(isSettled(s.board, x) ? { settled: true as const } : {}), ...(x.archivedAt ? { archived: true as const } : {}) })
  const project = c.projectId ? db.flow.project(c.projectId) : undefined
  names.add(c.createdBy)
  const edits = canEdit(role) && live
  const asker = c.askedBy === person.id
  const admin = role === 'admin'
  const starter = edits && !isSettled(s.board, c) && !c.suggestedBy ? starterOf(w, c) : undefined
  return {
    at: now, boardId: s.board.id, role,
    ...(live ? {} : { away: true as const }),
    tile: tileOf(s, c),
    ...(c.description ? { description: c.description } : {}),
    ...(c.createdBy ? { createdBy: c.createdBy } : {}),
    ...(c.shared && asker ? { shared: true as const } : {}),
    steps: stepsOf(w, c.id).map((x) => stepView(s, w, c, x)),
    talk: talkOf(s, db.flow.notes({ cardId: c.id })),
    docs: docsOf(s, db.flow.docs({ cardId: c.id })),
    events: eventsOf(s, db.flow.events({ cardId: c.id })),
    works: works.slice(-WORKS).reverse().map((x) => workView(s, x)),
    asks,
    before: c.after.flatMap((id) => db.flow.card(id) ?? []).filter((x) => x.boardId === c.boardId).map(ref),
    next: s.w.cards.filter((x) => x.after.includes(c.id)).map(ref),
    ...(project ? { project: { id: project.id, name: project.name } } : {}),
    can: {
      answer: live && c.you?.for === 'ok' && (asker || admin),
      askedBy: edits && (asker || admin),
      delete: admin,
      stop: edits && stoppable(works).some((x) => !x.stuck),
      start: !!starter && !handBlock(w, c, starter, works)
    },
    names: names.all()
  }
}

// ---------- a project ----------

export function projectView(app: FlowApp, person: Person, projectId: string, now = Date.now()): FlowProjectView {
  const { db } = app.deps
  const gone = L('core.flow.project.gone')
  const project = db.flow.project(projectId)
  const at = boardSeen(app, person, project?.boardId, gone)
  if (!project) throw new UserError(gone)
  const s = readBoard(app, person, at, now)
  s.names.add(project.lead)
  const cards = db.flow.cardsOfProject(project.id)
  const left = (c: FlowCard): number => c.archivedAt ?? c.doneAt ?? 0
  const over = cards.filter((c) => isSettled(s.board, c)).sort((a, b) => left(b) - left(a)).slice(OVER)
  const out = new Set(over.map((c) => c.id))
  return {
    at: now, boardId: s.board.id, role: s.role, project,
    sum: sumsOf(s)(project.id),
    tiles: cards.filter((c) => !out.has(c.id)).map((c) => tileOf(s, c)),
    ...(over.length ? { more: over.length } : {}),
    talk: talkOf(s, db.flow.notes({ projectId: project.id })),
    docs: docsOf(s, db.flow.docs({ projectId: project.id })),
    events: eventsOf(s, db.flow.events({ projectId: project.id })),
    names: s.names.all()
  }
}
