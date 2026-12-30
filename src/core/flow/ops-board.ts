// The board's rules: the boards themselves, their stages, types, categories and fields (who gets in, hours and pace:
// ops-access.ts). Only who runs the board changes them, each change raises its version (agents are told the rules again) and whatever pointed at
// something taken away is cleaned here.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_TEXT } from '../../shared/cards'
import { DEFAULT_PLAN } from '../../shared/board-now'
import { UserError } from '../../shared/errors'
import { canSee } from '../../shared/flow/rules'
import { FIELD_KINDS, type FieldKind, type FlowBoard, type FlowCategory, type FlowField, type FlowIcon, type FlowStage, type FlowType } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isAdmin } from '../policy-people'
import { setAccess, type AccessPatch } from './ops-access'
import { assertWorker, credit, denied, endWork, oneLine, pick, text, timeOf, type Op } from './ops-base'
import { fieldValue } from './ops-card'
import { moveInner, reseat } from './ops-move'
import { changeRules, colorGiven, count, iconGiven, MAX_BOARD_NAME, nameGiven, sameName, settleAll, type BoardResult, type OnBoard } from './ops-rules'
import { dropLateWaits } from './ops-step'
import { settled } from './with-you'
import { loadWorld, openToReaders, personRole, roleOf, type Actor, type FlowDeps } from './world'

export * from './ops-access'
export { MAX_BOARD_NAME, sameName, type BoardResult, type OnBoard } from './ops-rules'

const MAX_HINT = 200
const MAX_EXIT = 400

// ---------- boards ----------

const COLORS = ['#5d6470', '#3f6fd8', '#8a5cd6', '#c2651d', '#1f8a8a', '#b8447a', '#8a7a1f'] // the start's first, then around
const DONE_COLOR = '#2f8f4e'
const MAX_STAGES = 20
// The boards whose names are taken for this person: a name on one they can't see is nothing they may hear of.
const seenBy = (deps: FlowDeps, actor: Actor): FlowBoard[] => deps.db.flow.boards().filter((b) => canSee(roleOf(deps.db, b, actor)))

// `stages`: the names before the end, the first being where new work comes in; unset: a queue and one to work in.
// `access`: who else gets in, so a board is never half made.
export function createBoard(deps: FlowDeps, actor: Actor, input: { name: string; icon?: FlowIcon; stages?: string[]; access?: AccessPatch }, now = Date.now()): BoardResult {
  const { db } = deps
  const person = actor.kind === 'person' ? db.person(actor.id) : undefined
  if (!person || (!isAdmin(person) && person.id !== db.ownerId())) throw new UserError(L('core.flow.board.onlyAppAdmin'))
  let board = db.tx(() => {
    const boards = db.flow.boards()
    const s = deps.settings()
    const stages: FlowStage[] = []
    const add = (name: string, color: string, more: Partial<FlowStage> = {}): void => void stages.push({ id: randomUUID(), name: nameGiven(name, stages), color, people: [], guide: '', exit: '', need: [], limit: 0, hold: false, each: 0, ...more })
    const names = input.stages?.length ? input.stages : [L('core.flow.board.stageQueue'), L('core.flow.board.stageDoing')]
    if (names.length > MAX_STAGES) throw new UserError(L('core.flow.board.tooManyStages', { max: MAX_STAGES }))
    names.forEach((name, i) => add(name, COLORS[i ? ((i - 1) % (COLORS.length - 1)) + 1 : 0]!, i ? {} : { start: true }))
    add(L('core.flow.board.stageDone'), DONE_COLOR, { done: true })
    const made: FlowBoard = {
      id: randomUUID(),
      name: nameGiven(input.name, seenBy(deps, actor)),
      ...(input.icon ? { icon: iconGiven(input.icon) } : {}),
      guide: '', stages, types: [], categories: [], fields: [],
      access: { base: 'none', people: { [actor.id]: 'admin' }, agentBase: 'edit', agents: {} },
      pace: { rhythm: s.rhythm ?? 'stop', plan: s.boardPlan ?? DEFAULT_PLAN, hold: null },
      position: Math.max(-1, ...boards.map((b) => b.position)) + 1,
      createdAt: now,
      createdBy: actor.id,
      version: 1
    }
    db.flow.saveBoard(made)
    db.flow.saveEvent({ id: randomUUID(), boardId: made.id, at: now, by: actor.id, what: 'board_created' })
    // Said once below, after all of it is in.
    if (input.access) setAccess({ db, settings: deps.settings, emit: () => {} }, actor, { boardId: made.id, ...input.access }, now)
    return made
  })
  board = db.flow.board(board.id)!
  deps.emit({ type: 'flow', boardId: board.id })
  return { stopped: [], freed: [], board }
}

