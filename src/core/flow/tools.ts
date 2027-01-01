// The agents' tools for cards. A reply says what happened and what to do next; every name and title in it goes through
// words-sight.ts, as far as the readers of the conversation may see.
import { UserError } from '../../shared/errors'
import { canEdit, leadOf, sessionOf, stageIndex, stageOf, stepsNow, stepWaits, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowStage, FlowStep, FlowWait } from '../../shared/flow/types'
import { prLabel } from '../../shared/board-work'
import { L } from '../../shared/lang'
import type { TrainPr } from '../../shared/types'
import type { ToolDef } from '../gateway'
import { parsePrs } from '../train-prs'
import { changeLines } from './changes'
import { archiveRepeated, mayArchive } from './ops-archive'
import { MAX_REASON, runOp, text } from './ops-base'
import { takeCard } from './ops-card'
import { moveCard } from './ops-move'
import { doneSteps, undoneSteps, unwaitSteps, waitSteps, type WaitInput } from './ops-step'
import { addComment } from './ops-talk'
import { boardFor, boardsFor, boolArg, cardFor, fail, needText, objectArg, onlyArgs, planned, runTool, same, startedHere, textArg, textList, worldOf, type Found, type ToolCtx, type ToolReply } from './tools-base'
import { FLOW_CARD_TOOLS, withArchive, withFocus } from './tools-defs'
import { createTool, editTool } from './tools-edit'
import { boardList, rulesUpdate, stageRules } from './words-board'
import { cardBrief, moveLines, readySteps, startText, stepBrief } from './words-card'
import { cardLabel, cardRef, nameOf, one, sightOf, stepRef } from './words-sight'
import { agentRole, openToReaders, roleOf } from './world'

type Args = Record<string, unknown>

// What someone from out of the team may call, offered or not.
const OUTSIDE = ['criar_cartao', 'andamento_cartao', 'comentar_cartao']

// Which tools this actor is offered: none that could only be refused.
export function cardToolsFor(ctx: ToolCtx): ToolDef[] {
  const { db } = ctx.deps
  const who = ctx.actor
  const only = (...names: string[]): ToolDef[] => FLOW_CARD_TOOLS.filter((t) => names.includes(t.name))
  if (who.outside) {
    const works = db.flow.boards().some((b) => canEdit(agentRole(db, b, who.id)))
    return works ? only(...OUTSIDE) : []
  }
  const session = who.session ? db.flow.card(who.session) : undefined
  const boards = boardsFor(ctx)
  const here = (b: FlowBoard): string | undefined => (b.id === session?.boardId ? session.id : undefined)
  const roles = boards.map((b) => roleOf(db, b, who, here(b)))
  if (!roles.length) return []
  // Who only looks may still ask: what they create is a suggestion.
  const offered = roles.some(canEdit) ? (boards.some((b) => mayArchive(db, b, who, here(b))) ? withArchive(FLOW_CARD_TOOLS) : [...FLOW_CARD_TOOLS]) : only('ver_quadro', 'ver_cartao', 'criar_cartao')
  return planned(ctx) ? withFocus(offered) : offered
}

// The board's rules again, once, for a session told an older version of them.
function rulesAgain(ctx: ToolCtx, found: Found): string {
  const { db } = ctx.deps
  const work = ctx.actor.outside || ctx.reads ? undefined : sessionOf(found.world, found.card.id, ctx.actor.id)
  const news = work ? rulesUpdate(db, ctx.actor, found.world, found.card) : ''
  if (news) db.flow.saveWork({ ...work!, version: found.board.version })
  return news
}
const withRules = (news: string, reply: string): string => (news ? `${news}\n\n${reply}` : reply)

function seeBoard(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['quadro', 'etapa', 'responsavel', 'projeto', 'busca', 'so_meus'])
  return runTool(ctx, () => {
    const board = boardFor(ctx, args['quadro'])
    const lead = textArg(args, 'responsavel')
    const list = boardList(ctx.deps.db, ctx.actor, worldOf(ctx, board), {
      stage: textArg(args, 'etapa'),
      lead: lead && ['eu', 'me'].includes(lead.toLowerCase()) ? ctx.actor.id : lead,
      project: textArg(args, 'projeto'),
      text: textArg(args, 'busca'),
      mine: boolArg(args, 'so_meus')
    })
    const others = boardsFor(ctx).filter((b) => b.id !== board.id && openToReaders(ctx.deps.db, b, ctx.actor))
    return others.length ? `${list}\n\n${L('core.flow.tools.otherBoards', { names: others.map((b) => one(b.name, 60)).join(', ') })}` : list
  })
}

