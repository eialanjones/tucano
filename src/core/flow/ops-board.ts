// The board's rules: the boards themselves, their stages, types, categories, fields, who gets in and the pace. Only who
// runs the board changes them, each change raises its version (agents are told the rules again) and whatever pointed at
// something taken away is cleaned here.
import { randomUUID } from 'node:crypto'
import { MAX_CARD_TEXT } from '../../shared/cards'
import { DEFAULT_PLAN } from '../../shared/board-now'
import { UserError } from '../../shared/errors'
import { canEdit, stageOf } from '../../shared/flow/rules'
import { FIELD_KINDS, type FieldKind, type FlowBoard, type FlowCard, type FlowCategory, type FlowField, type FlowIcon, type FlowRole, type FlowStage, type FlowType } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isPersonPicture } from '../../shared/person-picture'
import { isTeam, type Rhythm } from '../../shared/types'
import { readHold, readPlan } from '../board-pace'
import { isAdmin } from '../policy-people'
import { assertWorker, endWork, need, oneLine, openWorksOf, pick, runOp, settle, text, type Op, type OpResult } from './ops-base'
import { fieldValue, setLead } from './ops-card'
import { moveInner, reseat } from './ops-move'
import { agentRole, openToReaders, personRole, type Actor, type FlowDeps } from './world'

export const MAX_BOARD_NAME = 60
const MAX_HINT = 200
const MAX_EXIT = 400

export interface BoardResult extends OpResult {
  board?: FlowBoard
  noLeads?: string[] // cards left with nobody: tell the board's admin
  running?: string[] // cards whose lead lost access while at work: freeLostLead when that session ends
}

// ---------- reading what comes ----------

export const sameName = (a: string, b: string): boolean => key(a) === key(b)
const key = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

const nameGiven = (v: unknown, others: { id: string; name: string }[], id?: string): string => {
  const name = need(oneLine(v, MAX_BOARD_NAME), L('core.flow.board.needName'))
  if (others.some((o) => o.id !== id && sameName(o.name, name))) throw new UserError(L('core.flow.board.nameTaken', { name }))
  return name
}
const colorGiven = (v: unknown): string => {
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw new UserError(L('core.flow.board.badColor'))
  return v.toLowerCase()
}
function iconGiven(v: unknown): FlowIcon {
  const i = v as Partial<{ k: string; v: string; c: string }> | null
  if (i?.k === 'img' && isPersonPicture(i.v)) return { k: 'img', v: i.v }
  if (i?.k === 'emoji' && typeof i.v === 'string' && i.v.trim() && i.v.length <= 16) return { k: 'emoji', v: i.v.trim() }
  if (i?.k === 'sym' && typeof i.v === 'string' && /^[a-z0-9-]{1,30}$/.test(i.v)) return { k: 'sym', v: i.v, c: colorGiven(i.c) }
  throw new UserError(L('core.flow.board.badIcon'))
}
const count = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 999) throw new UserError(L('core.flow.board.badCount'))
  return v
}

// Every card the board ever had, the archived and the long finished ones too: they point at rules like any other.
const everyCard = (deps: FlowDeps, boardId: string): FlowCard[] => [...deps.db.flow.cards(boardId, 0), ...deps.db.flow.archived(boardId, -1)]

// ---------- the one way a rule changes ----------

// An agent changes rules only from a conversation of its own: never in a card's session (roleOf looks at a card there,
// and these have none) nor woken from outside.
function changeRules(deps: FlowDeps, actor: Actor, boardId: string, now: number, what: string, fn: (op: Op) => Record<string, unknown> | void): BoardResult {
  if (actor.kind === 'agent' && actor.session) throw new UserError(L('core.flow.board.notInCard'))
  let board: FlowBoard | undefined
  const out = runOp(deps, actor, { boardId }, now, (op) => {
    const before = JSON.stringify(op.board)
    const data = fn(op)
    board = op.board
    if (JSON.stringify(op.board) === before) return
    op.board.version++
    deps.db.flow.saveBoard(op.board)
    op.touch()
    op.event = { what, ...(data ? { data } : {}) }
  }, { role: 'admin' }) as BoardResult
  delete out.openSteps
  delete out.noLead
  return { ...out, board }
}

