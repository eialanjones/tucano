// The agents' tools for the roadmap (`projeto`) and the board's rules (`configurar_quadro`). Everything is said by name
// and turned into ids here. One action per call; an argument the action doesn't read is refused.
import { UserError } from '../../shared/errors'
import type { FieldKind, FlowBoard, FlowProject, FlowRole, FlowStage } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam, type Rhythm } from '../../shared/types'
import type { ToolDef } from '../gateway'
import { denied } from './ops-base'
import { addStage, editBoard, editStage, pauseStage, removeCategory, removeField, removeStage, removeType, reorderStages, resumeStage, sameName, saveCategory, saveField, saveType, setAccess, setPace, type AccessPatch, type BoardResult, type StagePatch } from './ops-board'
import { addProjectNote, createProject, editProject, finishProject, removeMilestone, saveMilestone, setProjectAfter, type ProjectFields, type ProjectResult } from './ops-project'
import { boardFor, boardsFor, boolArg, fail, needText, objectArg, onlyArgs, runTool, textArg, textList, workerFor, worldOf, type ToolCtx, type ToolReply } from './tools-base'
import { openToReaders, roleOf, type FlowDeps } from './world'
import { FIELD_WORDS, some } from './words-board'
import { projectBrief } from './words-project'
import { fence, nameOf, one, sightOf } from './words-sight'

type Args = Record<string, unknown>
type Did = <T extends BoardResult | ProjectResult>(r: T) => T

// ---------- names ----------

const maySee = (ctx: ToolCtx, board: FlowBoard): boolean => sightOf(ctx.deps.db, ctx.actor, worldOf(ctx, board)).board
const listed = (show: boolean, names: string[]): string => (!show ? L('core.flow.tools.notListed') : names.map((n) => one(n, 60)).join(', ') || L('core.flow.words.noOne'))

function byName<T extends { id: string; name: string }>(all: T[], value: string, what: string, show: boolean): T {
  const hits = all.filter((x) => x.id === value || sameName(x.name, value))
  if (hits.length === 1) return hits[0]!
  if (hits.length) return fail(L('core.flow.board.severalNamed', { what, name: one(value, 60) }))
  const names = listed(show, all.map((x) => x.name))
  // Project names are anyone's who edits: listed as data.
  return fail(L('core.flow.tools.noSuch', { what, value: one(value, 60), names: what === 'projeto' && show && all.length ? fence([names]) : names }))
}

const numberArg = (args: Args, key: string): number | undefined => {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : fail(L('core.flow.board.wantsNumber', { arg: key }))
}
const word = <T>(said: string, words: Record<string, T>, key: string): T => {
  const found = Object.entries(words).find(([w]) => sameName(w, said))
  return found ? found[1] : fail(L('core.flow.board.wantsOneOf', { arg: key, options: Object.keys(words).join(', ') }))
}

// ---------- projeto ----------

const PROJECT_SHARED = ['nome', 'categoria', 'responsavel', 'inicio', 'fim', 'porque', 'pronto_quando', 'fora']
const PROJECT_ARGS: Record<string, string[]> = {
  ver: ['projeto'],
  criar: [...PROJECT_SHARED, 'depois_de'],
  editar: ['projeto', ...PROJECT_SHARED],
  marco: ['projeto', 'marco', 'data', 'feito'],
  tirar_marco: ['projeto', 'marco'],
  depois: ['projeto', 'depois_de', 'tirar'],
  concluir: ['projeto'],
  reabrir: ['projeto'],
  nota: ['projeto', 'texto']
}

// The project named, on the board said or on any this actor uses.
function projectFor(ctx: ToolCtx, args: Args): { board: FlowBoard; project: FlowProject } {
  const said = needText(args, 'projeto')
  const boards = textArg(args, 'quadro') ? [boardFor(ctx, args['quadro'])] : boardsFor(ctx)
  const all = boards.flatMap((board) => ctx.deps.db.flow.projects(board.id).map((project) => ({ id: project.id, name: project.name, board, project })))
  return byName(all, said, 'projeto', boards.every((b) => maySee(ctx, b)))
}

