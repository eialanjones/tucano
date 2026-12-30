// From the old board (tasks, cards, epics) to the new one (src/shared/flow/types.ts), in one transaction. The old tables
// are only read. Ids are kept: card = card, step = task, project = epic; a task with no card becomes card `t-<id>` with
// one step. Runs once: the way back is reverse.ts.
import type { DatabaseSync } from 'node:sqlite'
import { namesAgent } from '../../shared/board-work'
import type { FlowBoard, FlowNote, FlowProject } from '../../shared/flow/types'
import { FLOW_TABLES, flowStore } from '../db-flow'
import { BOARD_ID, newBoard, STAGE, STAGE_RANK } from './migrate-board'
import { link } from './migrate-links'
import { buildCard, deferred, isOpen, leadLoad, pickLead, publisherShare, roleKey, units, type CardContext, type Team, type Unit } from './migrate-plan'
import { readOld, rowsOf, type OldBoard } from './migrate-read'
import { events, hung, progressNotes, works, worldOf } from './migrate-rest'
import type { CardFact, MigrateOptions, Report } from './migrate-types'
import { chooseTeam, optionsSaid } from './migrate-team'
import { verify } from './migrate-verify'

export const migratedAt = (db: DatabaseSync): number | undefined => {
  const r = db.prepare("SELECT value FROM flow_meta WHERE key = 'migrated_at'").get() as { value: string } | undefined
  return r && Number(r.value)
}

function emptyReport(now: number): Report {
  return {
    at: now, confere: true, problems: [], counts: [], extra: [], people: {}, admin: '', access: [], reviewers: [], checkers: [], stages: [], admins: [], out: [], leftWork: [], cards: [],
    redistributed: [], staged: [], kept: [], pulledBack: [], links: { after: [], waits: [], left: [], inside: 0, gone: 0, appended: 0 }, publisherHeavy: [], goals: [], odd: []
  }
}

function projectsOf(old: OldBoard, team: Team, report: Report): FlowProject[] {
  return old.epics.map((e) => {
    const lead = e.agentId && team.agents.get(e.agentId)?.active ? e.agentId : undefined
    const odd = (kind: string, detail: string): void => void report.odd.push({ kind, card: e.title, owner: e.owner, detail })
    if (e.bet !== undefined) odd('Aposta do projeto não continua', String(e.bet))
    if (e.priority !== undefined && e.priority !== 2) odd('Prioridade do projeto não continua', `P${e.priority}`)
    if (e.agentId && !lead) odd('Projeto sem responsável', team.agents.get(e.agentId)?.out ? 'o agente dele não tem acesso ao quadro novo' : 'o agente dele não está mais no time')
    return {
      id: e.id,
      boardId: BOARD_ID,
      name: e.title,
      ...(e.why ? { why: e.why } : {}),
      ...(e.doneWhen ? { doneWhen: e.doneWhen } : {}),
      ...(e.outOfScope ? { outOfScope: e.outOfScope } : {}),
      ...(lead ? { lead } : {}),
      milestones: [],
      after: [],
      position: e.position,
      createdAt: e.createdAt,
      ...(e.state === 'done' ? { doneAt: e.doneAt ?? e.createdAt } : {})
    }
  })
}

// Every card gets its lead: first those whose own agents are still on the team, then, with the load known, the work of
// the ones archived, or with no access, goes to a colleague of the same role.
function cards(all: Unit[], c: CardContext): void {
  const { team, report, old } = c
  const load = new Map<string, number>()
  const orphans: { u: Unit; from: string }[] = []
  const build = (u: Unit, pick: ReturnType<typeof pickLead>): void => {
    const d = deferred(u, pick.lead, team)
    if (pick.lead) load.set(pick.lead, (load.get(pick.lead) ?? 0) + leadLoad(u, d))
    buildCard(u, pick, d, c)
    const name = (id: string): string => team.agents.get(id)?.name ?? id
    for (const t of u.tasks) {
      const stage = isOpen(t) ? d.stages.get(t.id) : undefined
      if (stage) report.staged.push({ agent: name(t.agentId!), stage, card: u.out.title, step: t.title, doing: t.state === 'doing' })
      if (d.kept.has(t.id)) report.kept.push({ agent: name(t.agentId!), card: u.out.title, step: t.title })
    }
  }
  for (const u of all) {
    const pick = pickLead(u, team)
    if (pick.orphan) orphans.push({ u, from: pick.orphan })
    else build(u, pick)
  }
  for (const { u, from } of orphans) {
    const role = roleKey(team.agents.get(from)?.role ?? '')
    const to = old.agents
      .filter((a) => a.active && !!role && roleKey(a.role) === role)
      .sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id))[0]
    build(u, to ? { lead: to.id } : {})
    const had = team.agents.get(from)
    report.redistributed.push({ from: had?.out ? `${had.name} (sem acesso)` : (had?.name ?? from), ...(to ? { to: to.name } : {}), title: u.out.title, owner: u.owner })
  }
}