// ---------- boards ----------

export function createBoard(deps: FlowDeps, actor: Actor, input: { name: string; icon?: FlowIcon }, now = Date.now()): BoardResult {
  const { db } = deps
  const person = actor.kind === 'person' ? db.person(actor.id) : undefined
  if (!person || (!isAdmin(person) && person.id !== db.ownerId())) throw new UserError(L('core.flow.board.onlyAppAdmin'))
  const board = db.tx(() => {
    const boards = db.flow.boards()
    const s = deps.settings()
    const stage = (name: string, color: string, more: Partial<FlowStage> = {}): FlowStage => ({ id: randomUUID(), name, color, people: [], guide: '', exit: '', need: [], limit: 0, hold: false, each: 0, ...more })
    const made: FlowBoard = {
      id: randomUUID(),
      name: nameGiven(input.name, boards),
      ...(input.icon ? { icon: iconGiven(input.icon) } : {}),
      guide: '',
      stages: [
        stage(L('core.flow.board.stageQueue'), '#5d6470', { start: true }),
        stage(L('core.flow.board.stageDoing'), '#3f6fd8'),
        stage(L('core.flow.board.stageDone'), '#2f8f4e', { done: true })
      ],
      types: [], categories: [], fields: [],
      access: { base: 'none', people: { [actor.id]: 'admin' }, agents: 'all' },
      pace: { rhythm: s.rhythm ?? 'stop', plan: s.boardPlan ?? DEFAULT_PLAN, hold: null },
      position: Math.max(-1, ...boards.map((b) => b.position)) + 1,
      createdAt: now,
      createdBy: actor.id,
      version: 1
    }
    db.flow.saveBoard(made)
    db.flow.saveEvent({ id: randomUUID(), boardId: made.id, at: now, by: actor.id, what: 'board_created' })
    return made
  })
  deps.emit({ type: 'flow', boardId: board.id })
  return { stopped: [], freed: [], board }
}

export function editBoard(deps: FlowDeps, actor: Actor, input: { boardId: string; name?: string; icon?: FlowIcon | null; guide?: string; multi?: boolean }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'board_edited', (op) => {
    const b = op.board
    if (input.name !== undefined) b.name = nameGiven(input.name, deps.db.flow.boards(), b.id)
    if (input.icon !== undefined) b.icon = input.icon ? iconGiven(input.icon) : undefined
    if (input.guide !== undefined) b.guide = text(input.guide, MAX_CARD_TEXT)
    if (input.multi !== undefined) b.multi = input.multi ? true : undefined
  })
}

