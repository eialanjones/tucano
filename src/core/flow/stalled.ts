// A card whose turns only move a wait goes nowhere. With the plan on (FlowBoard.focus) each such turn is counted on the
// card, and after a few the app stops calling: nobody is told at once, the planner reads it. Real progress, an answer of a
// person or news of a change starts the count over.
import type { FlowCard, FlowEvent, FlowMark, FlowSent, FlowWork } from '../../shared/flow/types'
import type { Db } from '../db'
import { advanced } from './engine-send'

export const STALL_MAX = 3
const DATED = 24 * 60 * 60_000 // a wait for an event further away than this is an agreed date, not a stall

// Whether someone did something about the card. An agent's comment doesn't count, nor what the app writes by itself.
export const meant = (e: FlowEvent, agentId: string): boolean => (e.what === 'resumed' ? e.data?.['agentId'] === agentId : e.what === 'given' ? e.data?.['to'] === agentId : e.what !== 'taken')
export const newsSince = (db: Db, cardId: string, since: number): boolean => db.flow.events({ cardId }).some((e) => e.at > since && e.what.startsWith('change_'))

// A person's act, answer or word, or news of a change, since the turn before this one.
function stirred(db: Db, cardId: string, work: FlowWork, since: number): boolean {
  if (work.asked || newsSince(db, cardId, since)) return true
  if (db.flow.events({ cardId }).some((e) => e.at > since && e.by !== 'app' && !db.agent(e.by) && meant(e, work.agentId))) return true
  // The board's own messages and a colleague's answer are saved in a person's name: neither is their word.
  const conversationId = db.messageConversation(work.messageId)
  return !!conversationId && db.recentMessages(conversationId, 100, work.messageId).some((m) => m.at > since && m.author.kind === 'person' && m.origin !== 'board' && !m.run?.delegation)
}

// The waits the agent itself wrote in this turn: the app moves their times too, and that counts against nobody.
function waited(db: Db, cardId: string, agentId: string, since: number): string[] {
  return db.flow.events({ cardId }).flatMap((e) => (e.what === 'steps_waiting' && e.by === agentId && e.at >= since ? ((e.data?.['steps'] as string[] | undefined) ?? []) : []))
}

// waited: the agent wrote a wait in this turn, so it wasn't a turn that came back with nothing.
export interface Stall { card: FlowCard; changed?: true; counted?: true; dated?: true; waited?: true }

// Judges the turn that just ended and saves the count on the card.
export function countStall(db: Db, card: FlowCard, work: FlowWork, sent: FlowSent, mark: FlowMark, now: number): Stall {
  const steps = waited(db, card.id, work.agentId, sent.at)
  const wrote = steps.length ? { waited: true as const } : {}
  const clear = (more: Partial<Stall> = {}): Stall => {
    if (!card.stalled) return { card, ...wrote, ...more }
    const { stalled: _s, ...rest } = card
    db.flow.saveCard(rest)
    return { card: rest, changed: true, ...wrote, ...more }
  }
  if (advanced(sent.mark, mark) || stirred(db, card.id, work, work.turnAt ?? sent.at)) return clear()
  if (!steps.length) return { card }
  // A wait on a task, or for a time a day or more after it was asked, is not a stall: the count is left as it is.
  const dated = steps.some((id) => {
    const wait = db.flow.step(id)?.wait
    return wait?.kind === 'task' || (wait?.until ?? 0) - sent.at > DATED
  })
  if (dated) return { card, waited: true, dated: true }
  const next: FlowCard = { ...card, stalled: { n: (card.stalled?.n ?? 0) + 1, since: card.stalled?.since ?? now } }
  db.flow.saveCard(next)
  return { card: next, changed: true, counted: true, waited: true }
}
