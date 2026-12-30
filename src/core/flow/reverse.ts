// The way back: what was done on the new board since the migration goes to the old tables, under the same ids. Only what
// changed is written, so the rest stays exactly as it was. Nothing is deleted from the old tables: removals are
// reported. The new board's tables are copied aside (flow_old_*) and emptied, for a later migration to start clean.
import type { DatabaseSync } from 'node:sqlite'
import type { FlowCard, FlowDocRow, FlowNote, FlowProject, FlowStep, FlowWork } from '../../shared/flow/types'
import { FLOW_TABLES, flowStore } from '../db-flow'
import { migratedAt } from './migrate'
import { BOARD_ID, STAGE } from './migrate-board'
import { rowsOf } from './migrate-read'
import { same, writer, type Cols, type ReverseReport, type Writer } from './reverse-rows'
import { tasksBack, type Back } from './reverse-tasks'

export type { ReverseReport } from './reverse-rows'

const TABLES = ['boards', 'cards', 'steps', 'works', 'projects', 'notes', 'docs', 'events', 'meta', 'before']

const byId = <T extends { id: string }>(items: T[]): Map<string, T> => new Map(items.map((x) => [x.id, x]))

function projectsBack(projects: FlowProject[], was: Map<string, FlowProject>, owner: string, w: Writer): void {
  for (const p of projects) {
    const b = was.get(p.id)
    if (!b || !w.row('epics', p.id)) {
      w.insert('epics', { id: p.id, goal_id: '', owner, title: p.name, why: p.why ?? null, done_when: p.doneWhen ?? null, out_of_scope: p.outOfScope ?? null, agent_id: p.lead ?? null, position: p.position, state: p.doneAt ? 'done' : 'open', created_at: p.createdAt, done_at: p.doneAt ?? null }, 'Projetos novos')
      continue
    }
    const c: Cols = {}
    if (p.name !== b.name) c['title'] = p.name
    if (p.why !== b.why) c['why'] = p.why ?? null
    if (p.doneWhen !== b.doneWhen) c['done_when'] = p.doneWhen ?? null
    if (p.outOfScope !== b.outOfScope) c['out_of_scope'] = p.outOfScope ?? null
    if (p.lead !== b.lead) c['agent_id'] = p.lead ?? null
    if (p.position !== b.position) c['position'] = p.position
    if (p.doneAt !== b.doneAt) Object.assign(c, { state: p.doneAt ? 'done' : 'open', done_at: p.doneAt ?? null })
    w.update('epics', p.id, c, 'Projetos atualizados')
    if (p.start !== b.start || p.end !== b.end || !same(p.milestones, b.milestones) || !same(p.after, b.after) || p.categoryId !== b.categoryId) w.left('Datas, marcos ou categoria de projeto', p.name)
  }
  const there = new Set(projects.map((p) => p.id))
  for (const [id, p] of was) if (!there.has(id)) w.left('Projeto apagado no quadro novo (o antigo ficou)', p.name)
}

const newCard = (c: FlowCard): Cols => ({
  id: c.id, owner: c.askedBy, epic_id: c.projectId ?? null, title: c.title, description: c.description ?? null, draft: c.draft ? 1 : null,
  priority: c.urgent ? 0 : null, position: c.position, created_at: c.createdAt, created_by: c.createdBy ?? null, archived_at: c.archivedAt ?? null
})

// What has no column on the old board.
function cardLeft(c: FlowCard, b: FlowCard | undefined, w: Writer): void {
  const lost = [
    c.typeId !== b?.typeId && 'tipo',
    c.categoryId !== b?.categoryId && 'categoria',
    !same(c.vals, b?.vals ?? {}) && 'campos',
    !same(c.you, b?.you) && 'pedido a uma pessoa',
    !same(c.people, b?.people ?? []) && 'participantes',
    c.after.some((id) => !b?.after.includes(id)) && 'dependência nova'
  ].filter(Boolean)
  if (lost.length) w.left(`Cartão: ${lost.join(', ')}`, c.title)
}