// Back as it was, last in the list. Not through runOp, which refuses an archived board.
export function restoreBoard(deps: FlowDeps, actor: Actor, input: { boardId: string }, now = Date.now()): BoardResult {
  const { db } = deps
  const board = db.flow.board(input.boardId)
  if (!board) throw new UserError(L('core.flow.ops.boardGone'))
  if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
  const role = personRole(db, board, actor.id)
  if (role !== 'admin') throw denied(role, actor)
  if (!board.archivedAt) return { stopped: [], freed: [], board }
  const { archivedAt: _a, ...rest } = board
  const back: FlowBoard = { ...rest, version: board.version + 1 }
  db.tx(() => {
    const others = db.flow.boards()
    nameGiven(back.name, seenBy(deps, actor))
    back.position = Math.max(-1, ...others.map((b) => b.position)) + 1
    db.flow.saveBoard(back)
    db.flow.saveEvent({ id: randomUUID(), boardId: back.id, at: now, by: actor.id, what: 'board_restored' })
    // Who left the team meanwhile left its cards too: what is with whom is worked out again.
    const w = loadWorld(db, back, deps.settings(), now)
    for (const c of w.cards) {
      const next = settled(w, c)
      if (next !== c) db.flow.saveCard(next)
    }
  })
  deps.emit({ type: 'flow', boardId: back.id })
  return { stopped: [], freed: [], board: back }
}

export function editBoard(deps: FlowDeps, actor: Actor, input: OnBoard & { name?: string; icon?: FlowIcon | null; guide?: string; multi?: boolean }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'board_edited', (op) => {
    const b = op.board
    // Its own name again is no news, even where a board this person couldn't see has it too.
    if (input.name !== undefined && input.name !== b.name) b.name = nameGiven(input.name, seenBy(deps, actor), b.id)
    if (input.icon !== undefined) b.icon = input.icon ? iconGiven(input.icon) : undefined
    if (input.guide !== undefined) b.guide = text(input.guide, MAX_CARD_TEXT)
    if (input.multi !== undefined) b.multi = input.multi ? true : undefined
  })
}

// Every op on an archived board is refused, so what is at work on it stops here.
export function archiveBoard(deps: FlowDeps, actor: Actor, input: OnBoard, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'board_archived', (op) => {
    if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
    if (deps.db.flow.boards().length <= 1) throw new UserError(L('core.flow.board.lastBoard'))
    const cards = new Set(deps.db.flow.everyCard(op.board.id).map((c) => c.id))
    for (const work of deps.db.flow.openWorks()) if (cards.has(work.cardId)) endWork(op, work)
    op.board.archivedAt = op.now
  })
}

// ---------- stages ----------

export interface StagePatch {
  name?: string
  color?: string
  start?: boolean
  people?: string[]
  guide?: string
  exit?: string
  need?: string[]
  ok?: boolean
  assign?: boolean
  other?: boolean
  limit?: number
  hold?: boolean
  each?: number
}

const stageIn = (op: Op, id: string): FlowStage => pick(op.board.stages, id, (valid) => L('core.flow.ops.noSuchStage', { valid }))

