// Cards back into old cards and loose tasks: what changed on a card goes to the card, or to its tasks when the old board
// keeps it there.
import type { FlowCard, FlowStep } from '../../shared/flow/types'
import { same, type Cols } from './reverse-rows'
import { assignee, finished, holder, placeOf, type Back } from './reverse-state'

// Never a project that is not there.
function epicOf(back: Back, c: FlowCard): string | null {
  if (!c.projectId) return null
  if (back.w.row('epics', c.projectId)) return c.projectId
  back.w.left('Cartão apontava para um projeto que não existe mais: ficou sem projeto', c.title)
  return null
}

const newCard = (back: Back, c: FlowCard): Cols => ({
  id: c.id, owner: c.askedBy, epic_id: epicOf(back, c), title: c.title, description: c.description ?? null, draft: c.draft ? 1 : null,
  priority: c.urgent ? 0 : null, position: c.position, created_at: c.createdAt, created_by: c.createdBy ?? null, archived_at: c.archivedAt ?? null
})

// What has no column on the old board.
function cardLeft(back: Back, c: FlowCard, b: FlowCard | undefined): void {
  const lost = [
    c.typeId !== b?.typeId && 'tipo',
    c.categoryId !== b?.categoryId && 'categoria',
    !same(c.vals, b?.vals ?? {}) && 'campos',
    !same(c.you, b?.you) && 'pedido a uma pessoa',
    !same(c.people, b?.people ?? []) && 'participantes',
    c.pinned !== b?.pinned && 'responsável fixado',
    c.after.some((id) => !b?.after.includes(id)) && 'dependência nova'
  ].filter(Boolean)
  if (lost.length) back.w.left(`Cartão: ${lost.join(', ')}`, c.title)
}

// Stages the old board has no column for.
function stageLeft(back: Back, c: FlowCard, mine: FlowStep[]): void {
  const stage = back.boards.get(c.boardId)?.stages.find((s) => s.id === c.stageId)
  const place = placeOf(back, c)
  if (place === 'done') return
  const moved = (what: string): void => back.w.left(what, `${c.title} → ${stage?.name ?? c.stageId}`)
  if (mine.some((s) => !s.doneAt)) moved('Cartão movido com passos ainda abertos (voltam como A fazer)')
  else if (place === 'before') {
    if (!stage?.start) moved('Etapa sem igual no quadro antigo (volta como A fazer)')
  } else if (mine.length && !mine.some((s) => !back.stepsBefore.get(s.id)?.doneAt)) moved('Etapa sem igual no quadro antigo (os passos já estavam feitos)')
}

// On the new board a card with no steps is the work itself. The old one hands out only tasks, so it gets one once
// someone is put on it, it moves, or it is new.
function asTask(back: Back, c: FlowCard, b: FlowCard | undefined): void {
  const { w, steps, stepsBefore } = back
  const had = steps.some((s) => s.cardId === c.id) || [...stepsBefore.values()].some((s) => s.cardId === c.id)
  if (had || (b && b.lead === c.lead && b.stageId === c.stageId)) return
  if (w.row('tasks', `s-${c.id}`)) return
  const task: Cols = {
    id: `s-${c.id}`, owner: c.askedBy, title: c.title, position: c.position, created_at: c.createdAt, due_at: c.dueAt ?? null,
    card_id: c.id, epic_id: epicOf(back, c), suggested_by: c.suggestedBy ?? null, ...holder(assignee(back, c), back)
  }
  // Past the start of the work it is as finished as its place says.
  if (placeOf(back, c) !== 'before')
    Object.assign(task, finished(back, c, { id: `s-${c.id}`, cardId: c.id, title: c.title, position: 0, createdAt: c.createdAt }, undefined, task, c.doneAt ?? c.stageAt))
  w.insert('tasks', task, 'Tarefas novas')
}

// What the old board keeps on a task and the new one on the card.
function onTasks(back: Back, c: FlowCard, b: FlowCard, mine: FlowStep[]): void {
  const t: Cols = {}
  if (!!c.urgent !== !!b.urgent) t['priority'] = c.urgent ? 0 : 2
  if (b.projectId !== c.projectId) t['epic_id'] = epicOf(back, c)
  for (const s of mine) back.w.update('tasks', s.id, t, 'Tarefas atualizadas')
}

