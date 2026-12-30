// Before and after have to match. Read back from the new tables, not from what was about to be written.
import type { DatabaseSync } from 'node:sqlite'
import { rowsOf, type OldBoard } from './migrate-read'
import type { Report } from './migrate-types'

export function verify(db: DatabaseSync, old: OldBoard, made: { reviewNotes: number; folded: number; stopped: number; updates: number; summaries: number; works: number; events: number; out: string[] }, report: Report): void {
  const ids = (table: string): Set<string> => new Set(rowsOf(db, table).map((r) => String(r['id'])))
  const count = (label: string, expected: string[], found: Set<string>): void => {
    const there = expected.filter((id) => found.has(id)).length
    report.counts.push({ label, old: expected.length, new: there })
    if (there !== expected.length) report.problems.push(`${label}: faltam ${expected.length - there}.`)
  }
  const steps = rowsOf(db, 'flow_steps')
  const done = new Set(steps.filter((r) => r['done_at'] != null).map((r) => String(r['id'])))
  const stepIds = new Set(steps.map((r) => String(r['id'])))
  const states = [...new Set(old.tasks.map((t) => t.state ?? 'todo'))].sort()
  const label: Record<string, string> = { todo: 'a fazer', doing: 'fazendo', review: 'em conferência', done: 'feitas' }
  count('Tarefas (cada uma é um passo)', old.tasks.map((t) => t.id), stepIds)
  for (const state of states) {
    const mine = old.tasks.filter((t) => (t.state ?? 'todo') === state)
    // A done task has to be a done step, and an open one an open step.
    const right = new Set(mine.map((t) => t.id).filter((id) => stepIds.has(id) && done.has(id) === (state === 'done')))
    count(`— tarefas ${label[state] ?? state}`, mine.map((t) => t.id), right)
  }
  if (steps.length !== old.tasks.length) report.problems.push(`Sobram passos: ${steps.length} para ${old.tasks.length} tarefas.`)
  const cards = ids('flow_cards')
  const loose = old.tasks.filter((t) => !t.cardId || !old.cards.some((c) => c.id === t.cardId))
  count('Cartões', old.cards.map((c) => c.id), cards)
  count('Tarefas sem cartão (viraram cartão)', loose.map((t) => `t-${t.id}`), cards)
  count('Projetos (antes: épicos)', old.epics.map((e) => e.id), ids('flow_projects'))
  const notes = ids('flow_notes')
  count('Anotações de projeto', old.epicNotes.map((n) => n.id), notes)
  // A note written during a task stays tied to that work.
  const tied = old.epicNotes.filter((n) => n.taskId && stepIds.has(n.taskId))
  const inWork = new Map(rowsOf(db, 'flow_notes').map((r) => [String(r['id']), String(r['step_id'] ?? '')]))
  count('— das quais ligadas à tarefa em que foram escritas', tied.map((n) => n.id), new Set(tied.filter((n) => inWork.get(n.id) === n.taskId).map((n) => n.id)))
  count('Comentários de cartão', old.cardNotes.map((n) => n.id), notes)
  count('Documentos e links', old.cardDocs.map((d) => d.id), ids('flow_docs'))
  // Nothing may hang on a card or project that is not there.
  const lost = db.prepare(
    `SELECT (SELECT count(*) FROM flow_notes WHERE (card_id IS NOT NULL AND card_id NOT IN (SELECT id FROM flow_cards)) OR (project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM flow_projects)))
          + (SELECT count(*) FROM flow_docs WHERE (card_id IS NOT NULL AND card_id NOT IN (SELECT id FROM flow_cards)) OR (project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM flow_projects))) AS n`
  ).get() as { n: number }
  if (Number(lost.n)) report.problems.push(`${lost.n} anotações ou documentos ficaram sem cartão ou projeto.`)
  // Who has no access is left with nothing open.
  const out = new Set(made.out)
  const has = (table: string, open: string, key: string): number => rowsOf(db, table).filter((r) => r[open] == null && r['archived_at'] == null && out.has(String((JSON.parse(String(r['data'])) as Record<string, unknown>)[key]))).length
  const kept = out.size ? has('flow_cards', 'done_at', 'lead') + has('flow_steps', 'done_at', 'who') + rowsOf(db, 'flow_works').filter((r) => (JSON.parse(String(r['data'])) as { state: string }).state !== 'ended' && out.has(String(r['agent_id']))).length : 0
  if (kept) report.problems.push(`${kept} trabalhos abertos ficaram com quem não tem acesso.`)
  report.extra = [
    { label: 'Observações de quem conferiu, que viraram comentários (cartões abertos)', n: made.reviewNotes },
    { label: 'Observações de quem conferiu, guardadas no resultado do passo (cartões terminados)', n: made.folded },
    { label: 'Trabalhos que pararam no meio, que viraram comentários', n: made.stopped },
    { label: 'Últimos andamentos de passos abertos, que viraram comentários', n: made.updates },
    { label: 'Comentários-resumo para o responsável', n: made.summaries },
    { label: 'Conversas de trabalho ligadas a cartões', n: made.works },
    { label: 'Linhas de histórico', n: made.events }
  ]
  report.confere = !report.counts.some((c) => c.old !== c.new) && !report.problems.some((p) => !p.startsWith('Ninguém'))
}
