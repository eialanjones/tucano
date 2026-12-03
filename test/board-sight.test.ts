// The board seen from the agents' side (src/core/board-sight.ts): what ver_quadro reads, the line in the
// context, the tidying card (only its person applies it, item by item, and undoes it) and comecar_tarefa.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreEvent } from '../src/shared/rpc'
import type { Agent, BoardCard as BoardProposal, EngineId, Settings, Task } from '../src/shared/types'
import { applyBoardProposal, boardLine, boardProposalFrom, boardReport, checkBoardUndo, findTask, taskRef, undoBoardProposal } from '../src/core/board-sight'
import { reportProgress, resolveHandIn, returnWork, startWork } from '../src/core/board-work'
import { carriedWork } from '../src/core/goals'
import { decideDelivery, deliverTask, type DeliveryDeps } from '../src/core/delivery'
import { deliverWork } from '../src/core/delivery-tools'
import { QUIET_WORK_MS, quietFor } from '../src/shared/board-work'
import { Db } from '../src/core/db'
import { callTool, fakeEngine } from '../src/core/engines/fake'
import type { Engine, Turn } from '../src/core/engines/types'
import { Gateway } from '../src/core/gateway'
import { Routines } from '../src/core/routines'
import { Runner } from '../src/core/runs'

vi.setConfig({ testTimeout: process.platform === 'win32' ? 60_000 : 30_000 })

const DAY = 86_400_000
const agent = (id: string, handle: string, extra: Partial<Agent> = {}): Agent => ({ id, name: handle[0]!.toUpperCase() + handle.slice(1), handle, role: '', color: 'sky', instructions: '', modelId: 'sonnet', effort: 'low', limit: 1_000_000, used: 0, grants: {}, memory: 'read', computer: false, archived: false, ...extra })