// On the new board a card with no steps is the work itself. The old one hands out only tasks, so it gets one once
// someone is put on it, it moves, or it is new.
function asTask(back: Back, c: FlowCard, b: FlowCard | undefined): void {
  const { w, steps, stepsBefore } = back
  const had = steps.some((s) => s.cardId === c.id) || [...stepsBefore.values()].some((s) => s.cardId === c.id)
  if (had || (b && b.lead === c.lead && b.stageId === c.stageId)) return
  if (w.row('tasks', `s-${c.id}`)) return
  const done = c.stageId === STAGE.done ? (c.doneAt ?? back.now) : undefined
  w.insert(
    'tasks',
    {
      id: `s-${c.id}`, owner: c.askedBy, title: c.title, position: c.position, created_at: c.createdAt, due_at: c.dueAt ?? null,
      card_id: c.id, epic_id: c.projectId ?? null, suggested_by: c.suggestedBy ?? null,
      agent_id: c.lead && back.agents.has(c.lead) ? c.lead : null, person_id: c.lead && !back.agents.has(c.lead) ? c.lead : null,
      ...(done !== undefined ? { state: 'done', done_at: done, accepted_at: done } : {})
    },
    'Tarefas novas'
  )
}

function cardsBack(back: Back, loose: Map<string, string>): void {
  const { w, cards, cardsBefore, steps, stepsBefore } = back
  for (const c of cards.values()) {
    const b = cardsBefore.get(c.id)
    if (!b || !same(b, c)) cardLeft(c, b, w)
    // A suggestion said yes to, whatever else happened to its card.
    if (b?.suggestedBy && !c.suggestedBy)
      for (const s of steps.filter((s) => s.cardId === c.id)) w.update('tasks', s.id, { suggested_by: null, accepted_from: b.suggestedBy }, 'Tarefas atualizadas')
    const task = loose.get(c.id)
    if (task) {
      // It goes on as a loose task: what changed on the card is the task's.
      const step = steps.find((s) => s.id === task)!
      const t: Cols = {}
      if (b && c.title !== b.title && step.title === stepsBefore.get(task)?.title) t['title'] = c.title
      if (b && !!c.urgent !== !!b.urgent) t['priority'] = c.urgent ? 0 : 2
      if (b && c.projectId !== b.projectId) t['epic_id'] = c.projectId ?? null
      if (b && c.dueAt !== b.dueAt && step.dueAt === stepsBefore.get(task)?.dueAt) t['due_at'] = c.dueAt ?? null
      w.update('tasks', task, t, 'Tarefas atualizadas')
      if (b && c.position !== b.position) w.left('Ordem de um cartão de uma tarefa só', c.title)
      continue
    }
    if (!w.row('cards', c.id)) {
      w.insert('cards', newCard(c), 'Cartões novos')
      asTask(back, c, b)
      continue
    }
    asTask(back, c, b)
    if (!b) continue
    const set: Cols = {}
    if (c.title !== b.title) set['title'] = c.title
    if (c.description !== b.description) set['description'] = c.description ?? null
    if (c.draft !== b.draft) set['draft'] = c.draft ? 1 : null
    if (c.projectId !== b.projectId) set['epic_id'] = c.projectId ?? null
    if (!!c.urgent !== !!b.urgent) set['priority'] = c.urgent ? 0 : 2
    if (c.position !== b.position) set['position'] = c.position
    if (c.archivedAt !== b.archivedAt) set['archived_at'] = c.archivedAt ?? null
    if (c.askedBy !== b.askedBy) set['owner'] = c.askedBy
    w.update('cards', c.id, set, 'Cartões atualizados')
    const mine = steps.filter((s) => s.cardId === c.id)
    if (c.askedBy !== b.askedBy) for (const s of mine) w.update('tasks', s.id, { owner: c.askedBy }, 'Tarefas atualizadas')
    // A day set on the card itself lands on its first open task.
    const open = mine.filter((s) => !s.doneAt)
    if (c.dueAt !== b.dueAt && mine.every((s) => s.dueAt === stepsBefore.get(s.id)?.dueAt)) {
      if (c.dueAt !== undefined && open[0]) w.update('tasks', open[0].id, { due_at: c.dueAt }, 'Tarefas atualizadas')
      else for (const s of open) if (s.dueAt === b.dueAt) w.update('tasks', s.id, { due_at: null }, 'Tarefas atualizadas')
    }
    // A dependency taken off frees the tasks that waited on that card's.
    const freed = b.after.filter((id) => !c.after.includes(id))
    for (const s of open) {
      const blocker = String(w.row('tasks', s.id)?.['blocked_by'] ?? '')
      if (blocker && freed.includes(stepsBefore.get(blocker)?.cardId ?? '')) w.update('tasks', s.id, { blocked_by: null }, 'Tarefas atualizadas')
    }
  }
  for (const [id, c] of cardsBefore) if (!cards.has(id)) w.left('Cartão apagado no quadro novo (o antigo ficou)', c.title)
}

