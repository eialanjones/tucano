// The way back: what was done on the new board since the migration goes to the old tables, under the same ids. Only what
// changed is written, so the rest stays exactly as it was. Nothing is deleted from the old tables: removals are
// reported. The new board's tables are copied aside (flow_old_*) and emptied, for a later migration to start clean.
import type { DatabaseSync } from 'node:sqlite'
import type { FlowBoard, FlowCard, FlowDocRow, FlowNote, FlowProject, FlowStep, FlowWork } from '../../shared/flow/types'
import { FLOW_TABLES, flowStore } from '../db-flow'
import { migratedAt } from './migrate'
import { rowsOf } from './migrate-read'
import { cardsBack, daysBack } from './reverse-cards'
import { same, writer, type Cols, type ReverseReport, type Writer } from './reverse-rows'
import type { Back } from './reverse-state'
import { tasksBack } from './reverse-tasks'

const TABLES = ['boards', 'cards', 'steps', 'works', 'projects', 'notes', 'docs', 'events', 'meta', 'before']

const byId = <T extends { id: string }>(items: T[]): Map<string, T> => new Map(items.map((x) => [x.id, x]))

// What a project has that an old one can't keep, said in full: it is nowhere else after this.
function projectLeft(p: FlowProject, b: FlowProject | undefined, projects: FlowProject[], boards: Map<string, FlowBoard>, w: Writer): void {
  const parts = [
    (p.start !== b?.start || p.end !== b?.end) && `datas ${p.start ?? '?'} → ${p.end ?? '?'}`,
    !same(p.milestones, b?.milestones ?? []) && `marcos: ${p.milestones.map((m) => `${m.name} (${m.date}${m.done ? ', alcançado' : ''})`).join(', ') || 'nenhum'}`,
    !same(p.after, b?.after ?? []) && `depois de: ${p.after.map((id) => projects.find((x) => x.id === id)?.name ?? id).join(', ') || 'nenhum'}`,
    p.categoryId !== b?.categoryId && `categoria: ${boards.get(p.boardId)?.categories.find((c) => c.id === p.categoryId)?.name ?? 'nenhuma'}`
  ].filter(Boolean)
  if (parts.length) w.left('Datas, marcos, ordem ou categoria de projeto', `${p.name}: ${parts.join('; ')}`)
}