// What on the card waits on a person, as "<id>: what".
function personWait(u: Unit): string | undefined {
  if (u.out.you) return `${u.out.you.who}: ${u.out.you.what}`
  const t = u.tasks.find((x) => isOpen(x) && (x.personId || u.steps.get(x.id)!.wait?.kind === 'person'))
  return t && (t.personId ? `${t.personId}: ${t.title}` : `${u.owner}: Conferir a entrega: ${t.title}`)
}

// Where each open step of an agent with no access went, whoever led the card: no work of theirs moves unsaid.
function workLeft(all: Unit[], team: Team, board: FlowBoard, name: (id: string) => string, report: Report): void {
  const stageName = (id: string): string => board.stages.find((s) => s.id === id)?.name ?? id
  for (const u of all) {
    if (u.out.archivedAt !== undefined) continue
    for (const t of u.tasks) {
      if (!isOpen(t) || !t.agentId || t.personId || !team.agents.get(t.agentId)?.out) continue
      const step = u.steps.get(t.id)!
      // With no lead, a check or a publish is for whoever works there.
      const stage = step.stageId ?? (!u.out.lead && STAGE_RANK[u.out.stageId]! > 0 ? u.out.stageId : undefined)
      const to = step.who ? name(step.who) : stage ? `quem trabalha em ${stageName(stage)}` : u.out.lead ? name(u.out.lead) : undefined
      report.leftWork.push({ from: name(t.agentId), card: u.out.title, step: t.title, owner: u.owner, ...(to ? { to } : {}) })
    }
  }
}

function facts(all: Unit[], team: Team, board: FlowBoard, old: OldBoard, report: Report): void {
  const person = new Map(old.people.map((p) => [p.id, p]))
  const name = (id: string): string => team.agents.get(id)?.name ?? (person.get(id)?.name || id.slice(0, 8))
  for (const p of old.people) report.people[p.id] = p.name || (p.role === 'owner' ? 'Você' : p.id.slice(0, 8))
  for (const u of all) {
    const share = publisherShare(u, team)
    const lead = u.out.lead ?? u.out.maker
    if (share) report.publisherHeavy.push({ title: u.out.title, owner: u.owner, ...share, ...(lead ? { lead: name(lead) } : {}) })
  }
  workLeft(all, team, board, name, report)
  report.cards = all.map((u): CardFact => {
    const open = u.tasks.filter(isOpen)
    const agents = new Map<string, number>()
    for (const t of open) if (t.agentId) agents.set(t.agentId, (agents.get(t.agentId) ?? 0) + 1)
    return {
      id: u.id,
      title: u.out.title,
      owner: u.owner,
      stage: u.out.stageId,
      ...(u.out.lead ? { lead: name(u.out.lead) } : {}),
      open: open.length,
      done: u.tasks.length - open.length,
      urgent: !!u.out.urgent && open.length > 0,
      waiting: open.length > 0 && (u.out.after.length > 0 || open.every((t) => u.steps.get(t.id)!.wait)),
      ...(personWait(u) ? { you: personWait(u)!.replace(/^[^:]+/, (id) => name(id)) } : {}),
      suggestion: !!u.out.suggestedBy,
      archived: u.out.archivedAt !== undefined,
      loose: !u.card,
      agents: [...agents].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ name: name(id), n }))
    }
  })
  for (const u of all) {
    for (const t of u.tasks.filter(isOpen)) {
      const odd = (kind: string): void => void report.odd.push({ kind, card: u.out.title, owner: u.owner, detail: t.title })
      if (t.suggestedBy && u.card) odd('Sugestão ainda não aceita, dentro de um cartão: entrou como passo comum')
      if (!t.agentId && !t.personId) odd('Passo sem agente nem pessoa')
      if (t.autoStart === false) odd('Só começava quando alguém mandasse: o quadro novo não tem essa trava')
      if (/^\s*(?:[[(]?[pt]\d[\])]?\s*[·:–—-]?\s*){0,3}(parada|pause)\s*:/i.test(t.title)) odd('Parada geral: virou um passo comum')
    }
    if (u.out.stageId !== STAGE.done && !u.tasks.length) report.odd.push({ kind: 'Cartão sem nenhuma tarefa: ficou na Fila', card: u.out.title, owner: u.owner, detail: '' })
    if (!u.out.lead && STAGE_RANK[u.out.stageId] === 0 && u.tasks.some((t) => isOpen(t))) report.odd.push({ kind: 'Cartão aberto sem responsável', card: u.out.title, owner: u.owner, detail: '' })
  }
}

