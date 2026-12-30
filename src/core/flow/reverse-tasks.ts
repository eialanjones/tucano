// Steps back into tasks. What happened to a step (done, another hand, another stage of its card) becomes the task's
// state; what did not change is not written.
import type { FlowCard, FlowStep } from '../../shared/flow/types'
import { same, type Cols } from './reverse-rows'
import { accepted, assignee, deliveryOf, finished, holder, IDLE, placeOf, review, UNDONE, waitCols, type Back } from './reverse-state'

const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v))

// Its agent handed it in and it waits for the person's ok: on the old board that is a task in review by a person.
const handedIn = (s: FlowStep): boolean => !s.doneAt && !!s.ok && !!s.doneBy && s.wait?.kind === 'person'

function changed(s: FlowStep, was: FlowStep, card: FlowCard, cardWas: FlowCard, row: Record<string, unknown>, b: Back): Cols {
  const c: Cols = {}
  if (s.title !== was.title) c['title'] = s.title
  if (s.notes !== was.notes) c['notes'] = s.notes ?? null
  if (s.dueAt !== was.dueAt) c['due_at'] = s.dueAt ?? null
  if (s.position !== was.position) c['position'] = s.position
  if (s.result !== was.result) c['result'] = s.result ?? null
  if (!!s.ok !== !!was.ok) c['person_ok'] = s.ok ? 1 : null
  if (!!s.repeated !== !!was.repeated) c['closed_as'] = s.repeated ? 'repeated' : null
  if (!same(s.guide, was.guide)) c['guide'] = json(s.guide)
  if (!same(s.guideFrom, was.guideFrom)) c['guide_from'] = json(s.guideFrom)

  const moved = card.stageId !== cardWas.stageId
  const done = !!s.doneAt && !was.doneAt
  if (!s.doneAt) {
    const to = assignee(b, card)
    // Before the check, a lead taken off leaves the task with nobody; from there on it stays its maker's.
    if (s.who !== was.who || (!s.who && !s.stageId && (to !== undefined || placeOf(b, card) === 'before') && to !== assignee(b, cardWas))) {
      const next = holder(s.who ?? to, b)
      if (next['agent_id'] !== (row['agent_id'] ?? null) || next['person_id'] !== (row['person_id'] ?? null)) Object.assign(c, IDLE, next)
    }
    // One still waiting for the same ok stays handed in, wherever its card went.
    const asking = s.wait?.kind === 'person' && same(s.wait, was.wait)
    if (was.doneAt) Object.assign(c, IDLE, UNDONE, { closed_as: null })
    else if (moved && !asking) Object.assign(c, IDLE)
    // What was running comes back as to do once the new board's agents took the card over.
    else if (b.worked.has(card.id) && row['state'] === 'doing' && !s.wait) Object.assign(c, IDLE)
    // The ok was answered and the step is still open: it is no longer waiting in review.
    if (was.wait?.kind === 'person' && !s.wait && row['state'] === 'review') Object.assign(c, IDLE)
  }

  // The same wait keeps the very task it was waiting for, while that one is open.
  const linked = same(s.wait, was.wait) && !!row['blocked_by'] && b.steps.some((x) => x.id === row['blocked_by'] && !x.doneAt)
  if (!s.doneAt && s.wait && s.wait.kind !== 'person' && (!same(s.wait, was.wait) || c['progress'] === null)) Object.assign(c, waitCols(s.wait, b, linked))
  if (handedIn(s) && !same(s.wait, was.wait)) Object.assign(c, review(s, was, row, s.wait!.since, 'person'))
  else if (!s.doneAt && s.wait?.kind === 'person' && !same(s.wait, was.wait)) b.w.left('Passo que passou a esperar uma pessoa', `${s.title}: ${s.wait.text}`)
  if (!s.wait && was.wait && was.wait.kind !== 'person') Object.assign(c, { progress: null }, was.wait.kind === 'task' ? { blocked_by: null } : {})

  if (done) {
    const by = s.doneBy && s.doneBy === assignee(b, card) && s.doneBy !== row['agent_id'] && b.agents.has(s.doneBy) ? holder(s.doneBy, b) : {}
    Object.assign(c, finished(b, card, s, was, row, s.doneAt!), by)
  } else if (s.doneAt && s.doneAt !== was.doneAt) c['done_at'] = s.doneAt
  else if (!s.doneAt && moved && placeOf(b, card) === 'done') Object.assign(c, accepted(card.doneAt ?? b.now))

  if (!same(s.artifactIds, was.artifactIds)) {
    const had = deliveryOf(c['delivery'] ?? row['delivery']) ?? { text: s.result ?? '', artifactIds: [], at: s.doneAt ?? b.now }
    c['delivery'] = JSON.stringify({ ...had, artifactIds: s.artifactIds ?? [] })
  }
  if (s.stageId !== was.stageId) b.w.left('Etapa de um passo', `${s.title}: o quadro antigo não tem etapa por tarefa`)
  return c
}

