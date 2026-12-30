// What a person reads of a message. One asked on a card (src/core/card-talk.ts), or written while one is put together
// (src/core/card-helper.ts), is a person's own, though it carries `board`: its text holds the whole card, for the
// agent, so only their words are ever shown.
import type { BoardNote, Message } from './types'

export const isAsked = (m: Pick<Message, 'board'>): boolean => m.board?.kind === 'question' || m.board?.kind === 'draft'
export const isQuadro = (m: Pick<Message, 'board'>): boolean => !!m.board && !isAsked(m)
export const saidText = (m: Pick<Message, 'board' | 'text'>): string => (isAsked(m) ? (m.board!.body ?? m.board!.title ?? '') : m.text)

// A card of the new board says only which card it is: the rest of its text is for the agent.
export const cardOnly = (note: BoardNote | undefined): boolean => !!note?.cardId && note.kind !== 'question' && !note.body?.trim()
const FENCE = /<<<TAREFA\n([\s\S]*?)\nTAREFA>>>/
const TASK_HEAD = /^## (A tarefa|The task)\s*$/m
// What a person reads of any message, the board's too: the agent-only instructions come off, also of one sent before notes
// carried what to read.
export function readableBody(message: Pick<Message, 'board' | 'text'>): string {
  if (isAsked(message)) return saidText(message)
  const note = message.board?.body?.trim()
  if (note) return note
  if (!message.board) return message.text
  if (cardOnly(message.board) && message.board.title) return message.board.title
  const fenced = FENCE.exec(message.text)?.[1]
  if (fenced) return fenced.trim()
  const at = TASK_HEAD.exec(message.text)
  return at ? message.text.slice(at.index).trim() : message.text
}

// What the search looks in, and shows: the same words, and the title its card has on screen. What was asked on a card is
// found by what was asked, not by the card.
export function findableText(m: Pick<Message, 'board' | 'text'>): string {
  const body = readableBody(m)
  const title = isAsked(m) ? undefined : m.board?.title
  return title && !body.includes(title) ? `${title}\n\n${body}` : body
}
