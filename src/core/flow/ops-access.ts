// Who gets in on a board, and its hours and pace.
import { UserError } from '../../shared/errors'
import { canEdit, offered, stageOf } from '../../shared/flow/rules'
import type { FlowRole } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam, type Rhythm } from '../../shared/types'
import { readHold, readPlan } from '../board-pace'
import { openWorksOf, runOp, timeOf, type Op, type OpResult } from './ops-base'
import { setLead } from './ops-card'
import { changeRules, settleAll, type BoardResult, type OnBoard } from './ops-rules'
import { agentRole, personRole, type Actor, type FlowDeps } from './world'

// ---------- who gets in ----------

export interface AccessPatch {
  base?: 'edit' | 'view' | 'none'
  people?: Record<string, FlowRole | null> // null: back to the base
  agentBase?: 'edit' | 'view' | 'none'
  agents?: Record<string, FlowRole | null> // null: back to the base
}
const ROLES: FlowRole[] = ['admin', 'edit', 'view', 'none']

export function setAccess(deps: FlowDeps, actor: Actor, input: OnBoard & AccessPatch, now = Date.now()): BoardResult {
  const running: string[] = []
  const noLeads: string[] = []
  let access: NonNullable<BoardResult['access']> = []
  const out = changeRules(deps, actor, input, now, 'access_changed', (op) => {
    const { db } = deps
    const b = op.board
    const team = db.agents().filter(isTeam)
    const roles = (): Map<string, FlowRole> => new Map([...db.people().map((p) => [p.id, personRole(db, b, p.id)] as const), ...team.map((a) => [a.id, agentRole(db, b, a.id)] as const)])
    const before = roles()
    const role = (v: FlowRole): FlowRole => {
      if (!ROLES.includes(v)) throw new UserError(L('core.flow.board.badRole'))
      return v
    }
    for (const key of ['base', 'agentBase'] as const) {
      const v = input[key]
      if (v === undefined) continue
      if (role(v) === 'admin') throw new UserError(L('core.flow.board.badRole'))
      b.access[key] = v
    }
    for (const [id, r] of Object.entries(input.people ?? {})) {
      if (!db.person(id)) throw new UserError(L('core.flow.board.noSuchMember'))
      if (id === db.ownerId() && r !== 'admin') throw new UserError(L('core.flow.board.ownerStays'))
      if (r === null) delete b.access.people[id]
      else b.access.people[id] = role(r)
    }
    for (const [id, r] of Object.entries(input.agents ?? {})) {
      if (!team.some((a) => a.id === id)) throw new UserError(L('core.flow.board.noSuchMember'))
      if (r === null) delete b.access.agents[id]
      else b.access.agents[id] = role(r)
    }
    op.touch()
    access = [...roles()].flatMap(([id, r]) => (r === before.get(id) ? [] : [{ id, was: before.get(id)!, now: r }]))
    const left = new Set(access.filter((x) => canEdit(x.was) && !canEdit(x.now)).map((x) => x.id))
    // Their open cards are free for the others, but a session at work ends by itself first.
    for (const c of op.world().cards) {
      if (!c.lead || !left.has(c.lead) || stageOf(b, c.stageId)?.done) continue
      if (openWorksOf(op, c.id).some((x) => x.agentId === c.lead && x.state === 'going')) running.push(c.id)
      else if (letGo(op, c.id)) noLeads.push(c.id)
    }
    // A step of someone who is out falls to another: "it is with you" moves with it.
    settleAll(op)
  })
  return { ...out, access, ...(running.length ? { running } : {}), ...(noLeads.length ? { noLeads } : {}) }
}

// Without its lead. True when nobody would take it by itself: it is marked, for the board's admins to be told.
function letGo(op: Op, cardId: string): boolean {
  setLead(op, op.card(cardId), undefined, false, true)
  const c = op.card(cardId)
  if (c.suggestedBy || offered(op.world(), c)) return false
  op.saveCard({ ...c, noLead: 'new' })
  return true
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
    if (letGo(op, cardId)) op.out.noLead = cardId
    op.out.card = op.card(cardId)
    op.event = { what: 'dropped', cardId }
  }, { role: 'none' })
}

// ---------- hours and pace ----------

export function setPace(deps: FlowDeps, actor: Actor, input: OnBoard & { rhythm?: Rhythm; plan?: unknown; hold?: unknown }, now = Date.now()): BoardResult {
  return changeRules(deps, actor, input, now, 'pace_changed', (op) => {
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
    if (input.hold && (timeOf(p.hold!.until) ?? Infinity) <= op.now) throw new UserError(L('core.flow.board.pauseInPast'))
  })
}
