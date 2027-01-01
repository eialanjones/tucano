// The tick's bookkeeping: what became of each session's turn, what the board's rules left for later, and who hears when
// the app stops asking. Everything is read from the database, so a restart changes nothing.
import { randomUUID } from 'node:crypto'
import { canEdit, doerOf, focusOn, goingWork, inPlan, isHalted, isSettled, seesBoard, stageOf, stepsFor, stepWaits, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isNextSteps, questionsOf } from '../../shared/questions'
import { isTeam, type Task } from '../../shared/types'
import { areaHead } from '../delivery'
import { dmWith } from '../goals'
import { actorFor, BROKEN_RESTS, holds, lost, markOf, MAX_ASKS, MAX_BACKS, MAX_BROKE, moveOn, seenOf, stopWorks, type EngineDeps } from './engine-send'
import { look } from './engine-live'
import { goOn, haltCard, isIts } from './halt'
import { freeLostLead } from './ops-board'
import { seatOwed } from './ops-move'
import { cardLabel, sightOf } from './words-sight'
import { countStall, meant, newsSince, STALL_MAX } from './stalled'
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
export function giveUp(deps: Pick<EngineDeps, 'db'>, work: FlowWork, card: FlowCard, why: NonNullable<FlowWork['stuck']>['why'], now: number): FlowWork {
  // `told` empty: still owed. A person who stopped it needs no telling.
  return { ...work, ...(work.sent ? { sent: { ...work.sent, mark: markOf(deps.db, card) } } : {}), stuck: { at: now, told: '', why } }
}

// A turn that ended by something going wrong says nothing about the work: it is tried again after a rest, longer each
// time, and given up on when it keeps happening. A reply that ends well starts the count over.
function broken(deps: EngineDeps, work: FlowWork, card: FlowCard, now: number): FlowWork {
  const broke = (work.broke ?? 0) + 1
  const next: FlowWork = { ...work, state: 'back', broke, asks: Math.max(0, (work.asks ?? 0) - 1), restUntil: now + (BROKEN_RESTS[broke - 1] ?? BROKEN_RESTS.at(-1)!) }
  return broke >= MAX_BROKE ? giveUp(deps, next, card, 'broke', now) : next
}

// Why the app stopped asking, for who is told: a head by message, a person on their list (needs.ts).
export function stuckReason(db: EngineDeps['db'], work: FlowWork): string {
  const agent = db.agent(work.agentId)?.name ?? L('core.flow.words.someone')
  const why = work.stuck?.why
  return why === 'stalled' ? L('core.flow.engine.whyStalled', { agent }) : why === 'rounds' ? L('core.flow.engine.whyRounds', { agent }) : why === 'broke' ? L('core.flow.engine.whyBroke', { agent, n: MAX_BROKE }) : L('core.flow.engine.whyNothing', { agent })
}

// Left once to someone: the head of the agent's area, else the person who asked for the card, who only gets the mark here:
// their list and its notice are read off it (needs.ts). A message to a head is one more
// send: not to one at work, one a tick each, and not while the board is stopped or out of hours.
export function tellStuck(deps: EngineDeps, boards: Map<string, FlowWorld>, busy: Set<string>): void {
  const { db } = deps
  for (const work of db.flow.openWorks()) {
    const stuck = work.stuck
    const card = stuck && !stuck.told && stuck.why !== 'stopped' ? db.flow.card(work.cardId) : undefined
    const w = card && boards.get(card.boardId)
    // One a person stopped stands still because they want it to.
    if (!card || !w || !stuck || isHalted(card, work.agentId)) continue
    // Nobody is told of a stalled one: the planner reads it.
    if (stuck.why === 'stalled' && focusOn(w.board)) continue
    try {
      const asker = card.askedBy
      const reason = stuckReason(db, work)
      // Someone who no longer sees the board hears nothing of it, and a head would answer in a conversation of theirs.
      const sees = seesBoard(w, asker)
      const head = sees ? areaHead(db, { agentId: work.agentId, owner: asker } as Task) : undefined
      let told = asker
      if (head && head.id !== work.agentId) {
        if (busy.has(head.id) || w.rests?.has(head.id) || ['paused', 'stop', 'off'].includes(w.now.doing)) continue
        const reader = { ...actorFor(card, head.id), session: undefined }
        const label = cardLabel(db, reader, w, card)
        deps.send(dmWith(deps as unknown as Parameters<typeof dmWith>[0], head.id, asker), L('core.flow.engine.toHead', { reason, card: label }), undefined, asker, {
          id: randomUUID(), fresh: true, origin: 'board', board: { kind: 'other', cardId: card.id, title: sightOf(db, reader, w).card(card) ? card.title : label, by: 'board' }
        })
        busy.add(head.id)
        told = head.id
      }
      keep(deps, work, { ...work, stuck: { ...stuck, told } }, card.boardId)
    } catch (e) {
      console.error('[flow] tell', card.id, e)
    }
  }
}