export function migrateToFlow(db: DatabaseSync, opts: MigrateOptions, now: number): Report {
  const report = emptyReport(now)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(FLOW_TABLES)
    const before = migratedAt(db)
    if (before !== undefined) {
      db.exec('ROLLBACK')
      return { ...report, skipped: { migratedAt: before } }
    }
    for (const table of ['flow_boards', 'flow_cards', 'flow_steps', 'flow_projects', 'flow_notes', 'flow_docs'])
      if (rowsOf(db, table).length) throw new Error(`O quadro novo já tem dados (${table}): a migração só entra num quadro vazio.`)

    const was = readOld(db)
    const { old, team, checkers, admins, out, from } = chooseTeam(was, opts, report)
    const admin = opts.admin ?? old.people.find((p) => p.role === 'owner' && !p.removed)?.id
    if (!admin) throw new Error('Sem pessoa dona para administrar o quadro.')
    report.admin = admin
    const staying = new Set(old.people.filter((p) => !p.removed).map((p) => p.id))
    const editors = [...new Set(old.tasks.filter(isOpen).flatMap((t) => [t.owner, ...(t.personId ? [t.personId] : [])]))].filter((id) => staying.has(id) && id !== admin).sort()
    const board = newBoard(old, { admin, editors, checkers, admins, out, ...(team.publisher ? { publisher: team.publisher } : {}) }, opts.setup ?? {}, now)
    report.stages = board.stages.filter((s) => !s.done).map((s) => ({ name: s.name, people: s.people.map((id) => team.agents.get(id)?.name ?? id), from: from[s.id] ?? '' }))

    const projects = projectsOf(old, team, report)
    const who = [...old.agents.filter((a) => a.active), ...old.people.filter((p) => !p.removed && p.name)]
    const resolve = (words: string): string | undefined => {
      const found = who.filter((x) => namesAgent(words, x.name))
      return found.length === 1 ? found[0]!.id : undefined
    }
    const all = units(old)
    cards(all, { board, old, team, now, projects: new Set(projects.map((p) => p.id)), report, resolve })
    link(all, report)
    const sessions = works(all, team, worldOf(board, all, team, staying, now), now)
    const { notes, reviewNotes, stopped, folded, docs } = hung(old, all)
    const updates = progressNotes(all, sessions.works)
    const allNotes: FlowNote[] = [...notes, ...reviewNotes, ...stopped, ...updates, ...sessions.summaries]

    const flow = flowStore(db)
    const keep = db.prepare('INSERT INTO flow_before (kind, id, data) VALUES (?, ?, ?)')
    const snapshot = (kind: string, x: { id: string }): void => void keep.run(kind, x.id, JSON.stringify(x))
    flow.saveBoard(board)
    for (const p of projects) (flow.saveProject(p), snapshot('project', p))
    for (const u of all) {
      flow.saveCard(u.out)
      snapshot('card', u.out)
      for (const step of u.steps.values()) (flow.saveStep(step), snapshot('step', step))
    }
    for (const w of sessions.works) (flow.saveWork(w), snapshot('work', w))
    for (const n of allNotes) (flow.saveNote(n), snapshot('note', n))
    for (const d of docs) (flow.saveDoc(d), snapshot('doc', d))
    for (const e of events(all, now)) flow.saveEvent(e)

    report.access = Object.entries(board.access.people).map(([id, role]) => ({ name: old.people.find((p) => p.id === id)?.name || (id === admin ? 'Você' : id.slice(0, 8)), role }))
    report.goals = old.goals
    facts(all, team, board, old, report)
    verify(db, old, { reviewNotes: reviewNotes.length, folded, stopped: stopped.length, updates: updates.length, summaries: sessions.summaries.length, works: sessions.works.length, events: all.length, out }, report)

    if (!report.confere) {
      db.exec('ROLLBACK')
      return report
    }
    const meta = db.prepare('INSERT OR REPLACE INTO flow_meta (key, value) VALUES (?, ?)')
    meta.run('migrated_at', String(now))
    meta.run('board_id', BOARD_ID)
    meta.run('options', optionsSaid(opts))
    db.exec('COMMIT')
    return report
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}
