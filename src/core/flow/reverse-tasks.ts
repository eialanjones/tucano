// Steps back into tasks. What happened to a step (done, another hand, another stage of its card) becomes the task's
// state; what did not change is not written.
import type { FlowCard, FlowStep, FlowWait } from '../../shared/flow/types'
import { STAGE } from './migrate-board'
import { same, type Cols, type Writer } from './reverse-rows'

export interface Back {
  w: Writer
  now: number
  agents: Set<string>
  cards: Map<string, FlowCard>
  cardsBefore: Map<string, FlowCard>
  steps: FlowStep[]
  stepsBefore: Map<string, FlowStep>
  worked: Set<string> // cards an agent worked on after the switch
  inCard: (cardId: string) => string | null // the old card its tasks point at; null: a loose task
}

// Nothing running: the old board hands it out again.
const IDLE: Cols = { state: null, work_message_id: null, started_at: null, started_by: null, review_stage: null, progress: null }

const holder = (id: string | undefined, b: Back): Cols => ({
  agent_id: id && b.agents.has(id) ? id : null,
  person_id: id && !b.agents.has(id) ? id : null,
  assigned_at: id && !b.agents.has(id) ? b.now : null
})

// A wait as the old task keeps it. One on another card waits on that card's first open task.
function waitCols(wait: FlowWait, b: Back, linked = false): Cols {
  const blocker = wait.kind === 'task' && !linked ? b.steps.find((s) => s.cardId === wait.about && !s.doneAt)?.id : undefined
  return {
    ...(blocker ? { blocked_by: blocker } : {}),
    progress: JSON.stringify({ text: wait.text, waitingOn: wait.text.slice(0, 120), at: wait.since, since: wait.since, kind: wait.kind, ...(wait.until !== undefined ? { until: wait.until } : {}) })
  }
}

function changed(s: FlowStep, was: FlowStep, card: FlowCard, cardWas: FlowCard, row: Record<string, unknown>, b: Back): Cols {
  const c: Cols = {}
  if (s.title !== was.title) c['title'] = s.title
  if (s.notes !== was.notes) c['notes'] = s.notes ?? null
  if (s.dueAt !== was.dueAt) c['due_at'] = s.dueAt ?? null
  if (s.position !== was.position) c['position'] = s.position
  if (s.result !== was.result) c['result'] = s.result ?? null

  const moved = card.stageId !== cardWas.stageId
  const handed = s.who !== was.who || (!s.who && !s.stageId && card.lead !== cardWas.lead)
  if (!s.doneAt && handed) {
    const next = holder(s.who ?? card.lead, b)
    if (next['agent_id'] !== (row['agent_id'] ?? null) || next['person_id'] !== (row['person_id'] ?? null)) Object.assign(c, IDLE, next)
  }
  if (!s.doneAt && (moved || was.doneAt)) Object.assign(c, IDLE, was.doneAt ? { done_at: null, accepted_at: null, accepted_by: null, closed_as: null } : {})
  // What was running comes back as to do once the new board's agents took the card over.
  else if (!s.doneAt && b.worked.has(card.id) && row['state'] === 'doing' && !s.wait) Object.assign(c, IDLE)

  if (s.doneAt && !was.doneAt) {
    Object.assign(c, { state: 'done', done_at: s.doneAt, review_stage: null, accepted_at: s.doneAt }, s.doneBy && b.agents.has(s.doneBy) && s.doneBy !== row['agent_id'] ? holder(s.doneBy, b) : {})
  } else if (s.doneAt && s.doneAt !== was.doneAt) c['done_at'] = s.doneAt
  else if (!s.doneAt && moved && card.stageId === STAGE.done) Object.assign(c, { state: 'done', done_at: card.doneAt ?? b.now, accepted_at: card.doneAt ?? b.now })

  // The same wait keeps the very task it was waiting for, while that one is open.
  const linked = same(s.wait, was.wait) && !!row['blocked_by'] && b.steps.some((x) => x.id === row['blocked_by'] && !x.doneAt)
  if (!s.doneAt && s.wait && (!same(s.wait, was.wait) || c['progress'] === null)) Object.assign(c, waitCols(s.wait, b, linked))
  if (!s.wait && was.wait) Object.assign(c, { progress: null }, was.wait.kind === 'task' ? { blocked_by: null } : {})
  if (s.stageId !== was.stageId) b.w.left('Etapa de um passo', `${s.title}: o quadro antigo não tem etapa por tarefa`)
  return c
}

export function tasksBack(b: Back): void {
  // The new board numbers a card's steps afresh, so one moved means all of that card's positions are written.
  const reordered = new Set(b.steps.filter((s) => (b.stepsBefore.get(s.id)?.position ?? s.position) !== s.position).map((s) => s.cardId))
  for (const s of b.steps) {
    const card = b.cards.get(s.cardId)
    if (!card) continue
    const row = b.w.row('tasks', s.id)
    const cardId = b.inCard(card.id)
    const was = b.stepsBefore.get(s.id)
    if (row && was) {
      const c = changed(s, was, card, b.cardsBefore.get(card.id) ?? card, row, b)
      if (reordered.has(card.id)) c['position'] = s.position
      if (s.cardId !== was.cardId) c['card_id'] = cardId
      // A loose task that now has company goes into its card.
      else if (cardId && !row['card_id']) c['card_id'] = cardId
      b.w.update('tasks', s.id, c, 'Tarefas atualizadas')
      continue
    }
    if (row) continue
    const who = s.who ?? card.lead
    b.w.insert(
      'tasks',
      {
        id: s.id, owner: card.askedBy, title: s.title, notes: s.notes ?? null, position: s.position, created_at: s.createdAt, due_at: s.dueAt ?? null,
        card_id: cardId, epic_id: card.projectId ?? null, result: s.result ?? null, suggested_by: card.suggestedBy ?? null,
        ...holder(who, b),
        ...(s.doneAt || card.stageId === STAGE.done ? { state: 'done', done_at: s.doneAt ?? card.doneAt ?? b.now, accepted_at: s.doneAt ?? card.doneAt ?? b.now } : {}),
        ...(!s.doneAt && s.wait ? waitCols(s.wait, b) : {})
      },
      'Tarefas novas'
    )
  }
  const there = new Set(b.steps.map((s) => s.id))
  for (const [id, s] of b.stepsBefore) if (!there.has(id) && b.w.row('tasks', id)) b.w.left('Passo apagado no quadro novo (a tarefa antiga ficou)', s.title)
}