function patchStage(op: Op, s: FlowStage, input: StagePatch): void {
  const b = op.board
  if (input.name !== undefined) s.name = nameGiven(input.name, b.stages, s.id)
  if (input.color !== undefined) s.color = colorGiven(input.color)
  if (input.start !== undefined) s.start = input.start ? true : undefined
  if (input.other !== undefined) s.other = input.other ? true : undefined
  if (input.ok !== undefined) s.ok = input.ok ? true : undefined
  if (input.assign !== undefined) s.assign = input.assign ? true : undefined
  // Only who is added now has to be on the board: whoever lost access stays listed.
  if (input.people !== undefined) s.people = [...new Set(input.people.map((id) => (s.people.includes(id) ? id : assertWorker(op, id))))]
  if (input.guide !== undefined) s.guide = text(input.guide, MAX_CARD_TEXT)
  if (input.exit !== undefined) s.exit = oneLine(input.exit, MAX_EXIT)
  if (input.need !== undefined) s.need = [...new Set(input.need.map((id) => pick(b.fields, id, (valid) => L('core.flow.ops.noSuchField', { valid })).id))]
  if (input.limit !== undefined) s.limit = count(input.limit)
  if (input.hold !== undefined) s.hold = !!input.hold
  if (input.each !== undefined) s.each = count(input.each)
  if (s.done && (s.start || s.other)) throw new UserError(L('core.flow.board.doneStageFixed'))
  // Agents can't begin inside a check, so nothing new could come in there.
  if (s.start && s.other) throw new UserError(L('core.flow.board.checkNotStart'))
}
const needStart = (b: FlowBoard): void => {
  if (!b.stages.some((s) => s.start)) throw new UserError(L('core.flow.board.needStart'))
}
export function addStage(deps: FlowDeps, actor: Actor, input: OnBoard & { before?: string } & StagePatch & { name: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'stage_added', (op) => {
    const b = op.board
    const stage: FlowStage = { id: randomUUID(), name: '', color: '#5d6470', people: [], guide: '', exit: '', need: [], limit: 0, hold: false, each: 0 }
    patchStage(op, stage, input)
    // Without a place given it goes last, before the end.
    const at = input.before ? b.stages.indexOf(stageIn(op, input.before)) : b.stages.length - 1
    b.stages.splice(at, 0, stage)
    op.touch()
    settleAll(op)
    return { stageId: stage.id }
  })
}

export function editStage(deps: FlowDeps, actor: Actor, input: OnBoard & { stageId: string } & StagePatch, now = Date.now()): BoardResult {
  let noLeads: string[] = []
  const out = changeRules(deps, actor, input, now, 'stage_edited', (op) => {
    const stage = stageIn(op, input.stageId)
    const was = { ...stage }
    patchStage(op, stage, input)
    needStart(op.board)
    op.touch()
    if (!stage.done && (!!was.other !== !!stage.other || was.people.join() !== stage.people.join())) {
      noLeads = reseat(op, was, stage)
      settleAll(op)
    }
    return { stageId: input.stageId }
  })
  return { ...out, ...(noLeads.length ? { noLeads } : {}) }
}

export function removeStage(deps: FlowDeps, actor: Actor, input: OnBoard & { stageId: string; to: string }, now = Date.now()): BoardResult {
  const noLeads: string[] = []
  let unwaited: string[] = []
  let moved = 0
  let ended = false
  const out = changeRules(deps, actor, input, now, 'stage_removed', (op) => {
    const b = op.board
    const gone = stageIn(op, input.stageId)
    const to = stageIn(op, input.to)
    if (gone.done) throw new UserError(L('core.flow.board.doneStageFixed'))
    if (to.id === gone.id) throw new UserError(L('core.flow.board.otherStage'))
    if (gone.start && !b.stages.some((s) => s.start && s.id !== gone.id)) throw new UserError(L('core.flow.board.needStart'))
    const cards = deps.db.flow.everyCard(b.id)
    const here = cards.filter((x) => x.stageId === gone.id && !x.archivedAt).sort((x, y) => x.position - y.position)
    // Finished this way, no check ever saw them.
    if (actor.kind === 'agent' && to.done && cards.some((x) => x.stageId === gone.id)) throw new UserError(L('core.flow.board.notToDone'))
    moved = here.length
    ended = !!to.done
    // Moved while the old stage is still on the board: arriving depends on where it comes from.
    for (const c of here) {
      moveInner(op, c.id, to)
      if (op.out.noLead) noLeads.push(op.out.noLead)
      delete op.out.noLead
    }
    const steps = new Map(cards.map((c) => [c.id, deps.db.flow.steps(c.id).filter((s) => s.stageId === gone.id)]))
    // A step now of a check would no longer count as work.
    for (const [id, all] of steps) if (all.length) credit(op, op.card(id), all)
    b.stages = b.stages.filter((s) => s.id !== gone.id)
    op.touch()
    for (const { id } of cards) {
      const c = op.card(id)
      const next = { ...c, ...(c.stageId === gone.id ? { stageId: to.id, ...(to.done ? { doneAt: c.doneAt ?? op.now } : {}) } : {}) }
      if (next.you?.to === gone.id) {
        const { to: _to, ...you } = next.you
        next.you = you
      }
      if (next.stageId !== c.stageId || next.you !== c.you) op.saveCard(next)
      for (const s of steps.get(id)!) {
        const { stageId: _s, ...step } = s
        // Nothing is done in the end stage: a step of it would hold nothing and be nobody's.
        op.saveStep(to.done ? step : { ...step, stageId: to.id })
      }
    }
    op.touch()
    unwaited = dropLateWaits(op)
    settleAll(op)
    return { stageId: gone.id, to: to.id, name: gone.name, moved }
  })
  return { ...out, moved, finished: ended ? moved : 0, ...(noLeads.length ? { noLeads } : {}), ...(unwaited.length ? { unwaited } : {}) }
}

