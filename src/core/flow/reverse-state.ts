// What a place on the new board is on the old one. Checked work is never made up: only a card that is done gives accepted
// tasks. Work finished before that goes back as handed in for review, or waiting for the next release once checked.
import type { Delivery } from '../../shared/goals'
import type { FlowBoard, FlowCard, FlowStep, FlowWait } from '../../shared/flow/types'
import type { TrainPr } from '../../shared/types'
import type { Cols, Writer } from './reverse-rows'

export interface Back {
  w: Writer
  now: number
  agents: Set<string>
  boards: Map<string, FlowBoard>
  cards: Map<string, FlowCard>
  cardsBefore: Map<string, FlowCard>
  steps: FlowStep[]
  stepsBefore: Map<string, FlowStep>
  worked: Set<string> // cards an agent worked on after the switch
  prs: Map<string, TrainPr[]> // by card: what its sessions sent up
  inCard: (cardId: string) => string | null // the old card its tasks point at; null: a loose task
}

export type Place = 'before' | 'check' | 'publish' | 'done'
// Read off the card's own board: its checks, what comes after them, and the end.
export function placeOf(b: Back, card: FlowCard): Place {
  const stages = b.boards.get(card.boardId)?.stages ?? []
  const at = stages.findIndex((s) => s.id === card.stageId)
  const check = stages.findIndex((s) => s.other)
  if (stages[at]?.done) return 'done'
  if (stages[at]?.other) return 'check'
  return check >= 0 && at > check ? 'publish' : 'before'
}

// Whose tasks the card's are. From the check on its lead may be whoever checks or publishes: the work stays its maker's.
export const assignee = (b: Back, card: FlowCard): string | undefined => (placeOf(b, card) === 'before' ? card.lead : (card.maker ?? card.lead))

// Nothing running: the old board hands it out again.
export const IDLE: Cols = { state: null, work_message_id: null, started_at: null, started_by: null, review_stage: null, progress: null }
export const UNDONE: Cols = { done_at: null, accepted_at: null, accepted_by: null }

export const holder = (id: string | undefined, b: Back): Cols => ({
  agent_id: id && b.agents.has(id) ? id : null,
  person_id: id && !b.agents.has(id) ? id : null,
  assigned_at: id && !b.agents.has(id) ? b.now : null
})

export function deliveryOf(v: unknown): Delivery | undefined {
  if (typeof v !== 'string') return undefined
  try {
    return JSON.parse(v) as Delivery
  } catch {
    return undefined
  }
}

export const accepted = (at: number): Cols => ({ state: 'done', done_at: at, accepted_at: at, review_stage: null })

// The task of a step finished on the new board, as its card's place says. `row`: the task as it is now (empty: new).
export function finished(b: Back, card: FlowCard, s: FlowStep, was: FlowStep | undefined, row: Record<string, unknown>, at: number): Cols {
  const place = placeOf(b, card)
  if (s.repeated || place === 'done') return accepted(at)
  if (place === 'publish') {
    if (!row['work_message_id']) b.w.left('Espera a publicação sem conversa de trabalho: o “trem subiu” não acorda ninguém', s.title)
    const prs = b.prs.get(card.id)
    return {
      ...UNDONE,
      state: 'doing',
      review_stage: null,
      progress: JSON.stringify({ text: 'Conferido, aguardando a publicação', waitingOn: 'a próxima publicação', kind: 'train', at, since: at, ...(prs ? { prs } : {}) })
    }
  }
  return review(s, was, row, at, s.ok || row['person_ok'] || !row['reviewer_agent_id'] ? 'person' : 'agent')
}

// Handed in, waiting for who looks at it.
export function review(s: FlowStep, was: FlowStep | undefined, row: Record<string, unknown>, at: number, stage: 'person' | 'agent'): Cols {
  const had = deliveryOf(row['delivery'])
  const { requestId: _asked, held: _held, unfinished: _stopped, ...kept } = had ?? { text: '', artifactIds: [], at: 0 }
  const delivery: Delivery = {
    ...kept,
    text: was && s.result === was.result ? (had?.text || s.result || '') : (s.result ?? ''),
    artifactIds: s.artifactIds ?? kept.artifactIds,
    at,
    // Held: the old dispatcher sends it to its reviewer.
    ...(stage === 'agent' ? { held: true as const } : {})
  }
  return { ...UNDONE, state: 'review', review_stage: stage, progress: null, delivery: JSON.stringify(delivery) }
}

// A wait as the old task keeps it. One on another card waits on that card's first open task. `linked`: the task it
// already waits on stays.
export function waitCols(wait: FlowWait, b: Back, linked = false): Cols {
  const blocker = wait.kind === 'task' && !linked ? b.steps.find((s) => (s.id === wait.about || s.cardId === wait.about) && !s.doneAt)?.id : undefined
  return {
    ...(blocker ? { blocked_by: blocker } : {}),
    progress: JSON.stringify({ text: wait.text, waitingOn: wait.text.slice(0, 120), at: wait.since, since: wait.since, ...(wait.kind !== 'person' ? { kind: wait.kind } : {}), ...(wait.until !== undefined ? { until: wait.until } : {}), ...(wait.prs?.length ? { prs: wait.prs } : {}) })
  }
}
