// How a rule of the board changes, whatever the rule: who may, on the board as they saw it, its version raised so agents
// are told again. And reading the names, colours and numbers that come (ops-board.ts, ops-access.ts).
import { UserError } from '../../shared/errors'
import type { FlowBoard, FlowIcon, FlowRole } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isPersonPicture } from '../../shared/person-picture'
import { need, oneLine, runOp, settle, type Op, type OpResult } from './ops-base'
import type { Actor, FlowDeps } from './world'

export const MAX_BOARD_NAME = 60

export interface BoardResult extends OpResult {
  board?: FlowBoard
  noLeads?: string[] // cards left with nobody: tell the board's admin
  running?: string[] // cards whose lead lost access while at work: freeLostLead when that session ends
  moved?: number // cards of a stage taken away that went to the other
  finished?: number // of them, the ones that finished by it
  unwaited?: string[] // steps that no longer wait for one that would only come later
  access?: { id: string; was: FlowRole; now: FlowRole }[] // whose place on the board changed
}
// `version`: the board's when the change was made ready; unset: whatever it is now.
export interface OnBoard { boardId: string; version?: number }

// ---------- reading what comes ----------

export const sameName = (a: string, b: string): boolean => key(a) === key(b)
const key = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

export const nameGiven = (v: unknown, others: { id: string; name: string }[], id?: string): string => {
  const name = need(oneLine(v, MAX_BOARD_NAME), L('core.flow.board.needName'))
  if (others.some((o) => o.id !== id && sameName(o.name, name))) throw new UserError(L('core.flow.board.nameTaken', { name }))
  return name
}
export const colorGiven = (v: unknown): string => {
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw new UserError(L('core.flow.board.badColor'))
  return v.toLowerCase()
}
export function iconGiven(v: unknown): FlowIcon {
  const i = v as Partial<{ k: string; v: string; c: string }> | null
  if (i?.k === 'img' && isPersonPicture(i.v)) return { k: 'img', v: i.v }
  if (i?.k === 'emoji' && typeof i.v === 'string' && i.v.trim() && i.v.length <= 16) return { k: 'emoji', v: i.v.trim() }
  if (i?.k === 'sym' && typeof i.v === 'string' && /^[a-z0-9-]{1,30}$/.test(i.v)) return { k: 'sym', v: i.v, c: colorGiven(i.c) }
  throw new UserError(L('core.flow.board.badIcon'))
}
export const count = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 999) throw new UserError(L('core.flow.board.badCount'))
  return v
}

// ---------- the one way a rule changes ----------

// An agent changes rules only from a conversation of its own: never in a card's session (roleOf looks at a card there,
// and these have none) nor woken from outside.
export function changeRules(deps: FlowDeps, actor: Actor, on: OnBoard, now: number, what: string, fn: (op: Op) => Record<string, unknown> | void): BoardResult {
  if (actor.kind === 'agent' && actor.session) throw new UserError(L('core.flow.board.notInCard'))
  let board: FlowBoard | undefined
  const out = runOp(deps, actor, { boardId: on.boardId }, now, (op) => {
    // Written over what someone else changed meanwhile, their change would be lost unseen.
    if (on.version !== undefined && on.version !== op.board.version) throw new UserError(L('core.flow.board.changedMeanwhile'))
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
// What is here on a card changes with the stages: "it is with you" is worked out again.
export const settleAll = (op: Op): void => {
  for (const c of op.world().cards) settle(op, c.id)
}