// The whole order, the end left where it is.
export function reorderStages(deps: FlowDeps, actor: Actor, input: OnBoard & { stageIds: string[] }, now = Date.now()): BoardResult {
  let unwaited: string[] = []
  const out = changeRules(deps, actor, input, now, 'stages_reordered', (op) => {
    const b = op.board
    const end = b.stages.find((s) => s.done)!
    const open = input.stageIds.filter((id) => id !== end.id)
    const given = open.map((id) => stageIn(op, id))
    const all = b.stages.filter((s) => !s.done)
    if (new Set(open).size !== all.length || given.length !== all.length || (input.stageIds.includes(end.id) && input.stageIds.at(-1) !== end.id)) throw new UserError(L('core.flow.board.wholeOrder', { names: openToReaders(deps.db, b, actor) ? all.map((s) => s.name).join(', ') : L('core.flow.tools.notListed') }))
    b.stages = [...given, end]
    op.touch()
    unwaited = dropLateWaits(op)
    settleAll(op)
  })
  return { ...out, ...(unwaited.length ? { unwaited } : {}) }
}

// What is at work goes on; nothing new starts there until it is resumed or the time comes.
export function pauseStage(deps: FlowDeps, actor: Actor, input: OnBoard & { stageId: string; until?: number | null }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'stage_paused', (op) => {
    const s = stageIn(op, input.stageId)
    if (s.done) throw new UserError(L('core.flow.board.doneStageFixed'))
    const until = timeOf(input.until) ?? null
    if (until !== null && until <= op.now) throw new UserError(L('core.flow.board.pauseInPast'))
    if (s.paused && s.paused.until === until) return
    s.paused = { at: op.now, until }
    return { stageId: s.id }
  })
}
export function resumeStage(deps: FlowDeps, actor: Actor, input: OnBoard & { stageId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'stage_resumed', (op) => {
    delete stageIn(op, input.stageId).paused
    return { stageId: input.stageId }
  })
}

// ---------- types, categories and fields ----------

const typeIn = (op: Op, id: string): FlowType => pick(op.board.types, id, (valid) => L('core.flow.ops.noSuchType', { valid }))
const categoryIn = (op: Op, id: string): FlowCategory => pick(op.board.categories, id, (valid) => L('core.flow.ops.noSuchCategory', { valid }))
const fieldIn = (op: Op, id: string): FlowField => pick(op.board.fields, id, (valid) => L('core.flow.ops.noSuchField', { valid }))

export function saveType(deps: FlowDeps, actor: Actor, input: OnBoard & { typeId?: string; name?: string; hint?: string; icon?: FlowIcon }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'type_saved', (op) => {
    const b = op.board
    let t = input.typeId ? typeIn(op, input.typeId) : undefined
    const name = input.name !== undefined || !t ? nameGiven(input.name, b.types, t?.id) : t.name
    if (!t) b.types.push((t = { id: randomUUID(), name, icon: { k: 'sym', v: 'spark', c: '#5d6470' }, hint: '' }))
    t.name = name
    if (input.hint !== undefined) t.hint = oneLine(input.hint, MAX_HINT)
    if (input.icon !== undefined) t.icon = iconGiven(input.icon)
    return { typeId: t.id }
  })
}
export function removeType(deps: FlowDeps, actor: Actor, input: OnBoard & { typeId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'type_removed', (op) => {
    const t = typeIn(op, input.typeId)
    op.board.types = op.board.types.filter((x) => x.id !== t.id)
    for (const c of deps.db.flow.everyCard(op.board.id)) if (c.typeId === t.id) op.saveCard({ ...c, typeId: undefined })
    return { name: t.name }
  })
}

export function saveCategory(deps: FlowDeps, actor: Actor, input: OnBoard & { categoryId?: string; name?: string; color?: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'category_saved', (op) => {
    const b = op.board
    let c = input.categoryId ? categoryIn(op, input.categoryId) : undefined
    const name = input.name !== undefined || !c ? nameGiven(input.name, b.categories, c?.id) : c.name
    if (!c) b.categories.push((c = { id: randomUUID(), name, color: '#5d6470' }))
    c.name = name
    if (input.color !== undefined) c.color = colorGiven(input.color)
    return { categoryId: c.id }
  })
}
export function removeCategory(deps: FlowDeps, actor: Actor, input: OnBoard & { categoryId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'category_removed', (op) => {
    const c = categoryIn(op, input.categoryId)
    op.board.categories = op.board.categories.filter((x) => x.id !== c.id)
    for (const card of deps.db.flow.everyCard(op.board.id)) if (card.categoryId === c.id) op.saveCard({ ...card, categoryId: undefined })
    for (const p of deps.db.flow.projects(op.board.id)) if (p.categoryId === c.id) deps.db.flow.saveProject({ ...p, categoryId: undefined })
    op.touch()
    return { name: c.name }
  })
}

