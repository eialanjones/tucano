// What the runner needs from the new board for one reply: who the agent acts for there, which tools it gets, what a
// call does and says, and whether the turn may use anything personal of who asked for the card.
import type { FlowCard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { flowOn, type Message, type Step } from '../../shared/types'
import type { Origin } from '../../shared/attention'
import type { Method } from '../../shared/rpc'
import type { Docs } from '../docs'
import type { ToolDef } from '../gateway'
import { applyEffects, canStartHere, openSession, type EngineDeps } from './engine'
import { workOfMessage } from './engine-live'
import { boardsFor, cardFor, type ToolCtx } from './tools-base'
import { cardToolsFor, runCardTool } from './tools'
import { FLOW_CARD_TOOLS } from './tools-defs'
import { FLOW_BOARD_TOOLS, runBoardTool } from './tools-board'
import { PLAN_TOOL, plannedBy, runPlanTool } from './tools-plan'
import { cardBrief } from './words-card'
import { sharedCard } from './shared-card'
import { cardLabel } from './words-sight'
import { loadWorld, roleOf, type Actor } from './world'

export { noteGoOn, noteTurnEnd, noteTurnStart, flowTick, type EngineDeps } from './engine'
export { sharedCard } from './shared-card'

// Their names are taken while the board is on: no connector's tool answers to one.
export const FLOW_TOOL_NAMES = [...FLOW_CARD_TOOLS, ...FLOW_BOARD_TOOLS, PLAN_TOOL].map((t) => t.name)
// All that work nobody asked for may do with the board.
const READS = new Set(['ver_quadro', 'ver_cartao', 'projeto'])
// `projeto` reads and writes: which one is in its action.
const looks = (name: string, args: Record<string, unknown>): boolean => (name === 'plano' && args['acao'] === 'ver') || (READS.has(name) && (name !== 'projeto' || args['acao'] === 'ver'))
const LABELS: Record<string, () => string> = {
  ver_quadro: () => L('core.flow.run.lookedAtBoard'),
  ver_cartao: () => L('core.flow.run.lookedAtCard'),
  criar_cartao: () => L('core.flow.run.createdCard'),
  editar_cartao: () => L('core.flow.run.editedCard'),
  assumir_cartao: () => L('core.flow.run.tookCard'),
  andamento_cartao: () => L('core.flow.run.gaveNews'),
  mover_cartao: () => L('core.flow.run.movedCard'),
  comentar_cartao: () => L('core.flow.run.commented'),
  projeto: () => L('core.flow.run.project'),
  plano: () => L('core.flow.planner.usedPlan'),
  configurar_quadro: () => L('core.flow.run.boardRules')
}

export interface FlowFacts {
  msg: Message // the reply being written
  agentId: string
  conversationId: string
  readers: string[] // who reads this conversation
  requester: string // '': several people's
  askers: string[] // those several
  routine?: { for?: string | undefined } // a routine's run: its person, none for the team's
  origin: Origin
  outside: boolean // woken from out of the team
  own: boolean // nobody asked for this work
  docs?: Docs | undefined
}

export interface FlowReply {
  tools: ToolDef[]
  reads: (name: string) => boolean // may be called in work nobody asked for
  has: (name: string) => boolean
  heard: (personId: string) => void // someone wrote into the running reply
  brief: string | undefined // the card, for a reply in its thread that the board didn't send
  call: (name: string, args: Record<string, unknown>) => { reply: string; error?: true; step: Omit<Step, 'id'> }
}

export function flowReply(deps: EngineDeps, facts: FlowFacts): FlowReply | undefined {
  const { db } = deps
  if (!flowOn(deps.settings())) return undefined
  const { msg, agentId, conversationId, origin, outside, own } = facts
  // Read once: a session the reply itself ends is still its session to the end.
  const work = workOfMessage(db, msg)
  const card = work && db.flow.card(work.cardId)
  // The agent's own say on the card: only in a turn the board sent.
  const session = card && work.state !== 'ended' && origin === 'board' && !outside ? card.id : undefined
  const heard = new Set<string>()

  // Who it answers to, the first asker ahead. Someone who writes into the reply is one more: nobody has the agent do
  // what they can't.
  const base = facts.routine ? [facts.routine.for] : facts.requester ? [facts.requester] : facts.askers.length ? facts.askers : ['']
  const actor = (): Actor => {
    const [who, ...also] = [...new Set([...base, ...heard])]
    const others = also.filter((id): id is string => id !== undefined)
    return {
      id: agentId, kind: 'agent', readers: facts.readers,
      ...(who !== undefined ? { for: who } : {}),
      ...(others.length ? { also: others } : {}),
      ...(session && !heard.size ? { session } : {}),
      ...(outside ? { outside: true } : {}),
      ...(sharedCard(db, msg.id) ? { shared: true } : {}),
      ...(origin === 'person' && !facts.routine ? { asked: true } : {})
    }
  }
  // A card taken here is worked on here only in the agent's DM with who asked, in a thread that is no other card's.
  const here = (c: FlowCard): boolean => {
    const root = db.flow.workByMessage(msg.threadId ?? msg.id)
    return canStartHere(db, c, conversationId, agentId) && (!root || root.cardId === c.id)
  }
  const context = (): ToolCtx => ({ deps, actor: actor(), now: Date.now(), here, ...(own ? { reads: true } : {}), ...(facts.docs ? { docs: facts.docs } : {}) })

  const start = context()
  const offered = cardToolsFor(start)
  if (!outside && offered.length) {
    const roles = boardsFor(start).map((b) => roleOf(db, b, start.actor))
    offered.push(...FLOW_BOARD_TOOLS.filter((t) => (t.name === 'projeto' ? roles.some((r) => r !== 'none') : !start.actor.session && roles.includes('admin'))))
  }
  if (plannedBy(start).length) offered.push(PLAN_TOOL)
  const tools = own ? offered.filter((t) => READS.has(t.name)) : offered
  const names = new Set(tools.map((t) => t.name))

  let brief: string | undefined
  const board = card && db.flow.board(card.boardId)
  if (card && board && origin !== 'board' && !outside && names.has('ver_cartao'))
    brief = `${L('core.flow.run.thisThread')}\n\n${cardBrief(db, start.actor, loadWorld(db, board, deps.settings()), card, { docs: facts.docs })}`

  const labelOf = (ctx: ToolCtx, ref: unknown): string => {
    try {
      const found = cardFor(ctx, ref)
      return cardLabel(db, ctx.actor, found.world, found.card)
    } catch {
      return ''
    }
  }

  return {
    tools,
    brief,
    reads: (name) => names.has(name) && READS.has(name),
    // Offered or not: in work nobody asked for, a call to one of the board's is answered here, and refused.
    has: (name) => names.has(name) || (own && FLOW_TOOL_NAMES.includes(name)),
    heard: (id) => void heard.add(id),
    call: (name, args) => {
      const ctx = context()
      const look = looks(name, args)
      const label = name === 'projeto' && look ? L('core.flow.run.readProject') : (LABELS[name]?.() ?? name)
      if (!names.has(name) || (own && !looks(name, args))) return { reply: L('core.runs.notInWorkNobodyAskedFor', { me: deps.settings().workspaceName }), error: true, step: { label, detail: '', status: 'error' } }
      const out = name === 'plano' ? runPlanTool(ctx, args, deps.notice) : name === 'projeto' || name === 'configurar_quadro' ? runBoardTool(ctx, name, args) : runCardTool(ctx, name, args)
      const away = out.effects.some((r) => r.event?.what === 'archived')
      // Before the engine hears of it: it would otherwise start the card somewhere else.
      for (const r of out.effects) {
        const started = r.started && db.flow.card(r.started.cardId)
        if (started && r.started!.agentId === agentId && here(started)) openSession(deps, { cardId: started.id, agentId, messageId: msg.threadId ?? msg.id })
      }
      if (out.effects.length) applyEffects(deps, out.effects)
      // As far as who reads this conversation may know the card.
      const made = out.effects.find((r) => r.card)?.card
      const ref = made?.id ?? (Array.isArray(args['cartoes']) ? args['cartoes'][0] : args['cartao'])
      const detail = name === 'ver_quadro' || ref === undefined ? '' : labelOf(ctx, ref)
      return {
        reply: out.reply,
        ...(out.error ? { error: true as const } : {}),
        step: { label: away ? L('core.flow.run.archivedCard') : label, detail, status: out.error ? 'error' : 'done', ...(out.error ? { error: out.reply } : {}), ...(look ? { work: 'look' as const } : {}) }
      }
    }
  }
}

// ---------- the old board, frozen while the new one is on ----------

// Every call that changes a task, goal or card of the old board, or sends an agent to one. Looking stays.
const OLD_BOARD = new Set<Method>([
  'saveTask', 'removeTask', 'startTask', 'claimTasks', 'acceptTask', 'repeatTask', 'returnTask', 'retryDispatch',
  'saveCard', 'archiveCard', 'setTaskCard', 'splitTask', 'mergeCards', 'setPriority', 'placeCard', 'addCardNote', 'removeCardNote', 'linkDoc', 'unlinkDoc', 'setBoardTarget',
  'cardDraftAsk', 'cardDraftMake',
  'saveGoal', 'removeGoal', 'focusGoal', 'saveEpic', 'removeEpic', 'addReading',
  'decideDelivery', 'deliverTask', 'askDelivery', 'extendWait', 'wakeTask', 'trainLeft', 'setTrainWait',
  'myTaskDone', 'myTaskCant', 'myTaskMove', 'myTaskPass', 'takeTask', 'openGuide', 'finishGuide', 'askGuideAgain'
])
export const oldBoardCall = (method: Method): boolean => OLD_BOARD.has(method)
