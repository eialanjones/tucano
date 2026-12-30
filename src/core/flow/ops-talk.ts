// What is said on a card and what hangs on it: comments, documents and links.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_NOTE } from '../../shared/cards'
import { UserError } from '../../shared/errors'
import type { FlowCard, FlowDocRow, FlowPlace } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Docs } from '../docs'
import { trashedError } from '../docs-core'
import { assertNotAsked, fits, gone, markShared, need, oneLine, runOp, text, type Op, type OpResult } from './ops-base'
import { readersOf, type Actor, type FlowDeps } from './world'

export const MAX_LINK = 2_000
const MAX_LINK_NAME = 200

// `stepId` must be a step of that card.
export function placeOn(op: Op, cardId: string, stepId?: string): { cardId: string; stepId?: string } {
  if (stepId && op.deps.db.flow.step(stepId)?.cardId !== cardId) throw new UserError(L('core.flow.ops.stepGone'))
  return { cardId, ...(stepId ? { stepId } : {}) }
}

export function writeNote(op: Op, place: FlowPlace, said: unknown): string {
  const note = need(text(said, MAX_CARD_NOTE), L('core.flow.ops.writeSomething'))
  const id = randomUUID()
  op.deps.db.flow.saveNote({ ...place, id, at: op.now, by: op.actor.id, text: note })
  return id
}

export function addComment(deps: FlowDeps, actor: Actor, input: { cardId: string; stepId?: string; text: string }, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    const noteId = writeNote(op, placeOn(op, input.cardId, input.stepId), input.text)
    op.out.card = op.card(input.cardId)
    op.event = { what: 'comment', cardId: input.cardId, data: { noteId } }
  }, { outside: true })
}

// Only one's own.
const ownNote = (deps: FlowDeps, actor: Actor, id: string) => {
  const note = deps.db.flow.note(id)
  if (!note || !('cardId' in note)) throw new UserError(L('core.flow.ops.commentGone'))
  if (note.by !== actor.id) throw new UserError(L('core.flow.ops.commentNotYours'))
  return note
}
export function editComment(deps: FlowDeps, actor: Actor, input: { noteId: string; text: string }, now = Date.now()): OpResult {
  const note = ownNote(deps, actor, input.noteId)
  return runOp(deps, actor, { cardId: note.cardId }, now, (op) => {
    deps.db.flow.saveNote({ ...note, text: need(text(input.text, MAX_CARD_NOTE), L('core.flow.ops.writeSomething')) })
    op.out.card = op.card(note.cardId)
    op.event = { what: 'comment_edited', cardId: note.cardId }
  })
}
export function removeComment(deps: FlowDeps, actor: Actor, input: { noteId: string }, now = Date.now()): OpResult {
  const note = ownNote(deps, actor, input.noteId)
  return runOp(deps, actor, { cardId: note.cardId }, now, (op) => {
    deps.db.flow.dropNote(note.id)
    op.out.card = op.card(note.cardId)
    op.event = { what: 'comment_removed', cardId: note.cardId }
  })
}

export interface DocInput { docId?: string; url?: string; name?: string }

// A document through the same checks as everywhere else: a person's own access; an agent's, for who it works for.
function readable(op: Op, docs: Docs | undefined, docId: string, shared?: boolean): string {
  const { db } = op.deps
  if (!docs) throw new UserError(L('core.flow.ops.docsClosed'))
  docs.need()
  if (op.actor.kind === 'person') {
    const d = docs.docFor(db.person(op.actor.id)!, docId)
    if (d.trashedAt) throw trashedError()
    return d.id
  }
  const readers = readersOf(db, op.actor).flatMap((id) => db.person(id) ?? [])
  const agent = db.agent(op.actor.id)!
  const d = docs.index.doc(docId)
  if (!d || d.trashedAt || !readers.length || !docs.foldersFor(agent, readers, 'read').some((f) => f.id === d.folderId)) throw new UserError(L('core.flow.ops.docNotFound'))
  // Changed by someone else than who asked: only what the whole team may open.
  if ((shared || op.actor.shared) && !docs.foldersFor(agent, null, 'read').some((f) => f.id === d.folderId)) throw new UserError(L('core.flow.ops.docNotFound'))
  return d.id
}

