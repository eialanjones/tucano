// The planner's tool (`plano`): read the digest or one front or card, propose the plan, adjust it, free a stalled card.
// Only the board's planner has it, with the plan in shadow or on, and only while it answers to who runs the board.
import { UserError } from '../../shared/errors'
import type { FlowFront, FlowPlan } from '../../shared/flow/plan'
import { isSettled } from '../../shared/flow/rules'
import type { FlowAllowed, FlowBoard, FlowSensitive } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { ToolDef } from '../gateway'
import type { EngineDeps } from './engine-send'
import { adjustPlan, cleanUp, proposePlan, type PlanAdjust, type PlanInput, type ReadyInput } from './ops-plan'
import { addComment } from './ops-talk'
import { PlanRefused } from './plan-check'
import { isStalled, openCardsOf, planDigest, planWorld, plannerTalks, wordsOf } from './plan-digest'
import { planRefused, planTaken } from './plan-wake'
import { fail, needText, objectArg, onlyArgs, same, textArg, workerFor, type ToolCtx, type ToolReply } from './tools-base'
import { cardBrief } from './words-card'
import { cardRef, fence, one } from './words-sight'
import { forRole, openToReaders, personRole, readersOf } from './world'

type Args = Record<string, unknown>

const str = (key: string): Record<string, unknown> => ({ type: 'string', description: L(key) })
const list = (key: string): Record<string, unknown> => ({ type: 'array', items: {}, description: L(key) })

export const PLAN_TOOL: ToolDef = {
  name: 'plano',
  get description() {
    return L('core.flow.planner.tool')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        acao: { type: 'string', enum: ['ver', 'propor', 'ajustar', 'saida'] },
        frente: str('core.flow.planner.argFront'),
        cartao: str('core.flow.planner.argCard'),
        texto: str('core.flow.planner.argText'),
        motivo: str('core.flow.planner.argWhy'),
        frentes: list('core.flow.planner.argFronts'),
        guardado: list('core.flow.planner.argShelf'),
        datas: list('core.flow.planner.argDated'),
        limpeza: list('core.flow.planner.argCleanUp'),
        perguntas: list('core.flow.planner.argAsks'),
        cartoes: list('core.flow.planner.argCards'),
        ordem: list('core.flow.planner.argOrder'),
        trazer: list('core.flow.planner.argBring'),
        guardar: list('core.flow.planner.argPark')
      },
      required: ['acao']
    }
  }
}

// The boards this actor plans now: asked again on every call.
export function plannedBy(ctx: ToolCtx): FlowBoard[] {
  const who = ctx.actor
  if (who.kind !== 'agent' || who.outside) return []
  return ctx.deps.db.flow.boards().filter((b) => b.focus?.planner === who.id && b.focus.mode !== 'off' && forRole(ctx.deps.db, b, who) === 'admin' && openToReaders(ctx.deps.db, b, who))
}

// ---------- reading the arguments ----------