// `renamed`: options by the new name each takes, so the cards that have them keep their value.
export interface FieldPatch { name?: string; kind?: FieldKind; options?: string[]; renamed?: Record<string, string>; hint?: string; show?: boolean }

// What no longer fits the field goes; what still reads as the new kind stays, written its way.
function cleanValues(op: Op, f: FlowField, was: FieldKind, renamed: Map<string, string>): void {
  // An id or a true/false would show as it is stored.
  const raw = was !== f.kind && (was === 'person' || was === 'yesno')
  for (const c of op.deps.db.flow.everyCard(op.board.id)) {
    const had = c.vals[f.id]
    if (had === undefined) continue
    const vals = { ...c.vals }
    try {
      if (raw) delete vals[f.id]
      else vals[f.id] = fieldValue(op, f, renamed.get(String(had)) ?? String(had))
    } catch (e) {
      if (!(e instanceof UserError)) throw e
      delete vals[f.id]
    }
    if (vals[f.id] !== had) op.saveCard({ ...c, vals })
  }
}

export function saveField(deps: FlowDeps, actor: Actor, input: OnBoard & { fieldId?: string } & FieldPatch, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'field_saved', (op) => {
    const b = op.board
    let f = input.fieldId ? fieldIn(op, input.fieldId) : undefined
    const name = input.name !== undefined || !f ? nameGiven(input.name, b.fields, f?.id) : f.name
    const made = !f
    if (!f) b.fields.push((f = { id: randomUUID(), name, kind: 'text', options: [], hint: '', show: false }))
    f.name = name
    const kind = f.kind
    const was = JSON.stringify([f.kind, f.options])
    if (input.kind !== undefined) {
      if (!FIELD_KINDS.includes(input.kind)) throw new UserError(L('core.flow.board.badKind', { kinds: FIELD_KINDS.join(', ') }))
      f.kind = input.kind
    }
    // All at once, so two options can trade names.
    const renamed = new Map(Object.entries(input.renamed ?? {}).map(([from, to]) => {
      const had = made || f!.kind !== 'choice' ? undefined : f!.options.find((o) => sameName(o, from))
      if (!had) throw new UserError(L('core.flow.board.noSuchOption', { name: from }))
      return [had, oneLine(to, MAX_BOARD_NAME)] as const
    }))
    const asked = input.options ?? (renamed.size ? f.options.map((o) => renamed.get(o) ?? o) : undefined)
    if (asked !== undefined) {
      const options = asked.map((o) => oneLine(o, MAX_BOARD_NAME)).filter(Boolean)
      if (options.some((o, i) => options.findIndex((x) => sameName(x, o)) !== i)) throw new UserError(L('core.flow.board.sameOption'))
      f.options = options
      for (const to of renamed.values()) if (!options.includes(to)) throw new UserError(L('core.flow.board.noSuchOption', { name: to }))
    }
    if (f.kind !== 'choice') f.options = []
    else if (!f.options.length) throw new UserError(L('core.flow.board.needOptions'))
    if (input.hint !== undefined) f.hint = oneLine(input.hint, MAX_HINT)
    if (input.show !== undefined) f.show = !!input.show
    if (!made && JSON.stringify([f.kind, f.options]) !== was) cleanValues(op, f, kind, renamed)
    return { fieldId: f.id }
  })
}
export function removeField(deps: FlowDeps, actor: Actor, input: OnBoard & { fieldId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'field_removed', (op) => {
    const f = fieldIn(op, input.fieldId)
    op.board.fields = op.board.fields.filter((x) => x.id !== f.id)
    for (const s of op.board.stages) s.need = s.need.filter((id) => id !== f.id)
    for (const c of deps.db.flow.everyCard(op.board.id)) if (c.vals[f.id] !== undefined) {
      const { [f.id]: _v, ...vals } = c.vals
      op.saveCard({ ...c, vals })
    }
    return { name: f.name }
  })
}
