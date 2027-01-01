// criar_cartao and editar_cartao: names turned into ids, everything written or nothing.
import { randomUUID } from 'node:crypto'
import { UserError } from '../../shared/errors'
import { inPlan, isSettled, laneOf, leadOf, stageOf, whyNot, workStage, type Block, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowStep } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Docs } from '../docs'
import { discover } from './discover'
import { createCard, dropLead, editCard, giveCard, linkCards, takeCard, unlinkCards, type CardFields } from './ops-card'
import { addSteps, editStep, removeSteps, setStepWho, type StepInput } from './ops-step'
import { hangDoc, unhangDoc, type DocInput } from './ops-talk'
import { boardFor, boolArg, cardFor, fail, listArg, needText, objectArg, onlyArgs, planned, runTool, same, startedHere, textArg, textList, workerFor, worldOf, type Found, type ToolCtx, type ToolReply } from './tools-base'
import { startText } from './words-card'
import { readersOf } from './world'
import { blockWords, cardLabel, cardRef, fence, nameOf, one, sightOf, stepRef } from './words-sight'

type Args = Record<string, unknown>
const SHARED = ['titulo', 'descricao', 'tipo', 'categoria', 'projeto', 'urgente', 'prazo', 'campos', 'depende_de', 'responsavel', 'documentos']
type Where = Pick<Found, 'board' | 'world'>
interface Stand { c: FlowCard; steps: FlowStep[]; docs: string[] }

// A stage, type, category or field by name. The names that exist are the board's rules: listed only where those may be.
function named<T extends { id: string; name: string }>(ctx: ToolCtx, at: Where, all: T[], value: unknown, what: string): T {
  const said = typeof value === 'string' ? value : ''
  const found = all.find((x) => x.id === said || same(x.name) === same(said))
  if (found) return found
  const names = sightOf(ctx.deps.db, ctx.actor, at.world).rules ? all.map((x) => one(x.name, 60)).join(', ') || L('core.flow.words.noOne') : L('core.flow.tools.notListed')
  return fail(L('core.flow.tools.noSuch', { what, value: one(said || String(value), 60), names }))
}

function dayArg(v: unknown, arg: string): number | null | undefined {
  if (v === undefined || v === null) return v as null | undefined
  const s = typeof v === 'string' ? v.trim() : ''
  const real = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
  // The end of the working day, as the screen stores a due date.
  return real ? new Date(`${s}T18:00:00`).getTime() : fail(L('core.flow.tools.wantsDay', { arg }))
}

// What goes on the card itself. `null` clears.
function cardFields(ctx: ToolCtx, at: Where, args: Args, card?: FlowCard): CardFields {
  const { db } = ctx.deps
  const b = at.board
  const out: CardFields = {}
  if (args['titulo'] !== undefined) out.title = textArg(args, 'titulo') ?? ''
  if (args['descricao'] !== undefined) out.description = textArg(args, 'descricao') ?? ''
  const id = <T extends { id: string; name: string }>(key: string, all: T[]): string | null | undefined =>
    args[key] === undefined ? undefined : args[key] === null ? null : named(ctx, at, all, args[key], key).id
  const typeId = id('tipo', b.types)
  if (typeId !== undefined) out.typeId = typeId
  const categoryId = id('categoria', b.categories)
  if (categoryId !== undefined) out.categoryId = categoryId
  if (args['projeto'] === null) out.projectId = null
  else if (args['projeto'] !== undefined) {
    // Projects are the roadmap: named only to who may see the board.
    const all = db.flow.projects(b.id)
    const value = textArg(args, 'projeto')!
    const found = all.find((p) => p.id === value || same(p.name) === same(value))
    const open = all.filter((p) => !p.doneAt).map((p) => one(p.name, 80)).join(', ')
    const names = sightOf(db, ctx.actor, at.world).board ? (open ? fence([open]) : L('core.flow.words.noOne')) : L('core.flow.tools.notListed')
    out.projectId = found?.id ?? fail(L('core.flow.tools.noSuch', { what: 'projeto', value: one(value, 60), names }))
  }
  const urgent = boolArg(args, 'urgente')
  if (urgent !== undefined) out.urgent = urgent
  const due = dayArg(args['prazo'], 'prazo')
  if (due !== undefined) out.dueAt = due
  if (args['campos'] === null) out.fields = Object.fromEntries(Object.keys(card?.vals ?? {}).map((k) => [k, null]))
  else if (args['campos'] !== undefined) {
    out.fields = Object.fromEntries(
      Object.entries(objectArg(args['campos'], 'campos')).map(([name, v]) => {
        const field = named(ctx, at, b.fields, name, 'campo')
        const person = field.kind === 'person' && typeof v === 'string' ? db.people().find((p) => p.id === v || same(p.name) === same(v)) : undefined
        return [field.id, person?.id ?? v]
      })
    )
  }
  return out
}