function seeCard(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartao', 'passo'])
  return runTool(ctx, () => {
    const found = cardFor(ctx, args['cartao'])
    const { db } = ctx.deps
    const { card, world } = found
    const step = textArg(args, 'passo')
    if (step) return stepBrief(db, ctx.actor, world, card, stepsNamed(db.flow.steps(card.id), [step])[0]!)
    const sight = sightOf(db, ctx.actor, world)
    const stage = stageOf(found.board, card.stageId)
    const brief = cardBrief(db, ctx.actor, world, card, { full: true, docs: ctx.docs })
    if (!sight.card(card)) return brief
    return withRules(rulesAgain(ctx, found), [!sight.board ? L('core.flow.words.hiddenFromReaders') : '', brief, stage && !stage.done ? stageRules(db, ctx.actor, world, stage) : ''].filter(Boolean).join('\n\n'))
  })
}

function take(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartao'])
  return runTool(ctx, (deps, did) => {
    const found = cardFor(ctx, args['cartao'])
    did(takeCard(deps, ctx.actor, { cardId: found.card.id }, ctx.now))
    // Read again: taking it may have moved it on to where the work is done.
    const world = worldOf(ctx, found.board)
    const card = deps.db.flow.card(found.card.id)!
    return startedHere(ctx, card) ? startText(deps.db, ctx.actor, world, card, { docs: ctx.docs }) : L('core.flow.run.takenElsewhere', { card: cardLabel(deps.db, ctx.actor, world, card) })
  })
}

// ---------- andamento_cartao ----------

