// What a person reads of a message. One asked on a card (src/core/card-talk.ts), or written while one is put together
// (src/core/card-helper.ts), is a person's own, though it carries `board`: its text holds the whole card, for the
// agent, so only their words are ever shown.
import type { Message } from './types'

export const isAsked = (m: Pick<Message, 'board'>): boolean => m.board?.kind === 'question' || m.board?.kind === 'draft'
export const isQuadro = (m: Pick<Message, 'board'>): boolean => !!m.board && !isAsked(m)
export const saidText = (m: Pick<Message, 'board' | 'text'>): string => (isAsked(m) ? (m.board!.body ?? m.board!.title ?? '') : m.text)