function projectFields(ctx: ToolCtx, board: FlowBoard, args: Args): ProjectFields & { start?: string | null; end?: string | null } {
  const out: ProjectFields & { start?: string | null; end?: string | null } = {}
  const given = (key: string): string | null | undefined => (args[key] === null ? null : textArg(args, key))
  const set = (key: keyof typeof out, v: string | null | undefined): void => {
    if (v !== undefined) Object.assign(out, { [key]: v })
  }
  set('name', textArg(args, 'nome'))
  set('start', given('inicio'))
  set('end', given('fim'))
  set('why', given('porque'))
  set('doneWhen', given('pronto_quando'))
  set('outOfScope', given('fora'))
  const category = given('categoria')
  set('categoryId', category && byName(board.categories, category, 'categoria', maySee(ctx, board)).id)
  const lead = given('responsavel')
  set('lead', lead && workerFor(ctx, board, lead))
  return out
}

// The dates and milestones as they stand, and what else moved.
function projectWords(ctx: ToolCtx, board: FlowBoard, r: ProjectResult): string {
  const p = r.project!
  if (!maySee(ctx, board)) return [L('core.flow.project.saved'), r.moved ? L('core.flow.project.startsAfter') : '', r.pushed ? L('core.flow.project.pushedSome', { n: r.pushed.length }) : ''].filter(Boolean).join(' ')
  const when = (x: FlowProject): string => `${x.start ?? '?'} → ${x.end ?? '?'}`
  return [
    L('core.flow.project.stands', { name: one(p.name, 80), dates: when(p) }),
    p.doneAt ? L('core.flow.project.isDone') : '',
    p.milestones.length ? L('core.flow.project.milestones', { list: p.milestones.map((m) => `${one(m.name, 60)} (${m.date}${m.done ? ' ✓' : ''})`).join(', ') }) : '',
    r.moved ? L('core.flow.project.startsAfter') : '',
    r.pushed ? L('core.flow.project.pushed', { list: r.pushed.map((x) => `${one(x.name, 60)} (${when(x)})`).join(', ') }) : ''
  ].filter(Boolean).join('\n')
}

function projectAct(ctx: ToolCtx, deps: FlowDeps, did: Did, action: string, args: Args): string {
  const { actor, now } = ctx
  if (action === 'criar') {
    const board = boardFor(ctx, args['quadro'])
    const after = textList(args, 'depois_de')?.map((n) => byName(deps.db.flow.projects(board.id), n, 'projeto', maySee(ctx, board)).id)
    return projectWords(ctx, board, did(createProject(deps, actor, { ...projectFields(ctx, board, args), boardId: board.id, name: needText(args, 'nome'), after }, now)))
  }
  const { board, project } = projectFor(ctx, args)
  if (action === 'ver') return maySee(ctx, board) ? projectBrief(deps.db, actor, worldOf(ctx, board), project, ctx.docs) : L('core.flow.words.hiddenFromReaders')
  const projectId = project.id
  const say = (r: ProjectResult): string => projectWords(ctx, board, did(r))
  if (action === 'editar') return say(editProject(deps, actor, { ...projectFields(ctx, board, args), projectId }, now))
  if (action === 'concluir' || action === 'reabrir') {
    const open = deps.db.flow.cardsOfProject(projectId).filter((c) => !c.archivedAt && !board.stages.find((s) => s.id === c.stageId)?.done).length
    const reply = say(finishProject(deps, actor, { projectId, done: action === 'concluir' }, now))
    return action === 'concluir' && open ? `${reply}\n${L('core.flow.project.cardsStillOpen', { n: open })}` : reply
  }
  if (action === 'nota') return say({ ...addProjectNote(deps, actor, { projectId, text: needText(args, 'texto') }, now), project })
  if (action === 'depois') {
    const before = byName(deps.db.flow.projects(board.id), needText(args, 'depois_de'), 'projeto', maySee(ctx, board))
    return say(setProjectAfter(deps, actor, { projectId, afterId: before.id, linked: !boolArg(args, 'tirar') }, now))
  }
  const name = needText(args, 'marco')
  const had = project.milestones.find((m) => sameName(m.name, name) || m.id === name)
  if (action === 'tirar_marco') {
    const m = byName(project.milestones, name, 'marco', maySee(ctx, board))
    return say(removeMilestone(deps, actor, { projectId, milestoneId: m.id }, now))
  }
  return say(saveMilestone(deps, actor, { projectId, milestoneId: had?.id, name: had ? undefined : name, date: textArg(args, 'data'), done: boolArg(args, 'feito') }, now))
}