const WAIT_KINDS: Record<string, FlowWait['kind']> = { colega: 'teammate', fora: 'outside', evento: 'event', decisao: 'decision', cartao: 'task', publicacao: 'train' }
const bare = (ref: string): string => ref.trim().replace(/^[#[]+|\]$/g, '').toLowerCase()
const codes = (steps: FlowStep[]): string => steps.map((s) => `[${stepRef(s)}]`).join(' ')

function stepsNamed(steps: FlowStep[], refs: string[] | undefined): FlowStep[] {
  return (refs ?? []).map((ref) => {
    const found = steps.find((s) => stepRef(s) === bare(ref) || s.id === ref)
    return found ?? fail(L('core.flow.tools.noSuchStep', { step: one(ref, 40), steps: codes(steps.filter((s) => !s.doneAt)) || L('core.flow.words.noOne') }))
  })
}

// What the steps wait for, as the op takes it. `left`: the ones it holds when none is named.
function waitInput(ctx: ToolCtx, found: Found, v: unknown, steps: FlowStep[], left: FlowStep[], said: string): WaitInput {
  const o = objectArg(v, 'espera')
  onlyArgs(o, ['passos', 'tipo', 'quem', 'ate', 'cartao'], 'espera.')
  const type = same(textArg(o, 'tipo') ?? '')
  if (['pessoa', 'voce', 'person'].includes(type)) return fail(L('core.flow.tools.askThePerson'))
  const kind = WAIT_KINDS[type] ?? fail(L('core.flow.tools.waitTypes', { types: Object.keys(WAIT_KINDS).join(', ') }))
  const held = o['passos'] === undefined ? left : stepsNamed(steps, textList(o, 'passos'))
  if (!held.length) return fail(L('core.flow.tools.noStepsToWait', { card: cardRef(found.card) }))
  let about = textArg(o, 'quem')
  if (kind === 'task') {
    const ref = textArg(o, 'cartao') ?? fail(L('core.flow.tools.missing', { arg: 'espera.cartao' }))
    about = steps.find((s) => stepRef(s) === bare(ref))?.id ?? cardFor(ctx, ref).card.id
  }
  return { stepIds: held.map((s) => s.id), kind, about, until: textArg(o, 'ate'), text: said }
}

// The last word on where it stands: on the agent's session, and in the card's history. The changes made
// here go on its session too, or on the card's latest.
function progress(ctx: ToolCtx, deps: ToolCtx['deps'], cardId: string, said: string, prs: TrainPr[]) {
  return runOp(deps, ctx.actor, { cardId }, ctx.now, (op) => {
    for (const work of deps.db.flow.works(cardId)) if (work.agentId === ctx.actor.id && work.state !== 'ended') deps.db.flow.saveWork({ ...work, said: { text: said, at: ctx.now } })
    const works = prs.length ? deps.db.flow.works(cardId) : []
    const work = works.filter((x) => x.agentId === ctx.actor.id && x.state !== 'ended').at(-1) ?? works.at(-1)
    if (work) deps.db.flow.saveWork({ ...work, prs: [...(work.prs ?? []), ...prs.filter((p) => !work.prs?.some((q) => q.repo === p.repo && q.n === p.n))] })
    op.out.card = op.card(cardId)
    op.event = { what: 'progress', cardId, data: { text: said } }
  }, { outside: true })
}

// What is left after it: the steps still to do, or the exact call that moves the card.
function whatNext(ctx: ToolCtx, w: FlowWorld, c: FlowCard): string[] {
  const stage = stageOf(w.board, c.stageId)
  if (!stage || stage.done || ctx.actor.outside) return []
  const ready = readySteps(ctx.deps.db, ctx.actor, w, c)
  if (ready.length) return [L('core.flow.tools.stillYours', { steps: codes(ready) })]
  return moveLines(ctx.deps.db, ctx.actor, w, c)
}

function report(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartao', 'texto', 'feitos', 'resultado', 'espera', 'volta', 'prs'])
  return runTool(ctx, (deps, did) => {
    const { db } = deps
    const found = cardFor(ctx, args['cartao'])
    const cardId = found.card.id
    const said = text(needText(args, 'texto'), MAX_REASON)
    const result = textArg(args, 'resultado')?.trim()
    const { prs, bad } = parsePrs(args['prs'])
    if (bad.length) fail(L('core.trainPrs.badPrs', { bad: bad.map((x) => one(x, 60)).join(', ') }))
    const steps = db.flow.steps(cardId)
    const done = stepsNamed(steps, textList(args, 'feitos'))
    const again = stepsNamed(steps, textList(args, 'volta'))
    const open = again.find((s) => !s.doneAt && !s.wait)
    if (open) fail(L('core.flow.tools.alreadyOpen', { step: stepRef(open) }))
    const mine = stepsNow(found.world, found.card, ctx.actor.id).filter((s) => !done.some((d) => d.id === s.id) && !stepWaits(found.world, s))
    const wait = args['espera'] === undefined || args['espera'] === null ? undefined : waitInput(ctx, found, args['espera'], steps, mine, said)
    if (wait?.stepIds.some((id) => done.some((d) => d.id === id))) fail(L('core.flow.tools.doneAndWaiting'))

    const ids = (list: FlowStep[]): string[] => list.map((s) => s.id)
    if (done.length) did(doneSteps(deps, ctx.actor, { stepIds: ids(done), result }, ctx.now))
    const reopen = again.filter((s) => s.doneAt)
    const resume = again.filter((s) => !s.doneAt)
    if (reopen.length) did(undoneSteps(deps, ctx.actor, { stepIds: ids(reopen) }, ctx.now))
    if (resume.length) did(unwaitSteps(deps, ctx.actor, { stepIds: ids(resume) }, ctx.now))
    if (wait) did(waitSteps(deps, ctx.actor, { ...wait, prs }, ctx.now))
    // With any other wait they are what it waits for, and may be someone else's: only the wait has them.
    const own = !wait || wait.kind === 'train'
    did(progress(ctx, deps, cardId, said, own ? prs : []))
    // A result with no step to carry it stays as a comment, or the next one on the card wouldn't see it.
    if (result && !done.length) did(addComment(deps, ctx.actor, { cardId, text: result }, ctx.now))

    const world = worldOf(ctx, found.board)
    const card = db.flow.card(cardId)!
    const now = db.flow.steps(cardId)
    const asked = now.filter((s) => done.some((d) => d.id === s.id) && !s.doneAt)
    const closed = done.filter((s) => !asked.some((a) => a.id === s.id))
    const see = sightOf(db, ctx.actor, world).card(card)
    const out = [L('core.flow.tools.noted', { card: cardLabel(db, ctx.actor, world, card) })]
    if (closed.length) out.push(L('core.flow.tools.stepsDone', { steps: codes(closed) }))
    if (asked.length) out.push(L('core.flow.tools.stepsAsked', { steps: codes(asked), who: see ? nameOf(db, ctx.actor, card.askedBy) : L('core.flow.words.someone') }))
    if (wait) out.push(L('core.flow.tools.stepsWaiting', { steps: codes(now.filter((s) => wait.stepIds.includes(s.id))) }))
    if (again.length) out.push(L('core.flow.tools.stepsOpen', { steps: codes(again) }))
    if (prs.length) {
      const works = db.flow.works(cardId)
      const others = own ? [] : prs.filter((p) => !works.some((x) => x.prs?.some((q) => q.repo === p.repo && q.n === p.n)))
      const lines = see ? changeLines(db, found.board, card, ctx.now) : []
      if (own && !wait && !works.length) out.push(L('core.flow.tools.prsNotKept'))
      else out.push([others.length ? L('core.flow.tools.prsOnlyWait', { prs: others.map((p) => one(prLabel(p), 80)).join(', ') }) : L('core.flow.tools.prsKept'), ...lines].join('\n'))
    }
    out.push(...whatNext(ctx, world, card))
    return withRules(rulesAgain(ctx, { ...found, world, card }), out.join('\n'))
  })
}

// ---------- mover_cartao ----------

function destination(ctx: ToolCtx, found: Found, to: string): FlowStage {
  const stages = found.board.stages
  const i = stageIndex(found.board, found.card.stageId)
  const key = same(to)
  if (key === 'proxima') return stages[i + 1] ?? fail(L('core.flow.words.blockDone'))
  if (key === 'volta') {
    // Back to the work: the nearest earlier stage, not a check or the entry, where whoever made it works.
    const back = stages.slice(0, i).reverse().filter((s) => !s.other)
    const maker = found.card.maker
    const made = back.find((s) => !s.start && (!maker || !s.people.length || s.people.includes(maker)))
    return made ?? back[0] ?? fail(L('core.flow.tools.nowhereBack'))
  }
  const named = stages.find((s) => s.id === to || same(s.name) === key)
  if (named) return named
  const names = sightOf(ctx.deps.db, ctx.actor, found.world).rules ? stages.map((s) => one(s.name, 60)).join(', ') : L('core.flow.tools.notListed')
  return fail(L('core.flow.tools.noSuch', { what: 'etapa', value: one(to, 60), names: `proxima, volta, ${names}` }))
}

// A stage may have that very name: then it is the stage.
const putsAway = (b: FlowBoard, to: string): boolean => same(to) === 'arquivar' && !b.stages.some((s) => same(s.name) === 'arquivar')

function moveOne(ctx: ToolCtx, ref: string, to: string, reason: string | undefined): ToolReply {
  return runTool(ctx, (deps, did) => {
    const found = cardFor(ctx, ref)
    const { db } = deps
    if (putsAway(found.board, to)) {
      const { freed } = did(archiveRepeated(deps, ctx.actor, { cardId: found.card.id, reason }, ctx.now))
      const away = L('core.flow.tools.archived', { card: cardLabel(db, ctx.actor, found.world, found.card) })
      return freed.length ? `${away} ${L('core.flow.tools.archivedFreed', { cards: freed.map((c) => cardLabel(db, ctx.actor, found.world, c)).join('; ') })}` : away
    }
    const target = destination(ctx, found, to)
    const sight = sightOf(db, ctx.actor, found.world)
    const label = cardLabel(db, ctx.actor, found.world, found.card)
    const stageName = sight.rules ? `"${one(target.name, 60)}"` : L('core.flow.words.thatStage')
    // To the stage it is in, while it waits for an ok: taken back.
    if (target.id === found.card.stageId && found.card.you?.for !== 'ok') return L('core.flow.tools.alreadyThere', { card: label, stage: stageName })
    const r = did(moveCard(deps, ctx.actor, { cardId: found.card.id, to: target.id, reason }, ctx.now))
    const world = worldOf(ctx, found.board)
    const card = db.flow.card(found.card.id)!
    const see = sightOf(db, ctx.actor, world).card(card)
    if (r.okWithdrawn) return L('core.flow.tools.okWithdrawn', { card: label })
    if (r.waitingOk) return L('core.flow.tools.waitsOk', { card: label, who: see ? nameOf(db, ctx.actor, card.askedBy) : L('core.flow.words.someone') })
    const stage = stageOf(found.board, card.stageId)!
    const lead = leadOf(world, card)
    const out = [L('core.flow.tools.moved', { card: cardLabel(db, ctx.actor, world, card), stage: stageName })]
    if (stage.done) out[0] += ` ${L('core.flow.tools.finished')}`
    else if (lead === ctx.actor.id) out.push(L('core.flow.tools.stillLead'), ...[stageRules(db, ctx.actor, world, stage)].filter(Boolean))
    else if (see) out[0] += ` ${lead ? L('core.flow.tools.nowWith', { who: nameOf(db, ctx.actor, lead) }) : L('core.flow.tools.nowFree')}`
    if (r.unlinked) out.push(L('core.flow.tools.unlinked', { cards: r.unlinked.map((id) => cardLabel(db, ctx.actor, world, db.flow.card(id)!)).join('; ') }))
    return withRules(rulesAgain(ctx, { ...found, world, card }), out.join('\n'))
  })
}

// Each card on its own: the reply says which moved and which didn't, and why.
function move(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartoes', 'para', 'motivo'])
  const refs = textList(args, 'cartoes') ?? fail(L('core.flow.tools.missing', { arg: 'cartoes' }))
  if (!refs.length) fail(L('core.flow.tools.missing', { arg: 'cartoes' }))
  const to = needText(args, 'para')
  const reason = textArg(args, 'motivo')
  const all = [...new Set(refs)].map((ref) => ({ ref, out: moveOne(ctx, ref, to, reason) }))
  const reply = all.map(({ ref, out }) => (out.error && all.length > 1 ? L('core.flow.tools.notMoved', { card: one(ref, 40), why: out.reply }) : out.reply)).join('\n\n')
  return { reply, ...(all.every((x) => x.out.error) ? { error: true as const } : {}), effects: all.flatMap((x) => x.out.effects) }
}

function comment(ctx: ToolCtx, args: Args): ToolReply {
  onlyArgs(args, ['cartao', 'texto'])
  return runTool(ctx, (deps, did) => {
    const found = cardFor(ctx, args['cartao'])
    did(addComment(deps, ctx.actor, { cardId: found.card.id, text: needText(args, 'texto') }, ctx.now))
    return withRules(rulesAgain(ctx, found), L('core.flow.tools.commented', { card: cardLabel(deps.db, ctx.actor, found.world, found.card) }))
  })
}

const TOOLS: Record<string, (ctx: ToolCtx, args: Args) => ToolReply> = {
  ver_quadro: seeBoard,
  ver_cartao: seeCard,
  criar_cartao: createTool,
  editar_cartao: editTool,
  assumir_cartao: take,
  andamento_cartao: report,
  mover_cartao: move,
  comentar_cartao: comment
}

export function runCardTool(ctx: ToolCtx, name: string, args: unknown): ToolReply {
  try {
    const run = TOOLS[name] ?? fail(L('core.flow.tools.noSuchTool', { name: one(name, 60) }))
    if (ctx.actor.outside && !OUTSIDE.includes(name)) fail(L('core.flow.ops.outsideOnly'))
    return run(ctx, objectArg(args ?? {}, 'args'))
  } catch (e) {
    // What is refused before anything runs comes back the same way.
    if (!(e instanceof UserError)) throw e
    return { reply: e.message, error: true, effects: [] }
  }
}
