// The tick's bookkeeping: what became of each session's turn, what the board's rules left for later, and who hears when
// the app stops asking. Everything is read from the database, so a restart changes nothing.
import { randomUUID } from 'node:crypto'
import { canEdit, goingWork, isSettled, stageOf, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam, type Task } from '../../shared/types'
import { areaHead } from '../delivery'
import { dmWith } from '../goals'
import { actorFor, BROKEN_REST, holds, lost, markOf, MAX_ASKS, MAX_BACKS, progressed, seenOf, stopWorks, type EngineDeps } from './engine-send'
import { look } from './engine-live'
import { freeLostLead } from './ops-board'
import { seatOwed } from './ops-move'
import { cardLabel } from './words-sight'
import { agentRole, loadWorld, withSessions } from './world'

const MIN = 60_000
export const ANSWER_WAIT = 15 * MIN // how long the answer to a person is waited for before the turn is judged
const NO_REPLY = 2 * MIN // a saved message with no reply and not in line is a broken one

// Saved, and said on the app's events, only when something changed: most ticks find nothing new.
export function keep(deps: EngineDeps, was: FlowWork, next: FlowWork, boardId?: string): void {
  if (JSON.stringify(was) === JSON.stringify(next)) return
  deps.db.flow.saveWork(next)
  if (boardId) deps.emit({ type: 'flow', boardId })
}

// ---------- the app stops asking ----------

// Nothing more is sent to this agent about this card until someone changes it.
export function giveUp(deps: EngineDeps, work: FlowWork, card: FlowCard, why: NonNullable<FlowWork['stuck']>['why'], now: number): FlowWork {
  // `told` empty: still owed. A person who stopped it needs no telling.
  return { ...work, ...(work.sent ? { sent: { ...work.sent, mark: markOf(deps.db, card) } } : {}), stuck: { at: now, told: '', why } }
}

// Told once: the head of the agent's area, else the person who asked for the card. A message to a head is one more
// send: not to one at work, one a tick each, and not while the board is stopped or out of hours.
export function tellStuck(deps: EngineDeps, boards: Map<string, FlowWorld>, busy: Set<string>): void {
  const { db } = deps
  for (const work of db.flow.openWorks()) {
    const stuck = work.stuck
    const card = stuck && !stuck.told && stuck.why !== 'stopped' ? db.flow.card(work.cardId) : undefined
    const w = card && boards.get(card.boardId)
    if (!card || !w || !stuck) continue
    try {
      const asker = card.askedBy
      const agent = db.agent(work.agentId)?.name ?? L('core.flow.words.someone')
      const reason = L(stuck.why === 'rounds' ? 'core.flow.engine.whyRounds' : 'core.flow.engine.whyNothing', { agent })
      const head = areaHead(db, { agentId: work.agentId, owner: asker } as Task)
      let told = asker
      if (head && head.id !== work.agentId) {
        if (busy.has(head.id) || w.rests?.has(head.id) || ['paused', 'stop', 'off'].includes(w.now.doing)) continue
        const label = cardLabel(db, { ...actorFor(card, head.id), session: undefined }, w, card)
        deps.send(dmWith(deps as unknown as Parameters<typeof dmWith>[0], head.id, asker), L('core.flow.engine.toHead', { reason, card: label }), undefined, asker, {
          id: randomUUID(), fresh: true, origin: 'board', board: { kind: 'other', cardId: card.id, title: card.title, by: 'board' }
        })
        busy.add(head.id)
        told = head.id
      } else deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.flow.engine.stuckTitle', { title: card.title }), body: reason, to: [asker], agentId: work.agentId, key: `flow:${card.id}:${work.agentId}:stuck` })
      keep(deps, work, { ...work, stuck: { ...stuck, told } }, card.boardId)
    } catch (e) {
      console.error('[flow] tell', card.id, e)
    }
  }
}

// Whether someone did something about a card the app had stopped asking about. An agent's comment doesn't count: two of
// them would keep waking each other.
function movedOn(deps: EngineDeps, work: FlowWork, card: FlowCard): boolean {
  const { db } = deps
  const since = work.stuck!.at
  if (work.sent && progressed(work.sent.mark, markOf(db, card))) return true
  if (db.flow.events({ cardId: card.id }).some((e) => e.at > since && !db.agent(e.by))) return true
  const conversationId = db.messageConversation(work.messageId)
  return !!conversationId && db.lastWordOfPerson(conversationId, work.messageId) > since
}

// ---------- one session ----------