// ---------- configurar_quadro ----------

const STAGE_ARGS = ['nome', 'cor', 'entrada', 'pessoas', 'regras', 'saida', 'pede', 'precisa_ok', 'atribui', 'outra_pessoa', 'limite', 'segura', 'por_agente']
const BOARD_ARGS: Record<string, string[]> = {
  quadro: ['nome', 'icone', 'regras', 'varios'],
  criar_etapa: ['antes_de', ...STAGE_ARGS],
  editar_etapa: ['etapa', ...STAGE_ARGS],
  tirar_etapa: ['etapa', 'para'],
  ordem: ['etapas'],
  pausar: ['etapa', 'ate'],
  retomar: ['etapa'],
  tipo: ['tipo', 'nome', 'dica'],
  tirar_tipo: ['tipo'],
  categoria: ['categoria', 'nome', 'cor'],
  tirar_categoria: ['categoria'],
  campo: ['campo', 'nome', 'formato', 'opcoes', 'renomear', 'dica', 'mostrar'],
  tirar_campo: ['campo'],
  acesso: ['quem', 'papel', 'demais_agentes', 'demais_pessoas'],
  ritmo: ['ritmo', 'ate']
}
const KINDS = Object.fromEntries(Object.entries(FIELD_WORDS).map(([kind, said]) => [said, kind as FieldKind]))
const ROLES: Record<string, FlowRole | null> = { administra: 'admin', edita: 'edit', ve: 'view', nenhum: 'none', padrao: null }
const BASES = { edita: 'edit', ve: 'view', nenhum: 'none' } as const
const RHYTHMS: Record<string, Rhythm> = { parado: 'stop', normal: 'normal', rapido: 'fast' }