// Whether someone did something about a card the app had stopped asking about. An agent's comment doesn't count: two of
// them would keep waking each other, and what the app writes by itself (news of a change) is no one's act: news that ends
// a wait is progress on the card already. Stopped by a person, only being told to go on counts: who stopped it to fix the text
// doesn't want it running halfway through. Pressing it or giving it the card lifts the stop right there (halt.ts), so
// what is left to look for is a word written to it.
function movedOn(deps: EngineDeps, work: FlowWork, card: FlowCard): boolean {
  const { db } = deps
  const since = work.stuck!.at
  const stopped = work.stuck!.why === 'stopped'
  const board = db.flow.board(card.boardId)!
  if (!stopped && work.sent && moveOn(board, card, work.agentId)(work.sent.mark, markOf(db, card))) return true
  // With the plan on a changed wait releases nothing: news of a change has to be looked for.
  if (!stopped && inPlan(board, card, work.agentId) && newsSince(db, card.id, since)) return true
  if (!stopped && db.flow.events({ cardId: card.id }).some((e) => e.at > since && e.by !== 'app' && !db.agent(e.by) && meant(e, work.agentId))) return true
  const conversationId = db.messageConversation(work.messageId)
  return !!conversationId && db.lastWordOfPerson(conversationId, work.messageId) > since
}

// Stopped on the card and told to go on before that reply had ended: the stop is over for this agent. `since`: the reply's
// start or, when it was tried again after that stop, that moment: another stop of it is a new one.
const wentOn = (db: EngineDeps['db'], card: FlowCard, agentId: string, since: number): boolean =>
  !isHalted(card, agentId) && db.flow.events({ cardId: card.id }).some((e) => e.at >= since && e.what === 'stopped' && (e.data?.['agents'] as string[] | undefined)?.includes(agentId))

// ---------- one session ----------