// Codes and names into ids. What isn't found goes on as written, and the check says so among the rest.
function reader(ctx: ToolCtx, board: FlowBoard) {
  const { db } = ctx.deps
  const cards = new Map(db.flow.cards(board.id, ctx.now).flatMap((c) => (isSettled(board, c) ? [] : [[cardRef(c), c.id], [c.id, c.id]] as [string, string][])))
  const projects = db.flow.projects(board.id)
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const card = (v: unknown): string => cards.get(text(v).replace(/^[#[]+|\]$/g, '').toLowerCase()) ?? cards.get(text(v)) ?? text(v)
  const project = (v: unknown): string => projects.find((p) => p.id === text(v) || same(p.name) === same(text(v)))?.id ?? text(v)
  const worker = (v: unknown): string => {
    try {
      return workerFor(ctx, board, v)
    } catch (e) {
      if (!(e instanceof UserError)) throw e
      return text(v)
    }
  }
  const many = (v: unknown, key: string): Record<string, unknown>[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((x) => objectArg(x, key)) : fail(L('core.flow.tools.wantsList', { arg: key })))
  const codes = (v: unknown): string[] => (Array.isArray(v) ? v.map(card) : [])
  const day = (v: unknown): number => {
    const at = new Date(`${text(v)}T09:00:00`).getTime()
    return /^\d{4}-\d{2}-\d{2}$/.test(text(v)) && !Number.isNaN(at) ? at : fail(L('core.flow.tools.wantsDay', { arg: 'ate' }))
  }
  const KINDS: Record<string, FlowSensitive> = { apagar: 'delete', dinheiro: 'money', acesso: 'access', preco: 'price', mensagem: 'message' }
  const ready = (o: Record<string, unknown>): ReadyInput => ({
    doneWhen: text(o['prontoQuando']),
    allowed: many(o['autorizado'], 'autorizado').map((a): FlowAllowed => {
      const kind = text(a['tipo'])
      return { what: text(a['o_que']), ...(kind ? { kind: KINDS[same(kind)] ?? (kind as FlowSensitive) } : {}), ...(text(a['ref']) ? { ref: text(a['ref']) } : {}) }
    })
  })
  return { text, card, codes, project, worker, many, day, ready }
}

function planInput(ctx: ToolCtx, board: FlowBoard, args: Args): PlanInput {
  const r = reader(ctx, board)
  const fronts: FlowFront[] = r.many(args['frentes'], 'frentes').map((f) => ({
    projectId: r.project(f['projeto']),
    level: same(r.text(f['nivel'])) === 'agora' ? 'now' : 'next',
    why: r.text(f['porque']),
    cardIds: r.codes(f['cartoes']),
    ...(f['responsavel'] ? { lead: r.worker(f['responsavel']) } : {}),
    ...(r.text(f['prontoQuando']) ? { doneWhen: r.text(f['prontoQuando']) } : {})
  }))
  const cards: NonNullable<PlanInput['cards']> = {}
  for (const c of r.many(args['cartoes'], 'cartoes'))
    cards[r.card(c['cartao'])] = {
      ...(c['prontoQuando'] || c['autorizado'] ? { ready: r.ready(c) } : {}),
      ...(c['projeto'] ? { projectId: r.project(c['projeto']) } : {}),
      ...(c['responsavel'] ? { lead: r.worker(c['responsavel']) } : {})
    }
  return {
    boardId: board.id,
    why: needText(args, 'motivo'),
    fronts,
    cards,
    shelf: r.many(args['guardado'], 'guardado').map((x) => ({ cardId: r.card(x['cartao']), why: r.text(x['porque']) })),
    dated: r.many(args['datas'], 'datas').map((x) => ({ cardId: r.card(x['cartao']), until: r.day(x['ate']), why: r.text(x['porque']) })),
    cleanUp: r.many(args['limpeza'], 'limpeza').map((x) => ({
      kind: same(r.text(x['tipo'])) === 'juntar' ? 'merge' : 'archive', cardId: r.card(x['cartao']), why: r.text(x['porque']),
      ...(x['em'] ? { into: r.card(x['em']) } : {})
    })),
    asks: r.many(args['perguntas'], 'perguntas').map((x) => ({ text: r.text(x['texto']), cardIds: r.codes(x['cartoes']) }))
  }
}

function adjustInput(ctx: ToolCtx, board: FlowBoard, args: Args): PlanAdjust {
  const r = reader(ctx, board)
  return {
    boardId: board.id,
    why: needText(args, 'motivo'),
    order: r.many(args['ordem'], 'ordem').map((x) => ({ projectId: r.project(x['frente']), cardIds: r.codes(x['cartoes']) })),
    bring: r.many(args['trazer'], 'trazer').map((x) => ({ cardId: r.card(x['cartao']), projectId: r.project(x['frente']), ...(x['prontoQuando'] || x['autorizado'] ? { ready: r.ready(x) } : {}) })),
    park: r.many(args['guardar'], 'guardar').map((x) => ({ cardId: r.card(x['cartao']), why: r.text(x['porque']), ...(x['ate'] ? { until: r.day(x['ate']) } : {}) }))
  }
}

// ---------- the actions ----------

// The digest, or one front's or card's detail, with what people said there and the ref of each saying.
function view(ctx: ToolCtx, board: FlowBoard, args: Args): string {
  const { db } = ctx.deps
  const readBy = readersOf(db, ctx.actor)[0]!
  const ref = textArg(args, 'cartao')
  const front = textArg(args, 'frente')
  if (!ref && !front) return planDigest(ctx.deps, board, ctx.now, readBy).text
  const w = planWorld(ctx.deps, board, ctx.now)
  const r = reader(ctx, board)
  const said = (ids: string[], limit: number): string => {
    const threads = ids.flatMap((id) => db.flow.works(id)).flatMap((x) => {
      const conversationId = db.messageConversation(x.messageId)
      return conversationId ? [{ conversationId, threadId: x.messageId }] : []
    })
    const lines = wordsOf(db, board, readBy, [...threads, ...plannerTalks(db, board)], 0, limit)
    return lines.length ? `${L('core.flow.planner.words')}\n${fence(lines)}` : ''
  }
  if (ref) {
    const card = openCardsOf(w).find((c) => c.id === r.card(ref)) ?? fail(L('core.flow.words.cardNotFound', { ref: one(ref, 40) }))
    return [cardBrief(db, ctx.actor, w, card, { full: true, docs: ctx.docs }), isStalled(w, card) ? L('core.flow.planner.stalled') : '', said([card.id], 10)].filter(Boolean).join('\n\n')
  }
  const p = db.flow.projects(board.id).find((x) => x.id === r.project(front)) ?? fail(L('core.flow.planner.badFront', { name: one(front!, 60) }))
  const planned = w.plan?.fronts.find((f) => f.projectId === p.id)?.cardIds ?? []
  const cards = openCardsOf(w).filter((c) => planned.includes(c.id) || c.projectId === p.id)
  const lines = cards.map((c) => `- [${cardRef(c)}] ${one(c.title, 90)}: ${one(c.ready?.doneWhen ?? c.description ?? '', 200)}`)
  return [one(p.name, 80), fence([p.why ?? '', p.doneWhen ?? '', p.outOfScope ?? '', ...lines].filter(Boolean).map((l) => one(l, 320))), said(cards.map((c) => c.id), 10)].filter(Boolean).join('\n\n')
}

const admins = (ctx: ToolCtx, board: FlowBoard): string[] => ctx.deps.db.people().filter((p) => personRole(ctx.deps.db, board, p.id) === 'admin').map((p) => p.id)

export function runPlanTool(ctx: ToolCtx, args: Args, notice: EngineDeps['notice']): ToolReply {
  const done = (reply: string, effects: ToolReply['effects'] = []): ToolReply => ({ reply, effects })
  let board: FlowBoard | undefined
  try {
    onlyArgs(args, ['acao', 'quadro', ...Object.keys((PLAN_TOOL.inputSchema.properties ?? {}) as object)])
    const boards = plannedBy(ctx)
    const named = textArg(args, 'quadro')
    board = (named ? boards.find((b) => b.id === named || same(b.name) === same(named)) : boards[0]) ?? fail(L('core.flow.plan.notYours'))
    const { db } = ctx.deps
    const action = needText(args, 'acao')
    // Small changes apply at once: who runs the board hears of each in one line.
    const told = (why: string): void =>
      notice?.({ type: 'digest', origin: 'board', title: L('core.flow.planner.noticeTitle'), body: L('core.flow.planner.noticeAdjusted', { why: one(why, 140) }), to: admins(ctx, board!) })
    if (action === 'ver') return done(view(ctx, board, args))
    if (action === 'propor') {
      const out = proposePlan(ctx.deps, ctx.actor, planInput(ctx, board, args), ctx.now)
      planTaken(db, board)
      const plan = out.plan as FlowPlan
      // Nothing of it holds until someone says yes: they are called.
      if (plan.state === 'proposed')
        notice?.({ type: 'task_for_me', origin: 'board', title: L('core.flow.planner.noticeProposedTitle'), body: L('core.flow.planner.noticeProposed', { why: one(plan.why, 140) }), key: `plan:${plan.id}`, to: admins(ctx, board) })
      else told(plan.why)
      const cleaned = plan.state === 'active' && plan.cleanUp.length && board.focus?.free?.includes('clean') ? cleanUp(ctx.deps, ctx.actor, { boardId: board.id, planId: plan.id, cardIds: plan.cleanUp.map((x) => x.cardId) }, ctx.now) : []
      return done([L(plan.state === 'active' ? 'core.flow.planner.approved' : 'core.flow.planner.waiting'), plan.asks.length ? L('core.flow.planner.askNow', { n: plan.asks.length }) : ''].filter(Boolean).join(' '), [out, ...cleaned])
    }
    if (action === 'ajustar') {
      const input = adjustInput(ctx, board, args)
      const out = adjustPlan(ctx.deps, ctx.actor, input, ctx.now)
      planTaken(db, board)
      told(input.why)
      return done(L('core.flow.planner.adjusted'), [out])
    }
    if (action === 'saida') {
      const w = planWorld(ctx.deps, board, ctx.now)
      const id = reader(ctx, board).card(needText(args, 'cartao'))
      const card = openCardsOf(w).find((c) => c.id === id)
      if (!card || !isStalled(w, card)) fail(L('core.flow.planner.notStalled'))
      const way = needText(args, 'texto')
      const out = db.tx(() => [addComment(ctx.deps, ctx.actor, { cardId: id, text: way }, ctx.now), adjustPlan(ctx.deps, ctx.actor, { boardId: board!.id, why: way, free: [id] }, ctx.now)])
      told(way)
      return done(L('core.flow.planner.freed'), out)
    }
    return fail(L('core.flow.tools.noSuch', { what: 'acao', value: one(action, 30), names: 'ver, propor, ajustar, saida' }))
  } catch (e) {
    if (!(e instanceof UserError)) throw e
    if (!(e instanceof PlanRefused) || !board) return { reply: e.message, error: true, effects: [] }
    const again = planRefused(ctx.deps.db, board, ctx.now) >= 2
    return { reply: `${L(again ? 'core.flow.planner.refusedTwice' : 'core.flow.planner.refused')}\n${e.message}`, error: true, effects: [] }
  }
}