// Noon, so the day reads the same in most time zones.
function until(args: Args): number | null {
  const s = textArg(args, 'ate')?.trim()
  if (!s) return null
  const at = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T12:00:00Z`) : NaN
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(s) ? at : fail(L('core.flow.tools.wantsDay', { arg: 'ate' }))
}

const stageFor = (ctx: ToolCtx, board: FlowBoard, value: string): FlowStage => byName(board.stages, value, 'etapa', maySee(ctx, board))

function stagePatch(ctx: ToolCtx, board: FlowBoard, args: Args): StagePatch {
  const out: StagePatch = {}
  const set = <K extends keyof StagePatch>(key: K, v: StagePatch[K] | undefined): void => {
    if (v !== undefined) out[key] = v
  }
  set('name', textArg(args, 'nome'))
  set('color', textArg(args, 'cor'))
  set('start', boolArg(args, 'entrada'))
  set('people', textList(args, 'pessoas')?.map((p) => workerFor(ctx, board, p)))
  set('guide', textArg(args, 'regras'))
  set('exit', textArg(args, 'saida'))
  set('need', textList(args, 'pede')?.map((f) => byName(board.fields, f, 'campo', maySee(ctx, board)).id))
  set('ok', boolArg(args, 'precisa_ok'))
  set('assign', boolArg(args, 'atribui'))
  set('other', boolArg(args, 'outra_pessoa'))
  set('limit', numberArg(args, 'limite'))
  set('hold', boolArg(args, 'segura'))
  set('each', numberArg(args, 'por_agente'))
  return out
}

function accessPatch(ctx: ToolCtx, board: FlowBoard, args: Args): AccessPatch {
  const { db } = ctx.deps
  const out: AccessPatch = {}
  const agents = textArg(args, 'demais_agentes')
  if (agents) out.agentBase = word<'edit' | 'view' | 'none'>(agents, BASES, 'demais_agentes')
  const base = textArg(args, 'demais_pessoas')
  if (base) out.base = word<'edit' | 'view' | 'none'>(base, BASES, 'demais_pessoas')
  const who = textArg(args, 'quem')
  if (who) {
    const said = who.replace(/^\s*@/, '')
    const team = db.agents().filter(isTeam).map((a) => ({ id: a.id, name: a.name, handle: a.handle, agent: true }))
    const people = db.people().map((p) => ({ id: p.id, name: p.name, handle: '', agent: false }))
    const everyone = [...team, ...people]
    const byHandle = everyone.find((x) => x.handle && sameName(x.handle, said))
    const hit = byHandle ?? byName(everyone, said, 'quem', maySee(ctx, board))
    const role = word(needText(args, 'papel'), ROLES, 'papel')
    if (hit.agent) out.agents = { [hit.id]: role }
    else out.people = { [hit.id]: role }
  } else if (args['papel'] !== undefined) fail(L('core.flow.tools.missing', { arg: 'quem' }))
  if (!Object.keys(out).length) fail(L('core.flow.tools.missing', { arg: 'quem' }))
  return out
}

// Options that change names, old to new.
function renames(args: Args): Record<string, string> | undefined {
  if (args['renomear'] === undefined || args['renomear'] === null) return undefined
  const said = objectArg(args['renomear'], 'renomear')
  return Object.fromEntries(Object.keys(said).map((k) => [k, needText(said, k)]))
}

function rulesAct(ctx: ToolCtx, deps: FlowDeps, board: FlowBoard, action: string, args: Args): BoardResult {
  const { actor, now } = ctx
  const boardId = board.id
  const see = maySee(ctx, board)
  // The one there is by that name, or a new one with it.
  const existing = <T extends { id: string; name: string }>(key: string, all: T[]): string | undefined => {
    const said = textArg(args, key)
    return said ? byName(all, said, key, see).id : undefined
  }
  const must = <T extends { id: string; name: string }>(key: string, all: T[]): string => byName(all, needText(args, key), key, see).id
  if (action === 'quadro') {
    const icon = textArg(args, 'icone')
    return editBoard(deps, actor, { boardId, name: textArg(args, 'nome'), ...(icon ? { icon: { k: 'emoji' as const, v: icon } } : {}), guide: textArg(args, 'regras'), multi: boolArg(args, 'varios') }, now)
  }
  if (action === 'criar_etapa') {
    const before = textArg(args, 'antes_de')
    return addStage(deps, actor, { ...stagePatch(ctx, board, args), boardId, name: needText(args, 'nome'), before: before ? stageFor(ctx, board, before).id : undefined }, now)
  }
  if (action === 'ordem') return reorderStages(deps, actor, { boardId, stageIds: (textList(args, 'etapas') ?? fail(L('core.flow.tools.missing', { arg: 'etapas' }))).map((s) => stageFor(ctx, board, s).id) }, now)
  if (['editar_etapa', 'tirar_etapa', 'pausar', 'retomar'].includes(action)) {
    const stageId = stageFor(ctx, board, needText(args, 'etapa')).id
    if (action === 'editar_etapa') return editStage(deps, actor, { ...stagePatch(ctx, board, args), boardId, stageId }, now)
    if (action === 'tirar_etapa') return removeStage(deps, actor, { boardId, stageId, to: stageFor(ctx, board, needText(args, 'para')).id }, now)
    if (action === 'pausar') return pauseStage(deps, actor, { boardId, stageId, until: until(args) }, now)
    return resumeStage(deps, actor, { boardId, stageId }, now)
  }
  if (action === 'tipo') return saveType(deps, actor, { boardId, typeId: existing('tipo', board.types), name: textArg(args, 'nome'), hint: textArg(args, 'dica') }, now)
  if (action === 'tirar_tipo') return removeType(deps, actor, { boardId, typeId: must('tipo', board.types) }, now)
  if (action === 'categoria') return saveCategory(deps, actor, { boardId, categoryId: existing('categoria', board.categories), name: textArg(args, 'nome'), color: textArg(args, 'cor') }, now)
  if (action === 'tirar_categoria') return removeCategory(deps, actor, { boardId, categoryId: must('categoria', board.categories) }, now)
  if (action === 'campo') {
    const format = textArg(args, 'formato')
    return saveField(deps, actor, { boardId, fieldId: existing('campo', board.fields), name: textArg(args, 'nome'), kind: format ? word(format, KINDS, 'formato') : undefined, options: textList(args, 'opcoes'), renamed: renames(args), hint: textArg(args, 'dica'), show: boolArg(args, 'mostrar') }, now)
  }
  if (action === 'tirar_campo') return removeField(deps, actor, { boardId, fieldId: must('campo', board.fields) }, now)
  if (action === 'acesso') return setAccess(deps, actor, { boardId, ...accessPatch(ctx, board, args) }, now)
  const rhythm = word(needText(args, 'ritmo'), RHYTHMS, 'ritmo')
  const at = until(args)
  // With a day it is a change for a while; without, the board's own pace.
  return setPace(deps, actor, at ? { boardId, hold: { pace: rhythm, until: at } } : { boardId, rhythm }, now)
}

// Whose place changed, from what to what.
function accessWords(ctx: ToolCtx, b: FlowBoard, changed: NonNullable<BoardResult['access']>): string {
  if (!changed.length) return L('core.flow.board.accessSame')
  if (!openToReaders(ctx.deps.db, b, ctx.actor)) return L('core.flow.board.accessSome', { n: changed.length })
  const role = (r: FlowRole): string => ({ admin: L('core.flow.board.roleAdmin'), edit: L('core.flow.board.roleEdit'), view: L('core.flow.board.roleView'), none: L('core.flow.board.roleNone') })[r]
  return L('core.flow.board.accessChanged', { list: some(changed.map((x) => `${nameOf(ctx.deps.db, ctx.actor, x.id)} (${role(x.was)} → ${role(x.now)})`), 30) })
}

// What the board is made of now, and what the change left behind.
function rulesWords(ctx: ToolCtx, r: BoardResult): string {
  const b = r.board!
  const names = (all: { name: string }[]): string => all.map((x) => one(x.name, 60)).join(', ') || L('core.flow.words.noOne')
  return [
    L('core.flow.board.saved'),
    openToReaders(ctx.deps.db, b, ctx.actor) && !b.archivedAt ? L('core.flow.board.stands', { stages: b.stages.map((s) => one(s.name, 60)).join(' → '), types: names(b.types), categories: names(b.categories), fields: names(b.fields) }) : '',
    r.access ? accessWords(ctx, b, r.access) : '',
    r.moved !== undefined ? L('core.flow.board.movedCards', { n: r.moved, done: r.finished ?? 0 }) : '',
    r.unwaited ? L('core.flow.board.unwaited', { n: r.unwaited.length }) : '',
    r.noLeads ? L('core.flow.board.leftWithNoOne', { n: r.noLeads.length }) : '',
    r.running ? L('core.flow.board.stillWorking', { n: r.running.length }) : '',
    r.stopped.length ? L('core.flow.board.stopped', { n: r.stopped.length }) : ''
  ].filter(Boolean).join('\n')
}

// ---------- the tools ----------

const str = (description: string): Args => ({ type: 'string', description })
const bool = (description: string): Args => ({ type: 'boolean', description })
const num = (description: string): Args => ({ type: 'number', description })
const list = (description: string): Args => ({ type: 'array', items: { type: 'string' }, description })
const action = (all: Record<string, string[]>): Args => ({ type: 'string', enum: Object.keys(all) })

function tool(name: string, description: () => string, properties: () => Args): ToolDef {
  return {
    name,
    get description() {
      return description()
    },
    get inputSchema() {
      return { type: 'object' as const, properties: properties(), required: ['acao'] }
    }
  }
}

export const FLOW_BOARD_TOOLS: ToolDef[] = [
  tool('projeto', () => L('core.flow.project.tool'), () => ({
    acao: action(PROJECT_ARGS),
    quadro: str(L('core.flow.tools.argBoard')),
    projeto: str(L('core.flow.project.argProject')),
    nome: str(L('core.flow.project.argName')),
    categoria: str(L('core.flow.tools.argCategory')),
    responsavel: str(L('core.flow.project.argLead')),
    inicio: str(L('core.flow.project.argStart')),
    fim: str(L('core.flow.project.argEnd')),
    porque: str(L('core.flow.project.argWhy')),
    pronto_quando: str(L('core.flow.project.argDoneWhen')),
    fora: str(L('core.flow.project.argOut')),
    depois_de: { type: ['string', 'array'], description: L('core.flow.project.argAfter') },
    tirar: bool(L('core.flow.project.argUnlink')),
    marco: str(L('core.flow.project.argMilestone')),
    data: str(L('core.flow.project.argDate')),
    feito: bool(L('core.flow.project.argDone')),
    texto: str(L('core.flow.project.argNote'))
  })),
  tool('configurar_quadro', () => L('core.flow.board.tool'), () => ({
    acao: action(BOARD_ARGS),
    quadro: str(L('core.flow.tools.argBoard')),
    nome: str(L('core.flow.board.argName')),
    icone: str(L('core.flow.board.argIcon')),
    regras: str(L('core.flow.board.argGuide')),
    varios: bool(L('core.flow.board.argMulti')),
    etapa: str(L('core.flow.board.argStage')),
    antes_de: str(L('core.flow.board.argBefore')),
    para: str(L('core.flow.board.argTo')),
    etapas: list(L('core.flow.board.argOrder')),
    cor: str(L('core.flow.board.argColor')),
    entrada: bool(L('core.flow.board.argStart')),
    pessoas: list(L('core.flow.board.argPeople')),
    saida: str(L('core.flow.board.argExit')),
    pede: list(L('core.flow.board.argNeed')),
    precisa_ok: bool(L('core.flow.board.argOk')),
    atribui: bool(L('core.flow.board.argAssign')),
    outra_pessoa: bool(L('core.flow.board.argOther')),
    limite: num(L('core.flow.board.argLimit')),
    segura: bool(L('core.flow.board.argHold')),
    por_agente: num(L('core.flow.board.argEach')),
    ate: str(L('core.flow.board.argUntil')),
    tipo: str(L('core.flow.board.argType')),
    categoria: str(L('core.flow.board.argCategory')),
    campo: str(L('core.flow.board.argField')),
    formato: { type: 'string', enum: Object.keys(KINDS) },
    opcoes: list(L('core.flow.board.argOptions')),
    renomear: { type: 'object', description: L('core.flow.board.argRename') },
    dica: str(L('core.flow.board.argHint')),
    mostrar: bool(L('core.flow.board.argShow')),
    quem: str(L('core.flow.board.argWho')),
    papel: { type: 'string', enum: Object.keys(ROLES) },
    demais_agentes: { type: 'string', enum: Object.keys(BASES), description: L('core.flow.board.argAgentBase') },
    demais_pessoas: { type: 'string', enum: Object.keys(BASES), description: L('core.flow.board.argBase') },
    ritmo: { type: 'string', enum: Object.keys(RHYTHMS) }
  }))
]

function checkArgs(all: Record<string, string[]>, args: Args): string {
  const said = needText(args, 'acao')
  const allowed = all[said] ?? fail(L('core.flow.board.wantsOneOf', { arg: 'acao', options: Object.keys(all).join(', ') }))
  onlyArgs(args, ['acao', 'quadro', ...allowed])
  return said
}

export function runBoardTool(ctx: ToolCtx, name: string, args: unknown): ToolReply {
  try {
    const a = objectArg(args ?? {}, 'args')
    if (name === 'projeto') {
      const said = checkArgs(PROJECT_ARGS, a)
      return runTool(ctx, (deps, did) => projectAct(ctx, deps, did as Did, said, a))
    }
    if (name !== 'configurar_quadro') return fail(L('core.flow.tools.noSuchTool', { name: one(name, 60) }))
    const said = checkArgs(BOARD_ARGS, a)
    if (ctx.actor.kind === 'agent' && ctx.actor.session) fail(L('core.flow.board.notInCard'))
    // Changing the rules of whichever board came first would be a surprise.
    const boards = boardsFor(ctx)
    if (boards.length > 1 && !textArg(a, 'quadro')) fail(L('core.flow.board.whichBoard', { names: listed(true, boards.filter((b) => openToReaders(ctx.deps.db, b, ctx.actor)).map((b) => b.name)) }))
    return runTool(ctx, (deps, did) => {
      const board = boardFor(ctx, a['quadro'])
      // Before any name is looked up: whoever can't change the rules is told that, not which names exist.
      const role = roleOf(deps.db, board, ctx.actor)
      if (role !== 'admin') throw denied(role, ctx.actor)
      return rulesWords(ctx, (did as Did)(rulesAct(ctx, deps, board, said, a)))
    })
  } catch (e) {
    if (!(e instanceof UserError)) throw e
    return { reply: e.message, error: true, effects: [] }
  }
}