// The op's refusal of a value names the field's options, which are rules: not where those may not be said.
function guardFields<T>(ctx: ToolCtx, at: Where, given: boolean, run: () => T): T {
  try {
    return run()
  } catch (e) {
    const aValue = e instanceof UserError && at.board.fields.some((f) => e.message.startsWith(L('core.flow.ops.badField', { field: f.name, hint: '' })))
    if (!aValue || !given || sightOf(ctx.deps.db, ctx.actor, at.world).rules) throw e
    return fail(L('core.flow.tools.fieldRefused'))
  }
}

function newStep(ctx: ToolCtx, at: Where, v: unknown, key: string): StepInput {
  if (typeof v === 'string') return { title: v }
  const o = objectArg(v, key)
  onlyArgs(o, ['titulo', 'notas', 'responsavel', 'etapa', 'prazo', 'precisa_ok'], `${key}.`)
  const due = dayArg(o['prazo'], `${key}.prazo`)
  const ok = boolArg(o, 'precisa_ok')
  return {
    title: needText(o, 'titulo'),
    ...(textArg(o, 'notas') ? { notes: textArg(o, 'notas')! } : {}),
    ...(o['responsavel'] ? { who: workerFor(ctx, at.board, o['responsavel']) } : {}),
    ...(o['etapa'] ? { stageId: named(ctx, at, at.board.stages, o['etapa'], 'etapa').id } : {}),
    ...(typeof due === 'number' ? { dueAt: due } : {}),
    ...(ok ? { ok: true } : {})
  }
}
// A list of steps, not one text: it would be read as a single step with all of them in its name.
function newSteps(ctx: ToolCtx, at: Where, args: Args, key: string): StepInput[] | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  return Array.isArray(v) ? v.map((x) => newStep(ctx, at, x, key)) : fail(L('core.flow.tools.wantsList', { arg: key }))
}