function hungBack(db: DatabaseSync, notes: FlowNote[], docs: FlowDocRow[], was: { notes: Map<string, FlowNote>; docs: Map<string, FlowDocRow> }, back: Back, loose: Map<string, string>): void {
  const { w } = back
  for (const n of notes) {
    const b = was.notes.get(n.id)
    if (b) {
      if (b.text === n.text) continue
      const table = w.row('card_notes', n.id) ? 'card_notes' : w.row('epic_notes', n.id) ? 'epic_notes' : undefined
      if (table) w.update(table, n.id, { text: n.text }, 'Comentários atualizados')
      else w.left('Comentário criado pela troca e editado depois', n.text.slice(0, 80))
    } else if ('projectId' in n) w.insert('epic_notes', { id: n.id, epic_id: n.projectId, at: n.at, text: n.text, by: n.by }, 'Anotações novas')
    else w.insert('card_notes', { id: n.id, card_id: n.cardId, at: n.at, by: n.by, text: n.text }, 'Comentários novos')
  }
  for (const d of docs) {
    if (was.docs.has(d.id)) continue
    const task = 'projectId' in d ? undefined : (d.stepId ?? loose.get(d.cardId))
    const place: Cols = 'projectId' in d ? { epic_id: d.projectId } : task ? { task_id: task } : { card_id: back.inCard(d.cardId) }
    w.insert('card_docs', { id: d.id, ...place, doc_id: d.docId ?? null, url: d.url ?? null, name: d.name ?? null, added_by: d.by, added_at: d.at }, 'Documentos novos')
  }
  const here = { notes: new Set(notes.map((n) => n.id)), docs: new Set(docs.map((d) => d.id)) }
  for (const [id, n] of was.notes) if (!here.notes.has(id) && (w.row('card_notes', id) || w.row('epic_notes', id))) w.left('Comentário apagado no quadro novo (o antigo ficou)', n.text.slice(0, 80))
  for (const id of was.docs.keys()) if (!here.docs.has(id) && db.prepare('SELECT 1 FROM card_docs WHERE id = ?').get(id)) w.left('Documento tirado no quadro novo (o antigo ficou)', id)
}