describe('reading the board', () => {
  let db: Db
  let owner: string
  const now = Date.now()
  beforeEach(() => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ad-sight-')), 'test.db'))
    db.saveAgent(agent('a1', 'lia'))
    db.saveAgent(agent('a2', 'theo'))
    owner = db.ownerId()
    const t = (x: Partial<Task> & { id: string; title: string }): void => db.saveTask({ owner, position: 1, createdAt: now - DAY, ...x })
    t({ id: '11111111-aaaa-4000-8000-000000000001', title: 'Velha da Lia', agentId: 'a1', createdAt: now - 11 * DAY, acceptedFrom: 'a2' })
    t({ id: '22222222-aaaa-4000-8000-000000000002', title: 'Do Theo', agentId: 'a2' })
    t({ id: '33333333-aaaa-4000-8000-000000000003', title: 'Fazendo agora', agentId: 'a1', state: 'doing', startedAt: now })
    t({ id: '44444444-aaaa-4000-8000-000000000004', title: 'Ideia', agentId: 'a1', suggestedBy: 'a2' })
    t({ id: '55555555-aaaa-4000-8000-000000000005', title: 'Feita ontem', agentId: 'a1', state: 'done', doneAt: now - DAY })
    t({ id: '66666666-aaaa-4000-8000-000000000006', title: 'Feita há um mês', agentId: 'a1', state: 'done', doneAt: now - 30 * DAY })
  })

  it('lists each column with counts, a reference, who does it, who suggested it and its age; old done ones are left out', () => {
    const { reply } = boardReport(db, owner, db.agent('a1')!, db.agents(), {}, now)
    expect(reply).toContain('A fazer: 2')
    expect(reply).toContain('Fazendo: 1')
    expect(reply).toContain('Sugestões esperando decidir: 1')
    expect(reply).toContain('[11111111] Velha da Lia (faz: Lia, sugerida por Theo, entrou há 11 dias)')
    expect(reply).toContain('Feita ontem')
    expect(reply).not.toContain('Feita há um mês')
    expect(reply.indexOf('Velha da Lia')).toBeLessThan(reply.indexOf('Do Theo')) // waiting longest first
  })

  it('says who on the team is free and can start another task, and why not', () => {
    db.saveAgent(agent('a3', 'roger', { pullsTasks: true }))
    db.saveTask({ owner, position: 1, createdAt: now - DAY, id: '77777777-aaaa-4000-8000-000000000007', title: 'Do Roger', agentId: 'a3' })
    const team = boardReport(db, owner, db.agent('a1')!, db.agents(), { coluna: 'time' }, now, () => new Map([['a1', 'working' as const]])).reply
    expect(team).toContain('- Lia (@lia): trabalhando agora')
    expect(team).toContain('pode começar outra: não, começar sozinho está desligado para ele')
    expect(boardReport(db, owner, db.agent('a1')!, db.agents(), { coluna: 'time' }, now, () => new Map([['a3', 'input' as const]])).reply).toContain('- Roger (@roger): esperando uma resposta · Fazendo: 0 · A fazer: 1 (1 dá pra começar) · pode começar outra: sim, quando terminar o que está fazendo agora')
    expect(team).toContain('- Roger (@roger): livre agora · Fazendo: 0 · A fazer: 1 (1 dá pra começar) · pode começar outra: sim')
    expect(team).toContain('\n  dá pra começar: [77777777] Do Roger')
    expect(team).not.toContain('Velha da Lia') // only the team part
    // Most urgent first; an epic's task is never offered (only the person starts it).
    db.saveTask({ owner, position: 1, createdAt: now, id: '99999999-aaaa-4000-8000-000000000009', title: 'P1 · Urgente', agentId: 'a3' })
    db.saveTask({ owner, position: 1, createdAt: now - 9 * DAY, id: 'aaaaaaaa-aaaa-4000-8000-00000000000a', title: 'P0 · Do épico', agentId: 'a3', epicId: 'e1' })
    const ranked = boardReport(db, owner, db.agent('a1')!, db.agents(), { coluna: 'time' }, now).reply
    expect(ranked).toContain('dá pra começar: [99999999] P1 · Urgente; [77777777] Do Roger')
    expect(ranked).not.toContain('Do épico')
    db.saveTask({ owner, position: 1, createdAt: now - 3 * DAY, id: '88888888-aaaa-4000-8000-000000000008', title: 'Parada', agentId: 'a3', state: 'doing', startedAt: now - 2 * DAY, workMessageId: 'm1', startedBy: 'a3', personOk: true })
    expect(boardReport(db, owner, db.agent('a1')!, db.agents(), {}, now).reply).toContain('pode começar outra: não, antes precisa entregar ou dar notícia de [88888888]')
  })

  it('filters by agent ("eu" is the one asking) and by column; an unknown agent is an error that lists the team', () => {
    expect(boardReport(db, owner, db.agent('a2')!, db.agents(), { de: 'eu', coluna: 'a_fazer' }, now).reply).toContain('Do Theo')
    expect(boardReport(db, owner, db.agent('a2')!, db.agents(), { de: 'eu', coluna: 'a_fazer' }, now).reply).not.toContain('Velha da Lia')
    const bad = boardReport(db, owner, db.agent('a1')!, db.agents(), { de: 'ninguém' }, now)
    expect(bad.error).toBe(true)
    expect(bad.reply).toContain('@lia')
  })

  it('the context line counts the columns and the agent’s own, with the oldest one’s age', () => {
    const line = boardLine(db, owner, db.agent('a1')!, 'Ana', now)!
    expect(line).toContain('2 em A fazer (1 sua, a mais antiga entrou há 11 dias)')
    expect(line).toContain('1 sugestão esperando')
    expect(line).toContain('ver_quadro')
  })

  it('a task is found by its reference or exact title, never by a guess', () => {
    const tasks = db.tasks(owner)
    expect(findTask(tasks, '11111111')?.title).toBe('Velha da Lia')
    expect(findTask(tasks, '[22222222]')?.title).toBe('Do Theo')
    expect(findTask(tasks, 'do theo')?.title).toBe('Do Theo')
    expect(findTask(tasks, 'Theo')).toBeUndefined()
    expect(taskRef({ id: '11111111-aaaa-4000-8000-000000000001' })).toBe('11111111')
  })
})