// A link, or a document of the app's Docs by id or path (the op checks who may open it).
function docInput(ctx: ToolCtx, v: string, docs: Docs | undefined): DocInput {
  if (/^https?:\/\//i.test(v.trim())) return { url: v.trim() }
  const agent = ctx.deps.db.agent(ctx.actor.id)
  if (!docs?.ready || !agent) return { docId: v.trim() }
  const people = readersOf(ctx.deps.db, ctx.actor).flatMap((id) => ctx.deps.db.person(id) ?? [])
  const open = new Set(people.length ? docs.foldersFor(agent, people, 'read').map((f) => f.id) : [])
  return { docId: docs.resolveDoc(v, open)?.id ?? v.trim() }
}

// The cards it waits for: of the same board.
function before(ctx: ToolCtx, at: Where, args: Args): string[] | undefined {
  if (args['depende_de'] === null) return []
  return textList(args, 'depende_de')?.map((ref) => {
    const hit = cardFor(ctx, ref)
    return hit.board.id === at.board.id ? hit.card.id : fail(L('core.flow.tools.otherBoard', { card: cardRef(hit.card) }))
  })
}

// With the plan on, an agent says why it marks urgent, and it is kept.
function urgentReason(ctx: ToolCtx, board: FlowBoard, card: { lead?: string }, args: Args, marking: boolean): string | undefined {
  if (!marking || ctx.actor.outside || !inPlan(board, card, ctx.actor.id)) return undefined
  return textArg(args, 'motivo_urgente')?.trim() || fail(L('core.flow.scope.urgentWhy'))
}
function noteUrgent(ctx: ToolCtx, deps: ToolCtx['deps'], card: FlowCard, reason: string): void {
  deps.db.flow.saveEvent({ id: randomUUID(), boardId: card.boardId, cardId: card.id, at: ctx.now, by: ctx.actor.id, what: 'urgent_by_agent', data: { reason: one(reason, 500) } })
}

const stepLines = (ctx: ToolCtx, cardId: string, steps: FlowStep[]): string => {
  const card = ctx.deps.db.flow.card(cardId)!
  const see = sightOf(ctx.deps.db, ctx.actor, worldOf(ctx, ctx.deps.db.flow.board(card.boardId)!)).card(card)
  return see ? fence(steps.map((s) => `- [${stepRef(s)}] ${one(s.title, 100)}`)) : steps.map((s) => `[${stepRef(s)}]`).join(' ')
}

// Why the one who leads it doesn't begin now, for someone else than the agent asking.
const laterWords = (b: Block): string | undefined =>
  b.why === 'not_ready' ? L('core.flow.tools.laterNotReady') : b.why === 'shelf' ? L('core.flow.tools.laterShelf') : b.why === 'later' ? L('core.flow.tools.laterPlan') : b.why === 'after' ? L('core.flow.tools.laterAfter') : b.why === 'hours' || b.why === 'stopped' || b.why === 'paused' || b.why === 'stage_paused' || b.why === 'full' ? L('core.flow.tools.laterBoard') : undefined

// Who has the card now, and whether it starts by itself.
function standsWith(ctx: ToolCtx, board: FlowBoard, w: FlowWorld, card: FlowCard): string {
  const { db } = ctx.deps
  const { actor } = ctx
  const ref = cardRef(card)
  const lead = leadOf(w, card)
  if (!lead) {
    // Who works in its stage is offered it; one that can take it is told how; anyone else only why not, and how to give it.
    const stage = workStage(board, card)
    if (inPlan(board, card, actor.id) && laneOf(w, card) === 'shelf') return blockWords(db, actor, w, { why: 'shelf' }, card)
    if (stage?.people.length || stage?.other) return L('core.flow.tools.noLeadForStage')
    const block = whyNot(w, card, actor.id, { byHand: actor.asked })
    return block ? `${L('core.flow.tools.noLeadBlocked', { card: ref })} ${blockWords(db, actor, w, block, card)}` : L('core.flow.tools.noLeadYet', { card: ref })
  }
  if (!w.isAgent(lead)) return L('core.flow.tools.withPerson', { who: nameOf(db, actor, lead) })
  const block = whyNot(w, card, lead)
  if (lead === actor.id) return block ? `${L('core.flow.tools.youLeadBlocked')} ${blockWords(db, actor, w, block, card)}` : L('core.flow.tools.youLead', { card: ref })
  const who = nameOf(db, actor, lead)
  const why = block && laterWords(block)
  return !block ? L('core.flow.tools.startsByItself', { who }) : why ? L('core.flow.tools.startsLater', { who, why }) : L('core.flow.tools.leadsIt', { who })
}

export function createTool(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, [...SHARED, 'passos', 'quadro', 'etapa', 'comecar', 'diferente', ...(planned(ctx) ? ['motivo_urgente'] : [])])
  return runTool(ctx, (deps, did) => {
    const { db } = deps
    const board = boardFor(ctx, args['quadro'])
    const at: Where = { board, world: worldOf(ctx, board) }
    const fields = cardFields(ctx, at, args)
    const steps = newSteps(ctx, at, args, 'passos')
    const after = before(ctx, at, args)
    const links = textList(args, 'documentos')
    const comecar = boolArg(args, 'comecar')
    const input = {
      ...fields,
      boardId: board.id,
      title: needText(args, 'titulo'),
      ...(args['etapa'] ? { stageId: named(ctx, at, board.stages, args['etapa'], 'etapa').id } : {}),
      ...(args['responsavel'] ? { lead: workerFor(ctx, board, args['responsavel']) } : {}),
      ...(comecar ? { comecar } : {}),
      ...(boolArg(args, 'diferente') ? { different: true } : {}),
      ...(steps ? { steps } : {}),
      ...(after ? { after } : {}),
      ...(links ? { docs: links.map((d) => docInput(ctx, d, ctx.docs)) } : {})
    }
    const why = urgentReason(ctx, board, input, args, !!fields.urgent)
    const r = guardFields(ctx, at, !!fields.fields, () => createCard(deps, ctx.actor, input, ctx.docs, ctx.now))
    if (r.similar) return fail(L('core.flow.tools.similar', { card: cardLabel(db, ctx.actor, at.world, r.similar), ref: cardRef(r.similar) }))
    // Taking it, below, is what starts it: said once to the engine.
    did(r.started ? { ...r, started: undefined } : r)
    let card = r.card!
    if (why && card.urgent) noteUrgent(ctx, deps, card, why)
    let w = worldOf(ctx, board)
    const out = [L(r.suggested ? 'core.flow.tools.suggested' : 'core.flow.tools.created', { card: cardLabel(db, ctx.actor, w, card) })]
    const made = db.flow.steps(card.id)
    if (made.length) out.push(`${L('core.flow.tools.itsSteps')}\n${stepLines(ctx, card.id, made)}`)
    if (r.suggested) return out.join('\n')
    // It said it does it: taking it moves it on to where the work is, and the whole job comes now.
    if (r.started) {
      did(takeCard(deps, ctx.actor, { cardId: card.id }, ctx.now))
      card = db.flow.card(card.id)!
      w = worldOf(ctx, board)
      return `${out[0]}\n\n${startedHere(ctx, card) ? startText(db, ctx.actor, w, card, { docs: ctx.docs }) : L('core.flow.run.takenElsewhere', { card: cardLabel(db, ctx.actor, w, card) })}`
    }
    out.push(standsWith(ctx, board, w, card))
    return out.join('\n')
  })
}