export function flowToOld(db: DatabaseSync, now: number): ReverseReport {
  const report: ReverseReport = { at: now, changes: {}, left: [] }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(FLOW_TABLES)
    const since = migratedAt(db)
    if (since === undefined) {
      db.exec('ROLLBACK')
      return { ...report, skipped: true }
    }
    const flow = flowStore(db)
    const w = writer(db, report)
    const data = <T>(table: string): T[] => rowsOf(db, table).map((r) => JSON.parse(String(r['data'])) as T)
    const snapshot = <T extends { id: string }>(kind: string): Map<string, T> =>
      byId((db.prepare('SELECT data FROM flow_before WHERE kind = ?').all(kind) as { data: string }[]).map((r) => JSON.parse(r.data) as T))

    const cards = byId(data<FlowCard>('flow_cards'))
    const steps = data<FlowStep>('flow_steps').sort((a, b) => a.position - b.position)
    const notes = rowsOf(db, 'flow_notes').map((r) => flow.note(String(r['id']))!)
    const docs = rowsOf(db, 'flow_docs').map((r) => flow.doc(String(r['id']))!)
    const was = { notes: snapshot<FlowNote>('note'), docs: snapshot<FlowDocRow>('doc') }
    const cardsBefore = snapshot<FlowCard>('card')

    // A `t-` card stays a loose task while the old board can hold all of it that way: one step, nothing of its own.
    const loose = new Map<string, string>() // card id -> task id
    for (const c of cards.values()) {
      const task = c.id.slice(2)
      if (!c.id.startsWith('t-') || w.row('cards', c.id) || !w.row('tasks', task)) continue
      const mine = steps.filter((s) => s.cardId === c.id)
      const b = cardsBefore.get(c.id)
      const commented = notes.some((n) => 'cardId' in n && n.cardId === c.id && !was.notes.has(n.id))
      if (mine.length === 1 && mine[0]!.id === task && !commented && c.description === b?.description && (c.archivedAt === b?.archivedAt || !!(c.doneAt && mine[0]!.doneAt))) loose.set(c.id, task)
    }

    const worked = new Set(
      data<FlowWork>('flow_works')
        .filter((x) => x.state === 'going' || x.startedAt > since || (x.endedAt ?? 0) > since)
        .map((x) => x.cardId)
    )
    const back: Back = {
      w, now, cards, cardsBefore, steps,
      stepsBefore: snapshot<FlowStep>('step'),
      agents: new Set(rowsOf(db, 'agents').map((r) => String(r['id']))),
      worked,
      inCard: (cardId) => (loose.has(cardId) ? null : cardId)
    }
    const owner = flow.board(BOARD_ID)?.createdBy ?? ''
    projectsBack(flow.projects(BOARD_ID), snapshot<FlowProject>('project'), owner, w)
    cardsBack(back, loose)
    tasksBack(back)
    hungBack(db, notes, docs, was, back, loose)

    const board = flow.board(BOARD_ID)
    if (board && board.version > 1) w.left('Regras do quadro mudadas (etapas, horário, ritmo, acesso)', 'o quadro antigo segue com os ajustes que tinha')
    const extra = flow.boards().filter((b) => b.id !== BOARD_ID)
    for (const b of extra) w.left('Outro quadro criado: os cartões dele foram para o dono que os pediu', b.name)
    const waiting = [...cards.values()].filter((c) => c.stageId !== STAGE.done && c.you && !same(c.you, cardsBefore.get(c.id)?.you)).length
    if (waiting) w.left('Perguntas a pessoas feitas no quadro novo', String(waiting))

    for (const t of TABLES) {
      db.exec(`CREATE TABLE flow_old_${t}_${now} AS SELECT * FROM flow_${t}`)
      db.exec(`DELETE FROM flow_${t}`)
    }
    db.prepare("INSERT INTO flow_meta (key, value) VALUES ('reverted_at', ?)").run(String(now))
    db.exec('COMMIT')
    return report
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

export function reverseReport(r: ReverseReport): string {
  if (r.skipped) return '# Volta\n\nEste banco não tem migração para desfazer. Nada foi mudado.\n'
  const changes = Object.entries(r.changes)
  const out = ['# Relatório da volta para o quadro antigo', '', changes.length ? 'Levado de volta:' : 'Nada tinha mudado: o quadro antigo ficou exatamente como estava.', '']
  out.push(...changes.map(([k, n]) => `- ${k}: ${n}`), '', '## O que não tem lugar no quadro antigo', '')
  out.push(...(r.left.length ? r.left.map((l) => `- ${l.what}: ${l.detail}`) : ['_Nada._']))
  return `${out.join('\n')}\n`
}