// `worlds`: boards already read in this pass; settling changes no card, except to undo a lost send, for a person's stop and
// to count a stalled one.
export function settleWork(deps: EngineDeps, saved: FlowWork, now: number, worlds: Map<string, FlowWorld>): void {
  const { db } = deps
  let card = db.flow.card(saved.cardId)
  const board = card && db.flow.board(card.boardId)
  const agent = db.agent(saved.agentId)
  if (!card || !board || !agent || !isTeam(agent) || agent.archived || card.archivedAt || board.archivedAt || stageOf(board, card.stageId)?.done) {
    keep(deps, saved, { ...saved, state: 'ended', endedAt: now, cut: now }, board?.id)
    return
  }
  let work = saved
  if (work.stuck && movedOn(deps, work, card)) {
    if (work.stuck.why === 'stopped') {
      goOn(db, card.id, work.agentId, isIts(worlds.get(board.id) ?? loadWorld(db, board, deps.settings(), now), card, work.agentId))
      card = db.flow.card(card.id)!
      worlds.delete(board.id)
    }
    const { stuck: _s, broke: _b, restUntil: _r, ...free } = work
    if (card.stalled) {
      const { stalled: _n, ...clear } = card
      db.flow.saveCard((card = clear))
      worlds.delete(board.id)
    }
    work = { ...free, state: 'back', backs: 0, asks: 0 }
  }
  const put = (next: FlowWork): void => keep(deps, saved, next, board.id)
  const live = look(db, work, now)
  const sent = work.sent
  const heard = sent && { ...sent, heard: true as const }
  const { asked: _a, ...quiet } = work
  // Stopped by a person, what still runs is on its way out and what is in line won't begin (stillWanted).
  if ((live.running || live.queued) && work.stuck?.why === 'stopped') return put({ ...quiet, state: 'waiting' })
  if (live.running) return put({ ...quiet, state: 'going', ...(heard ? { sent: heard } : {}) })
  if (live.queued) return put({ ...quiet, state: 'going' })
  const reply = live.reply
  const ended = reply ? (reply.run!.endedAt ?? reply.at) : 0
  // The reply a person's stop ended, or one that was in line behind it, says nothing new.
  if (work.stuck?.why === 'stopped' && reply?.run!.status === 'stopped') return put({ ...quiet, state: 'waiting', turnAt: Math.max(ended, work.turnAt ?? 0) })
  // A question open with a person: it waits, and asking was progress.
  if (live.asking) return put({ ...work, state: 'waiting', asked: true, asks: 0, backs: 0, ...(reply ? { turnAt: ended } : {}), ...(heard ? { sent: heard } : {}) })
  // Out of its plan: the reply tries again by itself then, and nothing else is sent to this agent before that.
  if (live.retriesAt) return put({ ...quiet, state: 'waiting', restUntil: live.retriesAt, ...(heard ? { sent: heard } : {}) })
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
    return put(broken(deps, { ...work, turnAt: now, seen: seenOf(world(), card, work.agentId) }, card, now))
  }
  if (work.state !== 'going' && !work.asked && (work.turnAt ?? 0) >= ended) return put(work)
  // A person wrote after that reply: the answer to them is on its way.
  if (live.owed && now - live.owed < ANSWER_WAIT) return put(work)

  const w = world()
  const mark = markOf(db, card)
  const { restUntil: _r, ...rest } = quiet
  const turn: FlowWork = { ...rest, state: 'waiting', turnAt: Math.max(ended, sent.at), sent: { ...sent, heard: true, mark }, seen: seenOf(w, card, work.agentId) }
  const status = reply.run!.status
  // Stopped by a person, or its question dismissed by one, it stays stopped until someone acts. A question the app closed
  // for lack of an answer isn't that: the agent is called again there.
  const asked = questionsOf(reply.run)
  const dismissed = status === 'done' && reply.run!.cancelled && !reply.run!.staleClosed && (asked.length ? !asked.every(isNextSteps) : work.asked)
  if (status === 'stopped' && wentOn(db, card, work.agentId, Math.max(reply.at, work.turnAt ?? 0))) return put({ ...turn, state: 'back' })
  if (dismissed || (status === 'stopped' && !reply.run!.cancelled)) {
    // As the card's own Stop, unless another agent is at work on it: only this one was stopped then.
    haltCard(db, card.id, [work.agentId], now, !db.flow.works(card.id).some((x) => x.agentId !== work.agentId && x.state === 'going'))
    worlds.delete(board.id)
    return put(giveUp(deps, turn, card, 'stopped', now))
  }
  // Broken, out of quota or budget, or ended by the app itself.
  if (status !== 'done') return put(broken(deps, turn, card, now))
  delete turn.broke

  const held = holds(w, card, work.agentId)
  const planned = inPlan(board, card, work.agentId)
  const stall = planned ? countStall(db, card, work, sent, mark, now) : undefined
  if (stall?.changed) {
    card = stall.card
    worlds.delete(board.id)
  }
  // A ready step left behind: once in a session it is called again at once.
  const again = (next: FlowWork): FlowWork => (inPlan(board, card!, work.agentId) && !next.again && next.state === 'back' && stepsFor(w, card!, work.agentId).some((s) => !stepWaits(w, s)) ? { ...next, again: 'due' } : next)
  if (moveOn(board, card, work.agentId)(sent.mark, mark) || stall?.dated) return put(again({ ...turn, state: held ? 'waiting' : 'back', asks: 0, backs: 0 }))
  if (stall && (card.stalled?.n ?? 0) >= STALL_MAX && stall.counted) return put(giveUp(deps, turn, card, 'stalled', now))
  const fresh: FlowWork = stall?.waited ? { ...turn, asks: 0, backs: 0 } : turn
  if (held) return put(fresh)
  // A person talking to it in the thread isn't the app asking: an answer with no work done counts for nothing.
  const to = reply.run!.replyTo ? db.message(reply.run!.replyTo) : undefined
  if (to?.author.kind === 'person' && to.origin !== 'board') return put({ ...fresh, state: 'back' })
  const next: FlowWork = { ...fresh, state: 'back', backs: (stall?.waited ? 0 : work.backs) + 1 }
  if (next.stuck) return put(next)
  if (next.backs >= MAX_BACKS) return put(giveUp(deps, next, card, 'backs', now))
  if ((next.asks ?? 0) >= MAX_ASKS) return put(giveUp(deps, next, card, 'asks', now))
  put(again(next))
}

