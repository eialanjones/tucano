// What an agent finds on the way of a card it started (editar_cartao descobri): what holds the card goes into its
// description; the rest becomes a card of its own, kept for later.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_NOTE, MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../shared/cards'
import { L } from '../../shared/lang'
import type { Docs } from '../docs'
import { text } from './ops-base'
import { createCard, editCard } from './ops-card'
import { addComment } from './ops-talk'
import { runTool, type ToolCtx } from './tools-base'
import { cardLabel, cardRef } from './words-sight'
import { loadWorld } from './world'

export interface Found { text: string; blocks: boolean }

// Says what was done with each, one line each. `did`: the ops, inside the caller's tool (runTool).
export function discover(ctx: ToolCtx, deps: ToolCtx['deps'], did: Parameters<Parameters<typeof runTool>[1]>[1], cardId: string, items: Found[], docs: Docs | undefined): string[] {
  const { db } = deps
  const { actor, now } = ctx
  return items.map((item) => {
    const from = db.flow.card(cardId)!
    const said = text(item.text, MAX_CARD_TEXT)
    // A comment has its own limit, the heading line included: what is longer is cut, not refused.
    const note = (to: string, words: string): void => void did(addComment(deps, actor, { cardId: to, text: words.slice(0, MAX_CARD_NOTE) }, now))
    let line: string
    if (item.blocks) {
      const heading = L('core.flow.scope.heading')
      const had = from.description ?? ''
      const next = `${had}${had.includes(heading) ? '\n' : `${had ? '\n\n' : ''}${heading}\n`}- ${said}`
      if (next.length <= MAX_CARD_TEXT) {
        const draft = from.draft
        did(editCard(deps, actor, { cardId, description: next }, now))
        // A finding is added to the text, it doesn't make the card an agent's draft: its mark stays as it was.
        const saved = db.flow.card(cardId)!
        if (saved.draft !== draft) db.flow.saveCard({ ...saved, draft })
        line = L('core.flow.scope.added')
      } else {
        note(cardId, said)
        line = L('core.flow.scope.addedAsComment')
      }
    } else {
      const board = db.flow.board(from.boardId)!
      const title = said.replace(/\s+/g, ' ').slice(0, MAX_CARD_TITLE).trim()
      const r = did(createCard(deps, actor, { boardId: from.boardId, title, ...(title === said ? {} : { description: said }), ...(from.projectId ? { projectId: from.projectId } : {}) }, docs, now, from))
      const world = loadWorld(db, board, deps.settings(), now)
      const other = r.similar ?? r.card!
      const origin = cardLabel(db, actor, world, from)
      note(other.id, r.similar ? `${L('core.flow.scope.foundOn', { card: origin })}\n${said}` : L('core.flow.scope.foundOn', { card: origin }))
      line = L(r.similar ? 'core.flow.scope.alreadyThere' : 'core.flow.scope.shelved', { card: cardRef(other) })
    }
    db.flow.saveEvent({ id: randomUUID(), boardId: from.boardId, cardId, at: now, by: actor.id, what: 'discovered', data: { blocks: item.blocks } })
    return line
  })
}