// Every op on an archived board is refused, so what is at work on it stops here.
export function archiveBoard(deps: FlowDeps, actor: Actor, input: { boardId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'board_archived', (op) => {
    if (actor.kind !== 'person') throw new UserError(L('core.flow.ops.onlyPeople'))
    if (deps.db.flow.boards().length <= 1) throw new UserError(L('core.flow.board.lastBoard'))
    const cards = new Set(everyCard(deps, op.board.id).map((c) => c.id))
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
// What is here on a card changes with the stages: "it is with you" is worked out again.
const settleAll = (op: Op): void => {
  for (const c of op.world().cards) settle(op, c.id)
}

export function addStage(deps: FlowDeps, actor: Actor, input: { boardId: string; before?: string } & StagePatch & { name: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'stage_added', (op) => {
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

export function editStage(deps: FlowDeps, actor: Actor, input: { boardId: string; stageId: string } & StagePatch, now = Date.now()): BoardResult {
  let noLeads: string[] = []
  const out = changeRules(deps, actor, input.boardId, now, 'stage_edited', (op) => {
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

export function removeStage(deps: FlowDeps, actor: Actor, input: { boardId: string; stageId: string; to: string }, now = Date.now()): BoardResult {
  const noLeads: string[] = []
  const out = changeRules(deps, actor, input.boardId, now, 'stage_removed', (op) => {
    const b = op.board
    const gone = stageIn(op, input.stageId)
    const to = stageIn(op, input.to)
    if (gone.done) throw new UserError(L('core.flow.board.doneStageFixed'))
    if (to.id === gone.id) throw new UserError(L('core.flow.board.otherStage'))
    if (gone.start && !b.stages.some((s) => s.start && s.id !== gone.id)) throw new UserError(L('core.flow.board.needStart'))
    const cards = everyCard(deps, b.id)
    // Moved while the old stage is still on the board: arriving depends on where it comes from.
    for (const c of cards.filter((x) => x.stageId === gone.id && !x.archivedAt).sort((x, y) => x.position - y.position)) {
      moveInner(op, c.id, to)
      if (op.out.noLead) noLeads.push(op.out.noLead)
      delete op.out.noLead
    }
    b.stages = b.stages.filter((s) => s.id !== gone.id)
    for (const { id } of cards) {
      const c = op.card(id)
      const next = { ...c, ...(c.stageId === gone.id ? { stageId: to.id, ...(to.done ? { doneAt: c.doneAt ?? op.now } : {}) } : {}) }
      if (next.you?.to === gone.id) {
        const { to: _to, ...you } = next.you
        next.you = you
      }
      if (next.stageId !== c.stageId || next.you !== c.you) op.saveCard(next)
      for (const s of deps.db.flow.steps(id)) if (s.stageId === gone.id) {
        const { stageId: _s, ...step } = s
        op.saveStep(step)
      }
    }
    op.touch()
    settleAll(op)
    return { stageId: gone.id, to: to.id, name: gone.name }
  })
  return { ...out, ...(noLeads.length ? { noLeads } : {}) }
}

// The whole order, the end left where it is.
export function reorderStages(deps: FlowDeps, actor: Actor, input: { boardId: string; stageIds: string[] }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'stages_reordered', (op) => {
    const b = op.board
    const end = b.stages.find((s) => s.done)!
    const open = input.stageIds.filter((id) => id !== end.id)
    const given = open.map((id) => stageIn(op, id))
    const all = b.stages.filter((s) => !s.done)
    if (new Set(open).size !== all.length || given.length !== all.length || (input.stageIds.includes(end.id) && input.stageIds.at(-1) !== end.id)) throw new UserError(L('core.flow.board.wholeOrder', { names: openToReaders(deps.db, b, actor) ? all.map((s) => s.name).join(', ') : L('core.flow.tools.notListed') }))
    b.stages = [...given, end]
    op.touch()
    settleAll(op)
  })
}

// What is at work goes on; nothing new starts there until it is resumed or the time comes.
export function pauseStage(deps: FlowDeps, actor: Actor, input: { boardId: string; stageId: string; until?: number | null }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'stage_paused', (op) => {
    const s = stageIn(op, input.stageId)
    if (s.done) throw new UserError(L('core.flow.board.doneStageFixed'))
    const until = input.until ?? null
    if (until !== null && !(Number.isFinite(until) && until > op.now)) throw new UserError(L('core.flow.board.pauseInPast'))
    if (s.paused && s.paused.until === until) return
    s.paused = { at: op.now, until }
    return { stageId: s.id }
  })
}
export function resumeStage(deps: FlowDeps, actor: Actor, input: { boardId: string; stageId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'stage_resumed', (op) => {
    delete stageIn(op, input.stageId).paused
    return { stageId: input.stageId }
  })
}

// ---------- types, categories and fields ----------

const typeIn = (op: Op, id: string): FlowType => pick(op.board.types, id, (valid) => L('core.flow.ops.noSuchType', { valid }))
const categoryIn = (op: Op, id: string): FlowCategory => pick(op.board.categories, id, (valid) => L('core.flow.ops.noSuchCategory', { valid }))
const fieldIn = (op: Op, id: string): FlowField => pick(op.board.fields, id, (valid) => L('core.flow.ops.noSuchField', { valid }))

export function saveType(deps: FlowDeps, actor: Actor, input: { boardId: string; typeId?: string; name?: string; hint?: string; icon?: FlowIcon }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'type_saved', (op) => {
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
export function removeType(deps: FlowDeps, actor: Actor, input: { boardId: string; typeId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'type_removed', (op) => {
    const t = typeIn(op, input.typeId)
    op.board.types = op.board.types.filter((x) => x.id !== t.id)
    for (const c of everyCard(deps, op.board.id)) if (c.typeId === t.id) op.saveCard({ ...c, typeId: undefined })
    return { name: t.name }
  })
}

export function saveCategory(deps: FlowDeps, actor: Actor, input: { boardId: string; categoryId?: string; name?: string; color?: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'category_saved', (op) => {
    const b = op.board
    let c = input.categoryId ? categoryIn(op, input.categoryId) : undefined
    const name = input.name !== undefined || !c ? nameGiven(input.name, b.categories, c?.id) : c.name
    if (!c) b.categories.push((c = { id: randomUUID(), name, color: '#5d6470' }))
    c.name = name
    if (input.color !== undefined) c.color = colorGiven(input.color)
    return { categoryId: c.id }
  })
}
export function removeCategory(deps: FlowDeps, actor: Actor, input: { boardId: string; categoryId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'category_removed', (op) => {
    const c = categoryIn(op, input.categoryId)
    op.board.categories = op.board.categories.filter((x) => x.id !== c.id)
    for (const card of everyCard(deps, op.board.id)) if (card.categoryId === c.id) op.saveCard({ ...card, categoryId: undefined })
    for (const p of deps.db.flow.projects(op.board.id)) if (p.categoryId === c.id) deps.db.flow.saveProject({ ...p, categoryId: undefined })
    op.touch()
    return { name: c.name }
  })
}

export interface FieldPatch { name?: string; kind?: FieldKind; options?: string[]; hint?: string; show?: boolean }

// What no longer fits the field goes; what still reads as the new kind stays, written its way.
function cleanValues(op: Op, f: FlowField, was: FieldKind): void {
  // An id or a true/false would show as it is stored.
  const raw = was !== f.kind && (was === 'person' || was === 'yesno')
  for (const c of everyCard(op.deps, op.board.id)) {
    const had = c.vals[f.id]
    if (had === undefined) continue
    const vals = { ...c.vals }
    try {
      if (raw) delete vals[f.id]
      else vals[f.id] = fieldValue(op, f, String(had))
    } catch (e) {
      if (!(e instanceof UserError)) throw e
      delete vals[f.id]
    }
    if (vals[f.id] !== had) op.saveCard({ ...c, vals })
  }
}

export function saveField(deps: FlowDeps, actor: Actor, input: { boardId: string; fieldId?: string } & FieldPatch, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'field_saved', (op) => {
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
    if (input.options !== undefined) {
      const options = input.options.map((o) => oneLine(o, MAX_BOARD_NAME)).filter(Boolean)
      if (options.some((o, i) => options.findIndex((x) => sameName(x, o)) !== i)) throw new UserError(L('core.flow.board.sameOption'))
      f.options = options
    }
    if (f.kind !== 'choice') f.options = []
    else if (!f.options.length) throw new UserError(L('core.flow.board.needOptions'))
    if (input.hint !== undefined) f.hint = oneLine(input.hint, MAX_HINT)
    if (input.show !== undefined) f.show = !!input.show
    if (!made && JSON.stringify([f.kind, f.options]) !== was) cleanValues(op, f, kind)
    return { fieldId: f.id }
  })
}
export function removeField(deps: FlowDeps, actor: Actor, input: { boardId: string; fieldId: string }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'field_removed', (op) => {
    const f = fieldIn(op, input.fieldId)
    op.board.fields = op.board.fields.filter((x) => x.id !== f.id)
    for (const s of op.board.stages) s.need = s.need.filter((id) => id !== f.id)
    for (const c of everyCard(deps, op.board.id)) if (c.vals[f.id] !== undefined) {
      const { [f.id]: _v, ...vals } = c.vals
      op.saveCard({ ...c, vals })
    }
    return { name: f.name }
  })
}

// ---------- who gets in ----------

export interface AccessPatch {
  base?: 'edit' | 'view' | 'none'
  people?: Record<string, FlowRole | null> // null: back to the base
  agents?: 'all' | Record<string, FlowRole | null> // null: takes no part
}
const ROLES: FlowRole[] = ['admin', 'edit', 'view', 'none']

export function setAccess(deps: FlowDeps, actor: Actor, input: { boardId: string } & AccessPatch, now = Date.now()): BoardResult {
  const running: string[] = []
  const out = changeRules(deps, actor, input.boardId, now, 'access_changed', (op) => {
    const { db } = deps
    const b = op.board
    const team = db.agents().filter(isTeam)
    const who = (): string[] => [...db.people().filter((p) => canEdit(personRole(db, b, p.id))), ...team.filter((a) => canEdit(agentRole(db, b, a.id)))].map((x) => x.id)
    const before = who()
    const role = (v: FlowRole): FlowRole => {
      if (!ROLES.includes(v)) throw new UserError(L('core.flow.board.badRole'))
      return v
    }
    if (input.base !== undefined) {
      if (role(input.base) === 'admin') throw new UserError(L('core.flow.board.badRole'))
      b.access.base = input.base
    }
    for (const [id, r] of Object.entries(input.people ?? {})) {
      if (!db.person(id)) throw new UserError(L('core.flow.board.noSuchMember'))
      if (id === db.ownerId() && r !== 'admin') throw new UserError(L('core.flow.board.ownerStays'))
      if (r === null) delete b.access.people[id]
      else b.access.people[id] = role(r)
    }
    if (input.agents === 'all') b.access.agents = 'all'
    else if (input.agents) {
      // Naming one while all take part keeps the others in.
      const listed: Record<string, FlowRole> = b.access.agents === 'all' ? Object.fromEntries(team.map((a) => [a.id, 'edit' as const])) : b.access.agents
      for (const [id, r] of Object.entries(input.agents)) {
        if (!team.some((a) => a.id === id)) throw new UserError(L('core.flow.board.noSuchMember'))
        if (r === null) delete listed[id]
        else listed[id] = role(r)
      }
      b.access.agents = listed
    }
    op.touch()
    const after = who()
    const left = new Set(before.filter((id) => !after.includes(id)))
    // Their open cards are free for the others, but a session at work ends by itself first.
    for (const c of op.world().cards) {
      if (!c.lead || !left.has(c.lead) || stageOf(b, c.stageId)?.done) continue
      if (openWorksOf(op, c.id).some((x) => x.agentId === c.lead && x.state === 'going')) running.push(c.id)
      else setLead(op, op.card(c.id), undefined, false, true)
    }
    // A step of someone who is out falls to another: "it is with you" moves with it.
    settleAll(op)
  })
  return { ...out, ...(running.length ? { running } : {}) }
}

// The engine calls this when a session ends on a card of `running`: a lead that lost access lets go of it then.
export function freeLostLead(deps: FlowDeps, cardId: string, now = Date.now()): OpResult {
  const nothing: OpResult = { stopped: [], freed: [] }
  const card = deps.db.flow.card(cardId)
  const board = card && deps.db.flow.board(card.boardId)
  if (!card?.lead || card.archivedAt || !board || board.archivedAt || stageOf(board, card.stageId)?.done) return nothing
  const lead = card.lead
  if (canEdit(deps.db.agent(lead) ? agentRole(deps.db, board, lead) : personRole(deps.db, board, lead))) return nothing
  return runOp(deps, { id: deps.db.ownerId(), kind: 'person' }, { cardId }, now, (op) => {
    const c = op.card(cardId)
    if (op.world().isAgent(lead) && openWorksOf(op, c.id).some((x) => x.agentId === lead && x.state === 'going')) return
    setLead(op, c, undefined, false, true)
    op.out.card = c
    op.event = { what: 'dropped', cardId }
  }, { role: 'none' })
}

// ---------- hours and pace ----------

export function setPace(deps: FlowDeps, actor: Actor, input: { boardId: string; rhythm?: Rhythm; plan?: unknown; hold?: unknown }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input.boardId, now, 'pace_changed', (op) => {
    const bad = (): never => {
      throw new UserError(L('core.flow.board.badPace'))
    }
    const p = op.board.pace
    if (input.rhythm !== undefined) {
      if (!['stop', 'normal', 'fast'].includes(input.rhythm)) bad()
      p.rhythm = input.rhythm
      // A pace set by hand ends the change for a while.
      if (input.hold === undefined) p.hold = null
    }
    if (input.plan !== undefined) p.plan = readPlan(input.plan) ?? bad()
    if (input.hold !== undefined) p.hold = input.hold === null ? null : (readHold(input.hold) ?? bad())
    if (input.hold && p.hold!.until !== null && p.hold!.until <= op.now) throw new UserError(L('core.flow.board.pauseInPast'))
  })
}
