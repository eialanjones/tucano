// "It is with you": when all that is left on a card is people's, the card says so. Apart from the ops, for the database
// calls it too when someone leaves the team.
import { doerOf, openHere, stageOf, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowStep } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Settings } from '../../shared/types'
import type { Db } from '../db'
import { loadWorld } from './world'

// An ok, or a question someone put to them, is not touched. The very card when nothing changes.
export function settled(w: FlowWorld, c: FlowCard): FlowCard {
  if (c.you && c.you.for !== 'steps') return c
  const stage = stageOf(w.board, c.stageId)
  const holder = (s: FlowStep): string | undefined => {
    const id = doerOf(w, c, s.wait?.kind === 'person' ? { who: s.wait.about } : s)
    return id && w.isPerson(id) ? id : undefined
  }
  const open = !stage || stage.done || c.suggestedBy || c.archivedAt ? [] : openHere(w, c)
  const first = open.length && open.every(holder) ? open[0]! : undefined
  const { you, ...rest } = c
  if (!first) return you ? rest : c
  const who = holder(first)!
  const what = first.wait?.kind === 'person' ? L('core.flow.ops.checkDelivery', { title: first.title }) : first.title
  if (you?.who === who && you.what === what) return c
  return { ...rest, you: { who, what, at: you?.who === who ? you.at : w.at, for: 'steps' } }
}

// Every board, after someone left: steps and waits of theirs are with someone else now.
export function settleBoards(db: Db): void {
  // Only the pace is read from the settings, and this looks at none of it.
  for (const board of db.flow.boards()) {
    const w = loadWorld(db, board, { paused: false } as Settings)
    for (const c of w.cards) {
      const next = settled(w, c)
      if (next !== c) db.flow.saveCard(next)
    }
  }
}