// A day set on the card itself lands on its first open task, but never over one set on that task. After the tasks are
// written (tasksBack): a new one has to be there to take it.
export function daysBack(back: Back): void {
  const { w, cards, cardsBefore, steps, stepsBefore } = back
  for (const c of cards.values()) {
    const b = cardsBefore.get(c.id)
    if (c.dueAt === b?.dueAt || placeOf(back, c) === 'done') continue
    const open = steps.filter((s) => s.cardId === c.id && !s.doneAt)
    const own = (s: FlowStep): boolean => s.dueAt !== undefined && s.dueAt !== stepsBefore.get(s.id)?.dueAt
    if (c.dueAt === undefined) {
      for (const s of open) if (s.dueAt === b?.dueAt && !own(s)) w.update('tasks', s.id, { due_at: null }, 'Tarefas atualizadas')
      continue
    }
    const to = open.find((s) => !own(s))
    if (to) w.update('tasks', to.id, { due_at: c.dueAt }, 'Tarefas atualizadas')
    // A card with no steps may have gone back as a task of its own, with its day (asTask).
    else if (w.row('tasks', `s-${c.id}`)?.['due_at'] !== c.dueAt) w.left('Prazo do cartão sem tarefa aberta para recebê-lo', `${c.title}: ${new Date(c.dueAt).toISOString().slice(0, 10)}`)
  }
}

export function cardsBack(back: Back, loose: Map<string, string>): void {
  const { w, cards, cardsBefore, steps, stepsBefore } = back
  for (const c of cards.values()) {
    const b = cardsBefore.get(c.id)
    const mine = steps.filter((s) => s.cardId === c.id)
    if (!b || !same(b, c)) cardLeft(back, c, b)
    if (b && c.stageId !== b.stageId) stageLeft(back, c, mine)
    // What lives on the tasks, whatever shape the card takes on the old board.
    if (b) {
      if (b.suggestedBy && !c.suggestedBy) for (const s of mine) w.update('tasks', s.id, { suggested_by: null, accepted_from: b.suggestedBy }, 'Tarefas atualizadas')
      if (c.askedBy !== b.askedBy) for (const s of mine) w.update('tasks', s.id, { owner: c.askedBy }, 'Tarefas atualizadas')
      // A dependency taken off frees the tasks that waited on that card's.
      const freed = b.after.filter((id) => !c.after.includes(id))
      for (const s of mine.filter((s) => !s.doneAt)) {
        const blocker = String(w.row('tasks', s.id)?.['blocked_by'] ?? '')
        if (blocker && freed.includes(stepsBefore.get(blocker)?.cardId ?? '')) w.update('tasks', s.id, { blocked_by: null }, 'Tarefas atualizadas')
      }
    }

    const task = loose.get(c.id)
    if (task) {
      // It goes on as a loose task.
      if (!b) continue
      const step = mine[0]!
      if (c.title !== b.title && step.title === stepsBefore.get(task)?.title) w.update('tasks', task, { title: c.title }, 'Tarefas atualizadas')
      onTasks(back, c, b, mine)
      if (c.position !== b.position) w.left('Ordem de um cartão de uma tarefa só', c.title)
      continue
    }
    if (!w.row('cards', c.id)) {
      w.insert('cards', newCard(back, c), 'Cartões novos')
      // A loose task that becomes a card: its task still has to follow what changed.
      if (b) onTasks(back, c, b, mine)
      asTask(back, c, b)
      continue
    }
    asTask(back, c, b)
    if (!b) continue
    const set: Cols = {}
    if (c.title !== b.title) set['title'] = c.title
    if (c.description !== b.description) set['description'] = c.description ?? null
    if (c.draft !== b.draft) set['draft'] = c.draft ? 1 : null
    if (c.projectId !== b.projectId) set['epic_id'] = epicOf(back, c)
    if (!!c.urgent !== !!b.urgent) set['priority'] = c.urgent ? 0 : 2
    if (c.position !== b.position) set['position'] = c.position
    if (c.archivedAt !== b.archivedAt) set['archived_at'] = c.archivedAt ?? null
    if (c.askedBy !== b.askedBy) set['owner'] = c.askedBy
    w.update('cards', c.id, set, 'Cartões atualizados')
  }
  for (const [id, c] of cardsBefore) if (!cards.has(id)) w.left('Cartão apagado no quadro novo (o antigo ficou)', c.title)
}