describe('the tidying card', () => {
  let db: Db
  let owner: string
  let events: CoreEvent[]
  const emit = (e: CoreEvent): void => void events.push(e)
  beforeEach(() => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ad-tidy-')), 'test.db'))
    db.saveAgent(agent('a1', 'lia'))
    owner = db.ownerId()
    events = []
    const t = (x: Partial<Task> & { id: string; title: string }): void => db.saveTask({ owner, position: 1, createdAt: 1, agentId: 'a1', ...x })
    t({ id: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Feita no CRM' })
    t({ id: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'Igual à outra' })
    t({ id: 'cccccccc-0000-4000-8000-000000000003', title: 'A que fica' })
    t({ id: 'dddddddd-0000-4000-8000-000000000004', title: 'Não precisa mais' })
    t({ id: 'eeeeeeee-0000-4000-8000-000000000005', title: 'Depois da repetida', blockedBy: 'bbbbbbbb-0000-4000-8000-000000000002' })
    t({ id: 'ffffffff-0000-4000-8000-000000000006', title: 'De épico', epicId: 'e1' })
  })
  const card = (): BoardProposal =>
    boardProposalFrom(db, owner, {
      itens: [
        { tarefa: 'aaaaaaaa', acao: 'feita', motivo: 'O ticket foi fechado.', prova: 'https://crm/t/1' },
        { tarefa: 'bbbbbbbb', acao: 'repetida', motivo: 'Mesma coisa.', igual_a: 'cccccccc' },
        { tarefa: 'dddddddd', acao: 'sem_sentido', motivo: 'O cliente desistiu.' }
      ]
    }).proposal!

  it('proposing changes nothing; the card names each task with its reason and proof', () => {
    const p = card()
    expect(p.for).toBe(owner)
    expect(p.items.map((i) => i.action)).toEqual(['done', 'duplicate', 'drop'])
    expect(p.items[0]).toMatchObject({ title: 'Feita no CRM', why: 'O ticket foi fechado.', proof: 'https://crm/t/1' })
    expect(p.items[1]).toMatchObject({ keepTitle: 'A que fica' })
    expect(db.tasks(owner)).toHaveLength(6)
  })

  it('refuses the whole card, saying why, for an unknown task, an epic task, no reason or a repeated one without the one that stays', () => {
    const r = boardProposalFrom(db, owner, { itens: [{ tarefa: 'zzzzzzzz', acao: 'feita', motivo: 'x' }, { tarefa: 'ffffffff', acao: 'feita', motivo: 'x' }, { tarefa: 'dddddddd', acao: 'sem_sentido' }, { tarefa: 'bbbbbbbb', acao: 'repetida', motivo: 'x' }] })
    expect(r.proposal).toBeUndefined()
    expect(r.error).toMatch(/não achei/)
    expect(r.error).toMatch(/épico/)
    expect(r.error).toMatch(/falta o motivo/)
    expect(r.error).toMatch(/igual_a/)
  })

  it('only its person applies it; unchecked items stay; done is marked done with the reason, the others leave and free what waited', () => {
    const p = card()
    expect(() => applyBoardProposal(db, emit, p, 'someone-else')).toThrow()
    const r = applyBoardProposal(db, emit, p, owner, ['dddddddd-0000-4000-8000-000000000004'], 1000)
    expect(db.task('aaaaaaaa-0000-4000-8000-000000000001')).toMatchObject({ state: 'done', doneAt: 1000, result: 'O ticket foi fechado.\nhttps://crm/t/1' })
    expect(db.task('bbbbbbbb-0000-4000-8000-000000000002')).toBeUndefined()
    expect(db.task('dddddddd-0000-4000-8000-000000000004')).toBeDefined()
    expect(db.task('eeeeeeee-0000-4000-8000-000000000005')!.blockedBy).toBeUndefined()
    expect(r.patch.skipped).toEqual(['dddddddd-0000-4000-8000-000000000004'])
    expect(events).toContainEqual({ type: 'tasks', for: owner })
  })

  it('undo puts every task back as it was, unless one was touched since', () => {
    const p = card()
    const applied = { ...p, ...applyBoardProposal(db, emit, p, owner, [], 1000).patch }
    undoBoardProposal(db, emit, applied, owner)
    expect(db.tasks(owner)).toHaveLength(6)
    expect(db.task('aaaaaaaa-0000-4000-8000-000000000001')!.state).toBeUndefined()
    expect(db.task('eeeeeeee-0000-4000-8000-000000000005')!.blockedBy).toBe('bbbbbbbb-0000-4000-8000-000000000002')

    const again = { ...card(), ...applyBoardProposal(db, emit, card(), owner, [], 2000).patch }
    db.saveTask({ ...db.task('aaaaaaaa-0000-4000-8000-000000000001')!, state: 'todo' as never, doneAt: undefined })
    expect(() => checkBoardUndo(db, again, owner)).toThrow(/mudou no Quadro/)
  })
})

describe('the tidying card, at the edges', () => {
  let db: Db
  let owner: string
  const emit = (): void => {}
  beforeEach(() => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ad-tidy2-')), 'test.db'))
    owner = db.ownerId()
    const t = (x: Partial<Task> & { id: string; title: string }): void => db.saveTask({ owner, position: 1, createdAt: 1, ...x })
    t({ id: 'a0000000-0000-4000-8000-000000000001', title: 'Bloqueia' })
    t({ id: 'b0000000-0000-4000-8000-000000000002', title: 'Bloqueada', blockedBy: 'a0000000-0000-4000-8000-000000000001' })
    t({ id: 'c0000000-0000-4000-8000-000000000003', title: 'Mesmo nome' })
    t({ id: 'd0000000-0000-4000-8000-000000000004', title: 'Mesmo nome' })
  })

  it('a blocker and the task it blocks on one card come back as they were on undo', () => {
    const p = boardProposalFrom(db, owner, { itens: [{ tarefa: 'a0000000', acao: 'sem_sentido', motivo: 'x' }, { tarefa: 'b0000000', acao: 'sem_sentido', motivo: 'y' }] }).proposal!
    const applied = { ...p, ...applyBoardProposal(db, emit, p, owner).patch }
    undoBoardProposal(db, emit, applied, owner)
    expect(db.task('b0000000-0000-4000-8000-000000000002')!.blockedBy).toBe('a0000000-0000-4000-8000-000000000001')
  })

  it('a repeated one stays when the one that should stay is gone; the card says what was left as it was', () => {
    const p = boardProposalFrom(db, owner, { itens: [{ tarefa: 'c0000000', acao: 'repetida', motivo: 'x', igual_a: 'd0000000' }, { tarefa: 'a0000000', acao: 'feita', motivo: 'z' }] }).proposal!
    db.removeTask('d0000000-0000-4000-8000-000000000004')
    const r = applyBoardProposal(db, emit, p, owner)
    expect(db.task('c0000000-0000-4000-8000-000000000003')).toBeDefined()
    expect(r.patch.missed).toEqual(['c0000000-0000-4000-8000-000000000003'])
  })

  it('passing a task to another agent keeps it on the board with the new agent, and undo gives it back', () => {
    db.saveAgent(agent('r1', 'roger'))
    expect(boardProposalFrom(db, owner, { itens: [{ tarefa: 'a0000000', acao: 'outro_agente', motivo: 'x' }] }).error).toMatch(/para quem passa/)
    expect(boardProposalFrom(db, owner, { itens: [{ tarefa: 'a0000000', acao: 'outro_agente', motivo: 'x', para: '@ninguem' }] }).error).toMatch(/@roger/)
    // The task a repeated one points to may be passed on: it stays.
    const p = boardProposalFrom(db, owner, { itens: [{ tarefa: 'c0000000', acao: 'repetida', motivo: 'x', igual_a: 'd0000000' }, { tarefa: 'd0000000', acao: 'outro_agente', motivo: 'no CRM é do Roger', para: '@roger' }] }).proposal!
    expect(p.items[1]).toMatchObject({ action: 'reassign', toAgentId: 'r1', toAgentName: agent('r1', 'roger').name })
    const applied = { ...p, ...applyBoardProposal(db, emit, p, owner).patch }
    expect(db.task('d0000000-0000-4000-8000-000000000004')!.agentId).toBe('r1')
    expect(db.task('c0000000-0000-4000-8000-000000000003')).toBeUndefined()
    undoBoardProposal(db, emit, applied, owner)
    expect(db.task('d0000000-0000-4000-8000-000000000004')!.agentId).toBeUndefined()
    expect(db.task('c0000000-0000-4000-8000-000000000003')).toBeDefined()
    expect(boardProposalFrom(db, owner, { itens: [{ tarefa: 'a0000000', acao: 'outro_agente', motivo: 'x', para: 'roger' }] }).proposal).toBeDefined()
    db.saveTask({ ...db.task('a0000000-0000-4000-8000-000000000001')!, agentId: 'r1' })
    expect(boardProposalFrom(db, owner, { itens: [{ tarefa: 'a0000000', acao: 'outro_agente', motivo: 'x', para: 'roger' }] }).error).toMatch(/já é/)
  })

  it('a title two tasks share is called ambiguous, not missing', () => {
    expect(boardProposalFrom(db, owner, { itens: [{ tarefa: 'Mesmo nome', acao: 'sem_sentido', motivo: 'x' }] }).error).toMatch(/mais de uma tarefa/)
  })
})

