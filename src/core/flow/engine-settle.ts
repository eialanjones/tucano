// The tick's bookkeeping: what became of each session's turn, what the board's rules left for later, and who hears when
// the app stops asking. Everything is read from the database, so a restart changes nothing.
import { randomUUID } from 'node:crypto'
import { canEdit, goingWork, isHalted, isSettled, seesBoard, stageOf, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowEvent, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isNextSteps, questionsOf } from '../../shared/questions'
import { isTeam, type Task } from '../../shared/types'
import { areaHead } from '../delivery'
import { dmWith } from '../goals'
import { actorFor, BROKEN_RESTS, holds, lost, markOf, MAX_ASKS, MAX_BACKS, MAX_BROKE, progressed, seenOf, stopWorks, type EngineDeps } from './engine-send'
import { look } from './engine-live'
import { goOn, haltCard, isIts } from './halt'
import { freeLostLead } from './ops-board'
import { seatOwed } from './ops-move'
import { cardLabel, sightOf } from './words-sight'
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

const adminsOf = (db: EngineDeps['db'], boardId: string): string[] => {
  const board = db.flow.board(boardId)!
  return db.people().filter((p) => p.id === db.ownerId() || board.access.people[p.id] === 'admin').map((p) => p.id)
}
// A card as the person who is told reads it: its title only when they may see the board.
const labelFor = (deps: EngineDeps, w: FlowWorld, card: FlowCard, personId: string): string => {
  const who = { id: personId, kind: 'person' as const }
  return sightOf(deps.db, who, w).card(card) ? card.title : cardLabel(deps.db, who, w, card)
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
      const reason = stuck.why === 'rounds' ? L('core.flow.engine.whyRounds', { agent }) : stuck.why === 'broke' ? L('core.flow.engine.whyBroke', { agent, n: MAX_BROKE }) : L('core.flow.engine.whyNothing', { agent })
      // Someone who no longer sees the board hears nothing of it, and a head would answer in a conversation of theirs.
      const sees = seesBoard(w, asker)
      const head = sees ? areaHead(db, { agentId: work.agentId, owner: asker } as Task) : undefined
      const to = sees ? [asker] : adminsOf(db, card.boardId)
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
      } else deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.flow.engine.stuckTitle', { card: labelFor(deps, w, card, to[0]!) }), body: reason, to, agentId: work.agentId, key: `flow:${card.id}:${work.agentId}:stuck` })
      keep(deps, work, { ...work, stuck: { ...stuck, told } }, card.boardId)
    } catch (e) {
      console.error('[flow] tell', card.id, e)
    }
  }
}

// Whether someone did something about a card the app had stopped asking about. An agent's comment doesn't count: two of
// them would keep waking each other. Stopped by a person, only being told to go on counts: who stopped it to fix the text
// doesn't want it running halfway through. Pressing it or giving it the card lifts the stop right there (halt.ts), so
// what is left to look for is a word written to it.
const meant = (e: FlowEvent, agentId: string): boolean => (e.what === 'resumed' ? e.data?.['agentId'] === agentId : e.what === 'given' ? e.data?.['to'] === agentId : e.what !== 'taken')
function movedOn(deps: EngineDeps, work: FlowWork, card: FlowCard): boolean {
  const { db } = deps
  const since = work.stuck!.at
  const stopped = work.stuck!.why === 'stopped'
  if (!stopped && work.sent && progressed(work.sent.mark, markOf(db, card))) return true
  if (!stopped && db.flow.events({ cardId: card.id }).some((e) => e.at > since && !db.agent(e.by) && meant(e, work.agentId))) return true
  const conversationId = db.messageConversation(work.messageId)
  return !!conversationId && db.lastWordOfPerson(conversationId, work.messageId) > since
}

// Stopped on the card and told to go on before that reply had ended: the stop is over for this agent. `since`: the reply's
// start or, when it was tried again after that stop, that moment: another stop of it is a new one.
const wentOn = (db: EngineDeps['db'], card: FlowCard, agentId: string, since: number): boolean =>
  !isHalted(card, agentId) && db.flow.events({ cardId: card.id }).some((e) => e.at >= since && e.what === 'stopped' && (e.data?.['agents'] as string[] | undefined)?.includes(agentId))

// ---------- one session ----------

// `worlds`: boards already read in this pass; settling changes no card, except to undo a lost send or for a person's stop.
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
  if (progressed(sent.mark, mark)) return put({ ...turn, state: held ? 'waiting' : 'back', asks: 0, backs: 0 })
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

function tellNoLead(deps: EngineDeps, w: FlowWorld, card: FlowCard): void {
  const to = adminsOf(deps.db, card.boardId)
  deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.flow.engine.noLeadTitle', { card: labelFor(deps, w, card, to[0]!) }), body: L('core.flow.engine.noLeadBody'), to, key: `flow:${card.id}:nolead` })
}

// One notice for each person who lost sight of the board, however many cards of theirs stand still.
function tellAskerOut(deps: EngineDeps, boardId: string, personId: string, n: number, now: number): void {
  const name = deps.db.person(personId)?.name ?? L('core.flow.words.someone')
  deps.notice?.({ type: 'task_waiting', origin: 'board', title: L('core.flow.engine.askerOutTitle', { name }), body: L('core.flow.engine.askerOutBody', { n }), to: adminsOf(deps.db, boardId), key: `flow:${boardId}:${personId}:out:${now}` })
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
  const out = new Map<string, number>()
  for (const c of w.cards) {
    try {
      if (c.reseat && !goingWork(w, c.id, c.lead)) (moved(), stopWorks(deps, seatOwed(deps, c.id, now).stopped))
      else if (c.lead && !isSettled(board, c) && !w.canWork(c.lead)) (moved(), stopWorks(deps, freeLostLead(deps, c.id, now).stopped))
      const card = db.flow.card(c.id)!
      if (card.noLead === 'new') {
        const { noLead: _n, ...rest } = card
        if (!card.lead) tellNoLead(deps, w, card)
        db.flow.saveCard(card.lead ? rest : { ...rest, noLead: 'told' })
        moved()
      }
      // Who asked can't see the board any more: no agent goes on with it, unlike a card a person does.
      const away = !seesBoard(w, card.askedBy) && !isSettled(board, card) && !card.suggestedBy && !(card.lead && w.isPerson(card.lead))
      if (away !== !!card.askerOut) {
        const { askerOut: _o, ...rest } = db.flow.card(c.id)!
        db.flow.saveCard(away ? { ...rest, askerOut: true } : rest)
        if (away) out.set(card.askedBy, (out.get(card.askedBy) ?? 0) + 1)
        moved()
      }
    } catch (e) {
      console.error('[flow] tidy', c.id, e)
    }
  }
  for (const [personId, n] of out) tellAskerOut(deps, boardId, personId, n, now)
  // An agent taken off the board keeps no session there once its reply is over.
  for (const x of w.works)
    if (x.state !== 'going' && !canEdit(agentRole(db, board, x.agentId))) (moved(), keep(deps, x, { ...x, state: 'ended', endedAt: now }, boardId))
}