// ---------- what a board owes ----------

// What the rules left for later: a seat owed, a lead that lost access. A card nobody has, or whose asker lost the board, is
// marked here, and the board's admins read it on their list (needs.ts).
export function tidyBoard(deps: EngineDeps, boardId: string, now: number, worlds: Map<string, FlowWorld>): void {
  const { db } = deps
  const board = db.flow.board(boardId)!
  // Settling may have ended and rested sessions; the cards it read are still right.
  const had = worlds.get(boardId)
  const w = had ? withSessions(db, had) : loadWorld(db, board, deps.settings(), now)
  worlds.set(boardId, w)
  const moved = (): void => void worlds.delete(boardId)
  let marked = false
  for (const c of w.cards) {
    try {
      if (c.reseat && !goingWork(w, c.id, c.lead)) (moved(), stopWorks(deps, seatOwed(deps, c.id, now).stopped))
      else if (c.lead && !isSettled(board, c) && !w.canWork(c.lead)) (moved(), stopWorks(deps, freeLostLead(deps, c.id, now).stopped))
      const card = db.flow.card(c.id)!
      if (card.noLead === 'new') {
        const { noLead: _n, ...rest } = card
        db.flow.saveCard(card.lead ? rest : { ...rest, noLead: 'told' })
        marked = true
        moved()
      }
      // Who asked can't see the board any more: no agent goes on with it, unlike a card a person does.
      const away = !seesBoard(w, card.askedBy) && !isSettled(board, card) && !card.suggestedBy && !(card.lead && w.isPerson(card.lead))
      if (away !== !!card.askerOut) {
        const { askerOut: _o, ...rest } = db.flow.card(c.id)!
        db.flow.saveCard(away ? { ...rest, askerOut: true } : rest)
        marked = true
        moved()
      }
    } catch (e) {
      console.error('[flow] tidy', c.id, e)
    }
  }
  // A step whose holder can't work here may be a person's meanwhile (rules.ts, doerOf): since when, for them to be told.
  for (const read of w.steps) {
    if (read.doneAt || (!read.fell && (!read.who || w.canWork(read.who)))) continue
    const s = db.flow.step(read.id)
    const c = db.flow.card(read.cardId)
    if (!s || !c) continue
    const id = isSettled(board, c) ? undefined : doerOf(w, c, s)
    const doer = id && w.isPerson(id) ? id : undefined // an agent is told by its turn
    if (s.fell?.to === doer) continue
    const { fell: _f, ...rest } = s
    db.flow.saveStep(doer && s.who && doer !== s.who ? { ...rest, fell: { to: doer, at: now, from: s.who } } : rest)
    marked = true
    moved()
  }
  if (marked) deps.emit({ type: 'flow', boardId })
  // An agent taken off the board keeps no session there once its reply is over.
  for (const x of w.works)
    if (x.state !== 'going' && !canEdit(agentRole(db, board, x.agentId))) (moved(), keep(deps, x, { ...x, state: 'ended', endedAt: now }, boardId))
}