// Projects of every board go back: the old side has one list of them.
function projectsBack(projects: FlowProject[], was: Map<string, FlowProject>, boards: Map<string, FlowBoard>, agents: Set<string>, w: Writer): void {
  for (const p of projects) {
    const b = was.get(p.id)
    // An old project is led by an agent or by no one.
    const lead = p.lead && agents.has(p.lead) ? p.lead : null
    if (p.lead && !lead && p.lead !== b?.lead) w.left('Projeto com uma pessoa responsável', p.name)
    projectLeft(p, b, projects, boards, w)
    if (!b || !w.row('epics', p.id)) {
      w.insert('epics', { id: p.id, goal_id: '', owner: boards.get(p.boardId)?.createdBy ?? '', title: p.name, why: p.why ?? null, done_when: p.doneWhen ?? null, out_of_scope: p.outOfScope ?? null, agent_id: lead, position: p.position, state: p.doneAt ? 'done' : 'open', created_at: p.createdAt, done_at: p.doneAt ?? null }, 'Projetos novos')
      continue
    }
    const c: Cols = {}
    if (p.name !== b.name) c['title'] = p.name
    if (p.why !== b.why) c['why'] = p.why ?? null
    if (p.doneWhen !== b.doneWhen) c['done_when'] = p.doneWhen ?? null
    if (p.outOfScope !== b.outOfScope) c['out_of_scope'] = p.outOfScope ?? null
    if (p.lead !== b.lead) c['agent_id'] = lead
    if (p.position !== b.position) c['position'] = p.position
    if (p.doneAt !== b.doneAt) Object.assign(c, { state: p.doneAt ? 'done' : 'open', done_at: p.doneAt ?? null })
    w.update('epics', p.id, c, 'Projetos atualizados')
  }
  const there = new Set(projects.map((p) => p.id))
  for (const [id, p] of was) if (!there.has(id)) w.left('Projeto apagado no quadro novo (o antigo ficou)', p.name)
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
    } else if ('projectId' in n) w.insert('epic_notes', { id: n.id, epic_id: n.projectId, task_id: n.stepId ?? null, at: n.at, text: n.text, by: n.by }, 'Anotações novas')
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

    const boards = byId(data<FlowBoard>('flow_boards'))
    const works = data<FlowWork>('flow_works')
    const worked = new Set(
      works
        .filter((x) => x.state === 'going' || x.startedAt > since || (x.endedAt ?? 0) > since)
        .map((x) => x.cardId)
    )
    const prs = new Map<string, NonNullable<FlowWork['prs']>>()
    for (const x of works) if (x.prs?.length) prs.set(x.cardId, [...(prs.get(x.cardId) ?? []), ...x.prs])
    const agents = new Set(rowsOf(db, 'agents').map((r) => String(r['id'])))
    const back: Back = {
      w, now, cards, cardsBefore, steps, boards, prs, agents,
      stepsBefore: snapshot<FlowStep>('step'),
      worked,
      inCard: (cardId) => (loose.has(cardId) ? null : cardId)
    }
    projectsBack(data<FlowProject>('flow_projects'), snapshot<FlowProject>('project'), boards, agents, w)
    cardsBack(back, loose)
    tasksBack(back)
    daysBack(back)
    hungBack(db, notes, docs, was, back, loose)

    // Who runs it or is kept out has no place there: every agent of the team is on the old board.
    const nameOf = new Map(rowsOf(db, 'agents').map((r) => [String(r['id']), String(r['name'])]))
    const ROLE = { admin: 'administra', edit: 'participa', view: 'só vê', none: 'sem acesso' }
    for (const b of boards.values()) {
      const roles = Object.entries(b.access.agents).map(([id, role]) => `${nameOf.get(id) ?? id}: ${ROLE[role]}`)
      if (roles.length) w.left('Acesso de agentes ao quadro', `${b.name}: ${roles.join('; ')}`)
    }
    const options = (db.prepare("SELECT value FROM flow_meta WHERE key = 'options'").get() as { value: string } | undefined)?.value
    if (options) w.left('Escolhas da troca, para repetir se ela for feita de novo', options)
    if ([...boards.values()].some((b) => b.version > 1)) w.left('Regras do quadro mudadas (etapas, horário, ritmo, acesso)', 'o quadro antigo segue com os ajustes que tinha')
    if (boards.size > 1) w.left('Outros quadros criados: os cartões voltam para quem os pediu', [...boards.values()].slice(1).map((b) => b.name).join(', '))
    // Conversations of the new board have no place on the old one; what they sent up is said, so none is forgotten.
    const had = snapshot<FlowWork>('work')
    const fresh = works.filter((x) => !had.has(x.id)).length
    const sent = works.flatMap((x) => (x.prs ?? []).filter((p) => !had.get(x.id)?.prs?.some((q) => q.repo === p.repo && q.n === p.n)).map((p) => `${p.repo}#${p.n}`))
    if (fresh) w.left('Conversas de trabalho novas', String(fresh))
    if (sent.length) w.left('PRs novos ligados a conversas', `${sent.length}: ${[...new Set(sent)].join(', ')}`)
    for (const e of db.prepare("SELECT card_id, at, data FROM flow_events WHERE what = 'progress' AND at > ? ORDER BY at").all(since) as Record<string, unknown>[]) {
      const said = (JSON.parse(String(e['data'] ?? '{}')) as { text?: string }).text
      if (said) w.left('Andamento escrito no quadro novo', `${cards.get(String(e['card_id']))?.title ?? '?'} (${new Date(Number(e['at'])).toISOString().slice(0, 10)}): ${said.replace(/\s+/g, ' ')}`)
    }
    const waiting = [...cards.values()].filter((c) => c.you && !same(c.you, cardsBefore.get(c.id)?.you)).length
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