// One document of the app's or one web link, checked.
function given(op: Op, input: DocInput, docs: Docs | undefined, shared?: boolean): { docId: string } | { url: string; name: string } {
  if (!input.docId === !input.url) throw new UserError(L('core.flow.ops.oneDocOrLink'))
  if (input.docId) return { docId: readable(op, docs, input.docId, shared) }
  let link: URL | undefined
  try {
    link = new URL(String(input.url).trim())
  } catch {}
  if (!link || (link.protocol !== 'http:' && link.protocol !== 'https:')) throw new UserError(L('core.flow.ops.badLink'))
  fits(link.href, MAX_LINK)
  return { url: link.href, name: oneLine(input.name, MAX_LINK_NAME) || `${link.hostname}${link.pathname === '/' ? '' : link.pathname}`.slice(0, MAX_LINK_NAME) }
}
const isSame = (r: FlowDocRow, what: { docId: string } | { url: string }): boolean => ('docId' in what ? r.docId === what.docId : r.url === what.url)

export function hang(op: Op, card: FlowCard, input: DocInput & { stepId?: string }, docs?: Docs): FlowDocRow {
  const place = placeOn(op, card.id, input.stepId)
  const what = given(op, input, docs, card.shared)
  const had = op.deps.db.flow.docs({ cardId: card.id }).find((r) => r.stepId === input.stepId && isSame(r, what))
  const row: FlowDocRow = had ?? { ...place, ...what, id: randomUUID(), by: op.actor.id, at: op.now }
  if (!had) {
    op.deps.db.flow.saveDoc(row)
    const c = op.card(card.id)
    markShared(op, c)
    op.saveCard(c)
  }
  return row
}

export function hangDoc(deps: FlowDeps, actor: Actor, input: DocInput & { cardId: string; stepId?: string }, docs?: Docs, now = Date.now()): OpResult {
  return runOp(deps, actor, { cardId: input.cardId }, now, (op) => {
    assertNotAsked(op, op.card(input.cardId))
    const row = hang(op, op.card(input.cardId), input, docs)
    op.out.card = op.card(input.cardId)
    op.event = { what: 'doc_added', cardId: input.cardId, data: { rowId: row.id } }
  })
}
export function unhangDoc(deps: FlowDeps, actor: Actor, input: { rowId: string }, now = Date.now()): OpResult {
  const row = deps.db.flow.doc(input.rowId)
  if (!row || !('cardId' in row)) throw gone()
  return runOp(deps, actor, { cardId: row.cardId }, now, (op) => {
    const c = op.card(row.cardId)
    assertNotAsked(op, c)
    deps.db.flow.dropDoc(row.id)
    markShared(op, c)
    op.saveCard(c)
    op.out.card = c
    op.event = { what: 'doc_removed', cardId: row.cardId }
  })
}

// The same for a project, whose documents nobody's accounts depend on: nothing to mark as shared.
export function hangProjectDoc(deps: FlowDeps, actor: Actor, input: DocInput & { projectId: string }, docs?: Docs, now = Date.now()): OpResult {
  const p = deps.db.flow.project(input.projectId)
  if (!p) throw new UserError(L('core.flow.project.gone'))
  return runOp(deps, actor, { boardId: p.boardId }, now, (op) => {
    const what = given(op, input, docs)
    if (deps.db.flow.docs({ projectId: p.id }).some((r) => isSame(r, what))) return
    const rowId = randomUUID()
    deps.db.flow.saveDoc({ projectId: p.id, ...what, id: rowId, by: actor.id, at: now })
    op.event = { what: 'doc_added', projectId: p.id, data: { rowId } }
  })
}
export function unhangProjectDoc(deps: FlowDeps, actor: Actor, input: { rowId: string }, now = Date.now()): OpResult {
  const row = deps.db.flow.doc(input.rowId)
  const p = row && 'projectId' in row ? deps.db.flow.project(row.projectId) : undefined
  if (!row || !p) throw new UserError(L('core.flow.project.gone'))
  return runOp(deps, actor, { boardId: p.boardId }, now, (op) => {
    deps.db.flow.dropDoc(row.id)
    op.event = { what: 'doc_removed', projectId: p.id }
  })
}