// A finished card that was sent back with nothing left to do would read as done on the old board: the last things its
// maker did are to do again.
function reopen(b: Back): void {
  for (const card of b.cards.values()) {
    const was = b.cardsBefore.get(card.id)
    if (!was || placeOf(b, was) !== 'done' || placeOf(b, card) === 'done') continue
    const mine = b.steps.filter((s) => s.cardId === card.id)
    if (!mine.length || !mine.every((s) => s.doneAt && b.stepsBefore.get(s.id)?.doneAt)) continue
    const maker = card.maker ?? card.lead ?? was.lead
    const his = mine.filter((s) => s.doneBy === maker || s.who === maker)
    const pool = his.length ? his : mine
    const last = Math.max(...pool.map((s) => s.doneAt!))
    const back = pool.filter((s) => s.doneAt === last)
    for (const s of back) b.w.update('tasks', s.id, { ...IDLE, ...UNDONE, closed_as: null }, 'Tarefas reabertas')
    b.w.left('Cartão terminado que voltou: os últimos passos ficaram A fazer', `${card.title} (${back.map((s) => s.title).join('; ')})`)
  }
}

// The old board starts the open tasks of an archived card like any other: these wait for a person to say so, or a card
// put away as a repeated one would begin again. One handed in and waiting for a person's ok starts nothing: it stays so.
function putAway(b: Back): void {
  for (const card of b.cards.values()) {
    if (card.archivedAt === undefined || b.cardsBefore.get(card.id)?.archivedAt !== undefined || placeOf(b, card) === 'done') continue
    const open = [...b.steps.filter((s) => s.cardId === card.id && !s.doneAt).map((s) => s.id), `s-${card.id}`]
      .filter((id) => {
        const row = b.w.row('tasks', id)
        return !!row && !(row['state'] === 'review' && row['review_stage'] === 'person')
      })
    for (const id of open) b.w.update('tasks', id, { ...IDLE, auto_start: 0 }, 'Tarefas atualizadas')
    if (open.length) b.w.left('Cartão arquivado com subtarefas abertas (no antigo elas só começam se alguém mandar)', card.title)
  }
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
    const made: Cols = {
      id: s.id, owner: card.askedBy, title: s.title, notes: s.notes ?? null, position: s.position, created_at: s.createdAt, due_at: s.dueAt ?? null,
      card_id: cardId, epic_id: card.projectId && b.w.row('epics', card.projectId) ? card.projectId : null, result: s.result ?? null, suggested_by: card.suggestedBy ?? null,
      person_ok: s.ok ? 1 : null, closed_as: s.repeated ? 'repeated' : null, guide: json(s.guide), guide_from: json(s.guideFrom),
      ...(s.artifactIds ? { delivery: JSON.stringify({ text: s.result ?? '', artifactIds: s.artifactIds, at: s.doneAt ?? b.now }) } : {}),
      ...holder(s.who ?? assignee(b, card), b)
    }
    const at = s.doneAt ?? (placeOf(b, card) === 'done' ? (card.doneAt ?? b.now) : undefined)
    Object.assign(made, at !== undefined ? finished(b, card, s, undefined, made, at) : handedIn(s) ? review(s, undefined, made, s.wait!.since, 'person') : s.wait && s.wait.kind !== 'person' ? waitCols(s.wait, b) : {})
    b.w.insert('tasks', made, 'Tarefas novas')
  }
  reopen(b)
  for (const card of b.cards.values()) {
    const was = b.cardsBefore.get(card.id)
    if (placeOf(b, card) !== 'done' || (was && placeOf(b, was) === 'done')) continue
    const open = b.steps.filter((s) => s.cardId === card.id && !s.doneAt)
    if (open.length) b.w.left('Subtarefas abertas que voltaram como feitas, porque o cartão foi para o fim', `${card.title} (${open.map((s) => s.title).join('; ')})`)
  }
  putAway(b)
  const there = new Set(b.steps.map((s) => s.id))
  for (const [id, s] of b.stepsBefore) if (!there.has(id) && b.w.row('tasks', id)) b.w.left('Passo apagado no quadro novo (a tarefa antiga ficou)', s.title)
}