export function editTool(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartao', ...SHARED, 'passos_novos', 'passos_editar', 'passos_tirar', 'passos_dar', ...(planned(ctx) ? ['descobri', 'motivo_urgente'] : [])])
  return runTool(ctx, (deps, did) => {
    const { db } = deps
    const found = cardFor(ctx, args['cartao'])
    const { board, card } = found
    const cardId = card.id
    const had = db.flow.steps(cardId)
    const stepOf = (ref: unknown): FlowStep => {
      const said = typeof ref === 'string' ? ref.trim().replace(/^[#[]+|\]$/g, '').toLowerCase() : ''
      return had.find((s) => stepRef(s) === said || s.id === said) ?? fail(L('core.flow.tools.noSuchStep', { step: one(String(ref), 40), steps: had.map((s) => `[${stepRef(s)}]`).join(' ') || L('core.flow.words.noOne') }))
    }
    // Everything is read before the first write.
    const fields = cardFields(ctx, found, args, card)
    const after = before(ctx, found, args)
    const lead = args['responsavel'] === undefined ? undefined : args['responsavel'] === null ? null : workerFor(ctx, board, args['responsavel'])
    const links = args['documentos'] === null ? null : textList(args, 'documentos')?.map((d) => docInput(ctx, d, ctx.docs))
    const added = newSteps(ctx, found, args, 'passos_novos')
    const edited = listArg(args, 'passos_editar')?.map((v) => {
      const o = objectArg(v, 'passos_editar')
      onlyArgs(o, ['passo', 'titulo', 'notas', 'etapa', 'prazo', 'precisa_ok'], 'passos_editar.')
      const due = dayArg(o['prazo'], 'passos_editar.prazo')
      const ok = boolArg(o, 'precisa_ok')
      return {
        stepId: stepOf(o['passo']).id,
        ...(o['titulo'] !== undefined ? { title: textArg(o, 'titulo') ?? '' } : {}),
        ...(o['notas'] !== undefined ? { notes: textArg(o, 'notas') ?? '' } : {}),
        ...(o['etapa'] !== undefined ? { stageId: o['etapa'] === null ? null : named(ctx, found, board.stages, o['etapa'], 'etapa').id } : {}),
        ...(due !== undefined ? { dueAt: due } : {}),
        ...(ok !== undefined ? { ok } : {})
      }
    })
    const removed = textList(args, 'passos_tirar')?.map((x) => stepOf(x).id)
    const given = listArg(args, 'passos_dar')?.map((v) => {
      const o = objectArg(v, 'passos_dar')
      onlyArgs(o, ['passo', 'para'], 'passos_dar.')
      return { stepId: stepOf(o['passo']).id, who: o['para'] === null || o['para'] === undefined ? null : workerFor(ctx, board, o['para']) }
    })

    const noticed = listArg(args, 'descobri')?.map((v) => {
      const o = objectArg(v, 'descobri')
      onlyArgs(o, ['texto', 'impede'], 'descobri.')
      return { text: needText(o, 'texto'), blocks: boolArg(o, 'impede') ?? fail(L('core.flow.tools.missing', { arg: 'descobri.impede' })) }
    })
    if (noticed?.length && !inPlan(board, card, ctx.actor.id)) fail(L('core.flow.scope.notHere'))
    const why = urgentReason(ctx, board, card, args, !!fields.urgent && !card.urgent)

    // How the card stands, by the argument that changes each part: only what differs after is said to have changed.
    const stood = new Set(had.map((s) => s.id))
    const standing = (): Stand => ({ c: db.flow.card(cardId)!, steps: db.flow.steps(cardId), docs: db.flow.docs({ cardId }).map((d) => d.id).sort() })
    // Steps are compared only while they are there on both sides: one taken out isn't also edited and given.
    const parts = ({ c, steps, docs }: Stand, still: Set<string>): Record<string, unknown> => {
      const kept = steps.filter((s) => still.has(s.id)).sort((a, b) => (a.id < b.id ? -1 : 1))
      return {
        titulo: c.title, descricao: c.description, tipo: c.typeId, categoria: c.categoryId, projeto: c.projectId, urgente: c.urgent, prazo: c.dueAt, campos: c.vals,
        depende_de: [...c.after].sort(), documentos: docs, responsavel: c.lead,
        passos_novos: steps.filter((s) => !stood.has(s.id)).length, passos_tirar: steps.filter((s) => stood.has(s.id)).length,
        passos_editar: kept.map((s) => [s.id, s.title, s.notes, s.stageId, s.dueAt, s.ok]), passos_dar: kept.map((s) => [s.id, s.who])
      }
    }
    const first = standing()
    let asked = false
    const now = ctx.now
    const actor = ctx.actor
    if (Object.keys(fields).length) {
      did(guardFields(ctx, found, !!fields.fields, () => editCard(deps, actor, { cardId, ...fields }, now)))
      asked = true
    }
    if (after) {
      for (const id of card.after.filter((x) => !after.includes(x))) did(unlinkCards(deps, actor, { cardId, afterId: id }, now))
      for (const id of after.filter((x) => !card.after.includes(x))) did(linkCards(deps, actor, { cardId, afterId: id }, now))
      asked = true
    }
    if (links !== undefined) {
      if (links === null) for (const row of db.flow.docs({ cardId })) did(unhangDoc(deps, actor, { rowId: row.id }, now))
      else for (const d of links) did(hangDoc(deps, actor, { cardId, ...d }, ctx.docs, now))
      asked = true
    }
    if (why) noteUrgent(ctx, deps, card, why)
    // After a new description of the same call: what was found is added to it.
    const noted = noticed?.length ? discover(ctx, deps, did, cardId, noticed, ctx.docs) : []
    if (noted.length) asked = true
    let news: FlowStep[] = []
    if (added?.length) {
      did(addSteps(deps, actor, { cardId, steps: added }, now))
      news = db.flow.steps(cardId).filter((s) => !stood.has(s.id))
      asked = true
    }
    for (const e of edited ?? []) did(editStep(deps, actor, e, now))
    if (removed?.length) {
      did(removeSteps(deps, actor, { stepIds: removed }, now))
      asked = true
    }
    // One call for each who gets them, not one for each step.
    const byWho = new Map<string | null, string[]>()
    for (const g of given ?? []) byWho.set(g.who, [...(byWho.get(g.who) ?? []), g.stepId])
    for (const [who, stepIds] of byWho) did(setStepWho(deps, actor, { stepIds, who }, now))
    // Last: once the card is someone else's, its steps may no longer be this agent's to change.
    if (lead !== undefined) {
      if (lead === null && card.lead) did(dropLead(deps, actor, { cardId }, now))
      else if (lead && lead !== card.lead) did(giveCard(deps, actor, { cardId, to: lead }, now))
      asked = true
    }
    if (!asked && !edited?.length && !given?.length) return fail(L('core.flow.tools.nothingToChange'))
    const last = standing()
    const still = new Set(last.steps.map((s) => s.id).filter((id) => stood.has(id)))
    const [was, is] = [parts(first, still), parts(last, still)]
    const changed = Object.keys(is).filter((k) => JSON.stringify(was[k]) !== JSON.stringify(is[k]))
    if (!changed.length) return noted.length ? noted.join('\n') : L('core.flow.tools.unchanged')
    const w = worldOf(ctx, board)
    const out = [L('core.flow.tools.changed', { card: cardLabel(db, actor, w, db.flow.card(cardId)!), what: changed.join(', ') })]
    out.push(...noted)
    // On a finished card it changes only whose it was.
    if (changed.includes('responsavel') && !isSettled(board, last.c)) out.push(standsWith(ctx, board, w, last.c))
    if (news.length) out.push(`${L('core.flow.tools.newSteps')}\n${stepLines(ctx, cardId, news)}`)
    const stage = stageOf(board, db.flow.card(cardId)!.stageId)
    if (news.length && stage?.done) out.push(L('core.flow.words.blockDone'))
    return out.join('\n')
  })
}