describe('an agent starting its own task', () => {
  let db: Db
  let owner: string
  const emit = (): void => {}
  beforeEach(() => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ad-pull-')), 'test.db'))
    db.saveAgent(agent('a1', 'lia', { pullsTasks: true }))
    db.saveAgent(agent('a2', 'theo'))
    owner = db.ownerId()
    db.saveTask({ id: '10000000-0000-4000-8000-000000000001', owner, title: 'Minha', notes: 'o de março', position: 1, createdAt: 1, agentId: 'a1' })
    db.saveTask({ id: '20000000-0000-4000-8000-000000000002', owner, title: 'Do Theo', position: 2, createdAt: 1, agentId: 'a2' })
    db.saveTask({ id: '30000000-0000-4000-8000-000000000003', owner, title: 'Espera', position: 3, createdAt: 1, agentId: 'a1', blockedBy: '20000000-0000-4000-8000-000000000002' })
  })

  const ID = '10000000-0000-4000-8000-000000000001'
  const deps = (): DeliveryDeps => ({ db, emit, routines: { save: () => undefined, remove: () => undefined } as never, send: vi.fn() })
  const run = { conversationId: 'd1', messageId: 'm1' }

  it('keeps its own task in doing, tied to its reply, and gets what to do; not another agent’s, nor one that waits, nor with the switch off', () => {
    const r = startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    expect(r.error).toBeFalsy()
    expect(r.reply).toContain('o de março')
    expect(db.task(ID)).toMatchObject({ state: 'doing', workMessageId: 'm1', startedBy: 'a1', personOk: true })
    expect(startWork(db, emit, db.agent('a1')!, owner, { tarefa: '20000000' }, 'm1').error).toBe(true)
    expect(startWork(db, emit, db.agent('a1')!, owner, { tarefa: '30000000' }, 'm1').reply).toMatch(/espera/)
    expect(startWork(db, emit, db.agent('a2')!, owner, { tarefa: '20000000' }, 'm2').error).toBe(true)
    const { pullsTasks: _off, ...a1 } = db.agent('a1')!
    db.saveAgent(a1)
    expect(startWork(db, emit, db.agent('a1')!, owner, { tarefa: '30000000' }, 'm3').error).toBe(true)
  })

  it('handing in sends it to the person’s ok; accepting closes it, asking for changes puts it back in doing', () => {
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    const found = resolveHandIn(db, owner, db.agent('a1')!, {}, undefined)
    expect(found.task?.id).toBe(ID)
    const out = deliverWork(deps(), found.task, db.agent('a1')!, { resultado: 'Pronto: PR 12.' }, [], run)
    expect(out.error).toBeFalsy()
    expect(db.task(ID)).toMatchObject({ state: 'review', reviewStage: 'person' })
    decideDelivery(deps(), { taskId: ID, decision: 'accepted' }, owner)
    expect(db.task(ID)).toMatchObject({ state: 'done', acceptedBy: owner })
    db.saveTask({ ...db.task(ID)!, state: 'review', reviewStage: 'person', doneAt: undefined })
    decideDelivery(deps(), { taskId: ID, decision: 'adjust', note: 'Falta o teste.' }, owner)
    expect(db.task(ID)).toMatchObject({ state: 'doing', reviewNote: 'Falta o teste.' })
  })

  it('hand-in finds the task by reference when the agent holds several, and lists them when it does not say which', () => {
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    db.saveTask({ id: '40000000-0000-4000-8000-000000000004', owner, title: 'Outra', position: 4, createdAt: 1, agentId: 'a1', state: 'doing', workMessageId: 'm9', startedBy: 'a1', startedAt: Date.now() })
    expect(resolveHandIn(db, owner, db.agent('a1')!, {}, undefined).error).toContain('[40000000]')
    expect(resolveHandIn(db, owner, db.agent('a1')!, { tarefa: '40000000' }, undefined).task?.title).toBe('Outra')
  })

  it('andamento saves where it stopped; waiting on someone means it is not quiet', () => {
    const now = Date.now()
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1', now - 2 * QUIET_WORK_MS)
    // two days with no news: it is quiet, and a new start is refused
    db.saveTask({ id: '50000000-0000-4000-8000-000000000005', owner, title: 'Nova', position: 5, createdAt: 1, agentId: 'a1' })
    expect(startWork(db, emit, db.agent('a1')!, owner, { tarefa: '50000000' }, 'm2', now).reply).toContain('entregue "Minha"')
    expect(boardLine(db, owner, db.agent('a1')!, 'Ana', now)).toContain('sem notícia')
    expect(boardReport(db, owner, db.agent('a1')!, db.agents(), {}, now).reply).toContain('SEM NOTÍCIA')
    const r = reportProgress(db, emit, db.agent('a1')!, owner, { tarefa: '10000000', onde_parou: 'Mandei o rascunho.', esperando: 'a Bia revisar' }, now)
    expect(r.error).toBeFalsy()
    expect(db.task(ID)?.progress).toMatchObject({ text: 'Mandei o rascunho.', waitingOn: 'a Bia revisar', at: now })
    expect(startWork(db, emit, db.agent('a1')!, owner, { tarefa: '50000000' }, 'm2', now).error).toBeFalsy()
    expect(reportProgress(db, emit, db.agent('a2')!, owner, { tarefa: '10000000', onde_parou: 'x' }, now).error).toBe(true) // not its task
  })

  it('the person puts it back in A fazer; an epic task is not returned this way', () => {
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    returnWork(db, emit, ID, owner)
    const back = db.task(ID)!
    expect(back.state ?? 'todo').toBe('todo')
    expect(back.workMessageId).toBeUndefined()
    expect(back.startedBy).toBeUndefined()
    expect(() => returnWork(db, emit, ID, owner)).toThrow()
  })

  it('the person counting the work as delivered uses the agent’s reply that opened it (the root itself)', () => {
    db.createConversation({ id: 'd1', kind: 'dm', name: 'a1', members: ['a1'] })
    db.saveMessage({ id: 'm1', conversationId: 'd1', author: { kind: 'agent', id: 'a1' }, text: 'Feito, está no PR 7.', at: Date.now(), run: { status: 'done', steps: [], depth: 1 } })
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    deliverTask(deps(), ID, owner)
    expect(db.task(ID)).toMatchObject({ state: 'review', reviewStage: 'person' })
    expect(db.task(ID)?.delivery?.text).toContain('PR 7')
  })

  it('hand-in and andamento only count the agent’s own started tasks; an epic task is neither handed in nor annotated from outside its thread', () => {
    const EPIC = '60000000-0000-4000-8000-000000000006'
    db.saveTask({ id: EPIC, owner, title: 'Do épico', position: 6, createdAt: 1, agentId: 'a1', epicId: 'e1', state: 'doing', workMessageId: 'm9', startedAt: Date.now() })
    expect(resolveHandIn(db, owner, db.agent('a1')!, {}, undefined).error).toBeTruthy()
    expect(resolveHandIn(db, owner, db.agent('a1')!, { tarefa: '60000000' }, undefined).error).toBeTruthy()
    expect(reportProgress(db, emit, db.agent('a1')!, owner, { tarefa: '60000000', onde_parou: 'x' }).error).toBe(true)
  })

  it('editing a started task keeps who started it and its progress', () => {
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1')
    reportProgress(db, emit, db.agent('a1')!, owner, { tarefa: '10000000', onde_parou: 'Rascunho pronto.' })
    expect(carriedWork(db.task(ID), 'doing')).toMatchObject({ startedBy: 'a1', progress: { text: 'Rascunho pronto.' } })
  })

  it('sent back for changes, a started task is not quiet at once', () => {
    startWork(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' }, 'm1', Date.now() - 2 * QUIET_WORK_MS)
    db.saveTask({ ...db.task(ID)!, state: 'review', reviewStage: 'person', delivery: { text: 'Pronto.', artifactIds: [], at: Date.now() } })
    decideDelivery(deps(), { taskId: ID, decision: 'adjust', note: 'Falta o teste.\nE a revisão.' }, owner)
    const back = db.task(ID)!
    expect(back.progress?.text).toBe('Voltou com pedido de ajuste: Falta o teste.')
    expect(quietFor(back, Date.now() + 60 * 60 * 1000)).toBeUndefined()
  })

  it('returnWork refuses an epic task, even one in doing with its agent', () => {
    const EPIC = '70000000-0000-4000-8000-000000000007'
    db.saveTask({ id: EPIC, owner, title: 'Do épico', position: 7, createdAt: 1, agentId: 'a1', epicId: 'e1', state: 'doing', workMessageId: 'm9', startedAt: Date.now() })
    expect(() => returnWork(db, emit, EPIC, owner)).toThrow()
  })
})

