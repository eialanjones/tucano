// The board seen from the agents' side (src/core/board-sight.ts): what ver_quadro reads, the line in the
// context, the tidying card (only its person applies it, item by item, and undoes it) and comecar_tarefa.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreEvent } from '../src/shared/rpc'
import type { Agent, BoardCard as BoardProposal, EngineId, Settings, Task } from '../src/shared/types'
import { applyBoardProposal, boardLine, boardProposalFrom, boardReport, checkBoardUndo, findTask, pullTask, taskRef, undoBoardProposal } from '../src/core/board-sight'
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

  it('takes its own task off the board and gets what to do; not another agent’s, nor one that waits, nor with the switch off', () => {
    const r = pullTask(db, emit, db.agent('a1')!, owner, { tarefa: '10000000' })
    expect(r.error).toBeFalsy()
    expect(r.reply).toContain('o de março')
    expect(db.task('10000000-0000-4000-8000-000000000001')).toBeUndefined()
    expect(pullTask(db, emit, db.agent('a1')!, owner, { tarefa: '20000000' }).error).toBe(true)
    expect(pullTask(db, emit, db.agent('a1')!, owner, { tarefa: '30000000' }).reply).toMatch(/espera/)
    expect(pullTask(db, emit, db.agent('a2')!, owner, { tarefa: '20000000' }).error).toBe(true)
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
    expect(db.tasks(db.ownerId())).toHaveLength(1)
    db.saveAgent({ ...db.agent('a1')!, pullsTasks: true })
    todo.push({ name: 'comecar_tarefa', args: { tarefa: '90000000' } })
    await runner.send('d1', 'comece')
    await runner.idle()
    expect(results[1]!.isError).toBeFalsy()
    expect(db.tasks(db.ownerId())).toHaveLength(0)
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