// `worlds`: boards already read in this pass; settling moves no card, except to undo a lost send.
export function settleWork(deps: EngineDeps, saved: FlowWork, now: number, worlds: Map<string, FlowWorld>): void {
  const { db } = deps
  const card = db.flow.card(saved.cardId)
  const board = card && db.flow.board(card.boardId)
  const agent = db.agent(saved.agentId)
  if (!card || !board || !agent || !isTeam(agent) || agent.archived || card.archivedAt || board.archivedAt || stageOf(board, card.stageId)?.done) {
    keep(deps, saved, { ...saved, state: 'ended', endedAt: now, cut: now }, board?.id)
    return
  }
  let work = saved
  if (work.stuck && movedOn(deps, work, card)) {
    const { stuck: _s, ...free } = work
    work = { ...free, state: 'back', backs: 0, asks: 0 }
  }
  const put = (next: FlowWork): void => keep(deps, saved, next, board.id)
  const live = look(db, work, now)
  const sent = work.sent
  const heard = sent && { ...sent, heard: true as const }
  const { asked: _a, ...quiet } = work
  if (live.running) return put({ ...quiet, state: 'going', ...(heard ? { sent: heard } : {}) })
  if (live.queued) return put({ ...quiet, state: 'going' })
  const reply = live.reply
  const ended = reply ? (reply.run!.endedAt ?? reply.at) : 0
  // A question open with a person: it waits, and asking was progress.
  if (live.asking) return put({ ...work, state: 'waiting', asked: true, asks: 0, backs: 0, ...(reply ? { turnAt: ended } : {}), ...(heard ? { sent: heard } : {}) })
  // It will be back by itself: not a turn that came back with nothing.
  if (live.delegating || live.background) return put({ ...quiet, state: 'waiting' })

  const world = () => worlds.get(board.id) ?? worlds.set(board.id, loadWorld(db, board, deps.settings(), now)).get(board.id)!
  const undo = (): void => (lost(deps, work, now), void worlds.delete(board.id))
  // A session from the old board: nothing was asked of it here yet.
  if (!sent) return put(work.seen ? work : { ...work, state: work.state === 'going' ? 'waiting' : work.state, seen: seenOf(world(), card, work.agentId) })
  if (!reply) {
    if (work.state !== 'going' || now - sent.at < MIN) return put(work)
    if (!db.message(sent.id)) return undo()
    if (now - sent.at < NO_REPLY) return
    return put({ ...work, state: 'back', turnAt: now, restUntil: now + BROKEN_REST, asks: Math.max(0, (work.asks ?? 0) - 1), seen: seenOf(world(), card, work.agentId) })
  }
  if (work.state !== 'going' && !work.asked && (work.turnAt ?? 0) >= ended) return put(work)
  // A person wrote after that reply: the answer to them is on its way.
  if (live.owed && now - live.owed < ANSWER_WAIT) return put(work)

  const w = world()
  const mark = markOf(db, card)
  const { restUntil: _r, ...rest } = quiet
  const turn: FlowWork = { ...rest, state: 'waiting', turnAt: Math.max(ended, sent.at), sent: { ...sent, heard: true, mark }, seen: seenOf(w, card, work.agentId) }
  const status = reply.run!.status
  // Stopped by a person, it stays stopped until someone acts; ended by the app, it just waits.
  if (status === 'stopped') return put(reply.run!.cancelled ? turn : giveUp(deps, turn, card, 'stopped', now))
  // Broken, or out of quota or budget: that says nothing about the work.
  if (status !== 'done') return put({ ...turn, state: 'back', restUntil: now + BROKEN_REST, asks: Math.max(0, (work.asks ?? 0) - 1) })

  const held = holds(w, card, work.agentId)
  if (progressed(sent.mark, mark) || reply.run!.cancelled) return put({ ...turn, state: held ? 'waiting' : 'back', asks: 0, backs: 0 })
  if (held) return put(turn)
  // A person talking to it in the thread isn't the app asking: an answer with no work done counts for nothing.
  const to = reply.run!.replyTo ? db.message(reply.run!.replyTo) : undefined
  if (to?.author.kind === 'person' && to.origin !== 'board') return put({ ...turn, state: 'back' })
  const next: FlowWork = { ...turn, state: 'back', backs: work.backs + 1 }
  if (next.stuck) return put(next)
  if (next.backs >= MAX_BACKS) return put(giveUp(deps, next, card, 'backs', now))
  if ((next.asks ?? 0) >= MAX_ASKS) return put(giveUp(deps, next, card, 'asks', now))
  put(next)
}

// ---------- what a board owes ----------

function tellAdmins(deps: EngineDeps, card: FlowCard): void {
  const { db } = deps
  const board = db.flow.board(card.boardId)!
  const admins = db.people().filter((p) => p.id === db.ownerId() || board.access.people[p.id] === 'admin').map((p) => p.id)
  deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.flow.engine.noLeadTitle', { title: card.title }), body: L('core.flow.engine.noLeadBody'), to: admins, key: `flow:${card.id}:nolead` })
}

// What the rules left for later: a seat owed, a lead that lost access, a card nobody has.
export function tidyBoard(deps: EngineDeps, boardId: string, now: number, worlds: Map<string, FlowWorld>): void {
  const { db } = deps
  const board = db.flow.board(boardId)!
  // Settling may have ended and rested sessions; the cards it read are still right.
  const had = worlds.get(boardId)
  const w = had ? withSessions(db, had) : loadWorld(db, board, deps.settings(), now)
  worlds.set(boardId, w)
  const moved = (): void => void worlds.delete(boardId)
  for (const c of w.cards) {
    try {
      if (c.reseat && !goingWork(w, c.id, c.lead)) (moved(), stopWorks(deps, seatOwed(deps, c.id, now).stopped))
      else if (c.lead && !isSettled(board, c) && !w.canWork(c.lead)) (moved(), stopWorks(deps, freeLostLead(deps, c.id, now).stopped))
      const card = db.flow.card(c.id)!
      if (card.noLead === 'new') {
        const { noLead: _n, ...rest } = card
        if (!card.lead) tellAdmins(deps, card)
        db.flow.saveCard(card.lead ? rest : { ...rest, noLead: 'told' })
        moved()
      }
    } catch (e) {
      console.error('[flow] tidy', c.id, e)
    }
  }
  // An agent taken off the board keeps no session there once its reply is over.
  for (const x of w.works)
    if (x.state !== 'going' && !canEdit(agentRole(db, board, x.agentId))) (moved(), keep(deps, x, { ...x, state: 'ended', endedAt: now }, boardId))
}