describe('which turns get the board tools', () => {
  const ready = { installed: true, loggedIn: true }
  const settings: Settings = { workspaceName: 'Edu', context: '', engines: { claude: ready, codex: ready, opencode: ready, pi: ready, antigravity: ready, cursor: ready, grok: ready, cline: ready, hermes: ready, endpoint: ready }, routerModel: 'haiku', memoryModel: 'haiku', memoryLearning: 'approve', defaultLimit: 1000, approvalTtlHours: 24, theme: 'system', language: 'pt' }
  let db: Db
  let gateway: Gateway
  let runner: Runner
  let turns: Turn[]
  let results: { isError?: boolean; content: { text: string }[] }[]
  let todo: { name: string; args: Record<string, unknown> }[]

  beforeEach(async () => {
    db = new Db(join(mkdtempSync(join(tmpdir(), 'ad-sight-run-')), 'test.db'))
    db.saveAgent(agent('a1', 'lia'))
    db.createConversation({ id: 'd1', kind: 'dm', name: 'a1', members: ['a1'] })
    db.saveTask({ id: '90000000-0000-4000-8000-000000000009', owner: db.ownerId(), title: 'Revisar o contrato', position: 1, createdAt: Date.now() - 3 * DAY, agentId: 'a1' })
    turns = []
    results = []
    todo = []
    const base = fakeEngine('claude', { delayMs: 1 })
    const claude: Engine = {
      id: 'claude',
      async *run(t) {
        turns.push(t)
        if (t.mcpUrl) for (const c of todo.splice(0)) results.push((await callTool(t.mcpUrl, c.name, c.args)) as never)
        yield* base.run(t)
      }
    }
    const engines = Object.fromEntries((['codex', 'opencode', 'pi', 'antigravity', 'cursor', 'grok', 'cline', 'hermes', 'endpoint'] as EngineId[]).map((e) => [e, fakeEngine(e)])) as Record<EngineId, Engine>
    gateway = new Gateway()
    await gateway.start()
    const emit = (): void => {}
    const routines = new Routines({ db, runner: { runRoutine: (r, when) => runner.runRoutine(r, when) }, emit })
    runner = new Runner({ db, engines: { ...engines, claude }, settings: async () => settings, emit, workDir: mkdtempSync(join(tmpdir(), 'ad-w-')), gateway, routines })
  })
  afterEach(async () => {
    await gateway.stop()
  })

  it('in its person’s DM the agent reads the board, sees the line in its context, and may leave a card', async () => {
    todo.push({ name: 'ver_quadro', args: {} }, { name: 'arrumar_quadro', args: { itens: [{ tarefa: '90000000', acao: 'feita', motivo: 'Já revisado.' }] } })
    await runner.send('d1', 'o que tem no quadro?')
    await runner.idle()
    expect(results[0]!.isError).toBeFalsy()
    expect(results[0]!.content[0]!.text).toContain('[90000000] Revisar o contrato')
    expect(results[1]!.isError).toBeFalsy()
    expect(turns.map((t) => t.prompt).join('\n')).toContain('1 em A fazer (1 sua')
    const reply = db.messages().find((m) => m.author.kind === 'agent')!
    expect(reply.run?.proposals?.[0]).toMatchObject({ kind: 'board', for: db.ownerId() })
    expect(db.tasks(db.ownerId())).toHaveLength(1) // a card changes nothing
  })

  it('comecar_tarefa is only offered to an agent with the switch on', async () => {
    todo.push({ name: 'comecar_tarefa', args: { tarefa: '90000000' } })
    await runner.send('d1', 'comece')
    await runner.idle()
    expect(results[0]!.isError).toBe(true)
    expect(db.task('90000000-0000-4000-8000-000000000009')?.state).toBeUndefined()
    db.saveAgent({ ...db.agent('a1')!, pullsTasks: true })
    todo.push({ name: 'comecar_tarefa', args: { tarefa: '90000000' } })
    await runner.send('d1', 'comece')
    await runner.idle()
    expect(results[1]!.isError).toBeFalsy()
    expect(db.task('90000000-0000-4000-8000-000000000009')).toMatchObject({ state: 'doing', startedBy: 'a1' })
  })

  it('in a channel another person reads, the board stays out of the reply', async () => {
    db.addPerson({ id: 'p2', name: 'Bia', role: 'member', about: '' } as never)
    db.createConversation({ id: 'c1', kind: 'channel', name: 'geral', members: ['a1'] })
    todo.push({ name: 'ver_quadro', args: {} })
    await runner.send('c1', '@lia o que tem no quadro?')
    await runner.idle()
    expect(turns.map((t) => t.prompt).join('\n')).not.toContain('em A fazer')
    expect(results[0]?.isError ?? true).toBe(true)
  })
})
