// Sending an agent to a card: one message with the whole of it, in one thread per agent and card. What was asked is saved
// before it goes, so a restart in between loses nothing and sends nothing twice.
import { randomUUID } from 'node:crypto'
import type { NoticeInput } from '../../shared/attention'
import { inPlan, isFull, leadOf, nextStage, openHere, stageOf, stepsFor, stepWaits, whyNotMove, workStage, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowEvent, FlowMark, FlowSeen, FlowSent, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { CoreEvent } from '../../shared/rpc'
import type { Db } from '../db'
import type { DeliveryDeps } from '../delivery'
import type { Docs } from '../docs'
import { dmOf, dmWith } from '../goals'
import { startCard } from './ops-card'
import { liveRepliesOf } from './engine-live'
import { rulesUpdate } from './words-board'
import { moveLines, readySteps, startText } from './words-card'
import { cardLabel, fence, one, stepRef } from './words-sight'
import { BROKEN_REST, loadWorld, standing, withSessions, type Actor, type FlowDeps } from './world'

export const BROKEN_RESTS = [BROKEN_REST, 2 * 60 * 60_000, 6 * 60 * 60_000] // one break after another: the last one repeats
export const MAX_BROKE = 5 // breaks in a row, on one card
export const MAX_BACKS = 3 // turns in a row that ended with nothing done
export const MAX_ASKS = 4 // asks in a row with no progress, however they ended

export interface EngineDeps extends FlowDeps {
  send: DeliveryDeps['send']
  // Cancel these replies of the work's agent, and close the question it left open on them.
  stop: (work: FlowWork, replyIds: string[]) => void
  notice?: ((n: NoticeInput) => void) | undefined
  docs?: Docs | undefined
}

// Who the agent is when the app writes to it about a card: its own session, in the DM of who asked.
export const actorFor = (card: FlowCard, agentId: string): Actor => ({ id: agentId, kind: 'agent', for: card.askedBy, session: card.id, readers: [card.askedBy] })

export function stopWorks(deps: EngineDeps, works: FlowWork[]): void {
  for (const work of works) {
    try {
      const replies = liveRepliesOf(deps.db, work)
      if (replies.length) deps.stop(work, replies)
    } catch (e) {
      console.error('[flow] stop', work.id, e)
    }
  }
}

// ---------- what changed on a card ----------

export function markOf(db: Db, card: FlowCard): FlowMark {
  const steps = db.flow.steps(card.id)
  return {
    stage: card.stageId,
    done: steps.filter((s) => s.doneAt).map((s) => s.id),
    waits: steps.filter((s) => !s.doneAt && s.wait).map((s) => `${s.id}:${s.wait!.kind}:${s.wait!.about ?? ''}:${s.wait!.until ?? ''}`),
    // "All that is left is yours" is worked out from the steps: not a question anyone asked.
    you: card.you && card.you.for !== 'steps' ? `${card.you.who}:${card.you.at}` : ''
  }
}
export const advanced = (before: FlowMark, after: FlowMark): boolean =>
  before.stage !== after.stage || after.done.some((id) => !before.done.includes(id)) || (!!after.you && after.you !== before.you)
export const progressed = (before: FlowMark, after: FlowMark): boolean => advanced(before, after) || after.waits.some((x) => !before.waits.includes(x))
// With the plan on, a changed wait is no progress (stalled.ts).
export const moveOn = (board: FlowBoard, card: FlowCard, agentId: string): typeof progressed => (inPlan(board, card, agentId) ? advanced : progressed)

export function seenOf(w: FlowWorld, c: FlowCard, agentId: string): FlowSeen {
  const next = nextStage(w.board, c.stageId)
  return {
    stage: c.stageId,
    ready: stepsFor(w, c, agentId).filter((s) => !stepWaits(w, s)).map((s) => s.id),
    open: openHere(w, c).length,
    you: !!c.you && c.you.for !== 'steps',
    full: !!next?.hold && isFull(w, next)
  }
}
// Something new for this agent: another stage, a step that became ready, nothing left, an answer, or room ahead.
export const changed = (seen: FlowSeen, now: FlowSeen): boolean =>
  seen.stage !== now.stage || now.ready.some((id) => !seen.ready.includes(id)) || (!now.open && seen.open > 0) || (seen.you && !now.you) || (seen.full && !now.full)

// Nothing here for this agent to do: what it has waits, someone else's holds the card, or it can't be moved on.
export function holds(w: FlowWorld, c: FlowCard, agentId: string): boolean {
  if (c.you || c.suggestedBy) return true
  if (stepsFor(w, c, agentId).some((s) => !stepWaits(w, s))) return false
  if (openHere(w, c).length || leadOf(w, c) !== agentId) return true
  const next = nextStage(w.board, c.stageId)
  const block = next && whyNotMove(w, c, next.id, agentId)
  return !next || ['full', 'others', 'not_yours', 'did_it', 'skips', 'role'].includes(block?.why ?? '')
}

// ---------- the message ----------

// What others answered or finished on the card since this agent was last written to, oldest first.
const ANSWERS = ['ok_given', 'ok_refused', 'step_ok_given', 'step_ok_refused', 'steps_done', 'sent_back']
export const answersSince = (db: Db, cardId: string, agentId: string, since: number): FlowEvent[] => standing(db.flow.events({ cardId })).filter((e) => e.at > since && e.by !== agentId && ANSWERS.includes(e.what))

// Each answer in one line: what was said, about what, and why.
function answerLines(db: Db, w: FlowWorld, c: FlowCard, answers: FlowEvent[]): string[] {
  const notes = db.flow.notes({ cardId: c.id })
  return answers.map((e) => {
    // The reason was kept as a comment of that same moment.
    const why = notes.find((n) => n.at === e.at && n.by === e.by)?.text
    const reason = why ? one(why, 600) : ''
    const steps = ((e.data?.['steps'] as string[] | undefined) ?? []).flatMap((id) => db.flow.step(id) ?? []).map((s) => `[${stepRef(s)}] ${one(s.title, 100)}`).join('; ')
    const stage = one(stageOf(w.board, String(e.data?.['to'] ?? ''))?.name ?? '', 60)
    switch (e.what) {
      case 'ok_given':
        return `- ${L('core.flow.engine.okGiven', { stage })}`
      case 'ok_refused':
        return `- ${L('core.flow.engine.okRefused', { reason })}`
      case 'step_ok_given':
        return `- ${L('core.flow.engine.stepOkGiven', { steps })}`
      case 'step_ok_refused':
        return `- ${L('core.flow.engine.stepOkRefused', { steps, reason })}`
      case 'sent_back':
        return `- ${L('core.flow.engine.sentBack', { stage, hasReason: !!reason, reason })}`
      default:
        return `- ${L('core.flow.engine.stepsDone', { steps })}`
    }
  })
}

function words(deps: EngineDeps, w: FlowWorld, c: FlowCard, agentId: string, kind: FlowSent['kind'], again: boolean, answers: FlowEvent[]): string {
  const { db, docs } = deps
  const who = actorFor(c, agentId)
  const said = answers.length ? `${L('core.flow.engine.answered')}\n${fence(answerLines(db, w, c, answers))}` : ''
  if (kind === 'nudge' && again) {
    const left = readySteps(db, who, w, c)
    return [
      said,
      L('core.flow.engine.nudge', { card: cardLabel(db, who, w, c) }),
      left.length ? `${L('core.flow.engine.stepsLeft')}\n${fence(left.map((s) => `- [${stepRef(s)}] ${one(s.title, 100)}`))}` : '',
      moveLines(db, who, w, c).join('\n'),
      rulesUpdate(db, who, w, c)
    ].filter(Boolean).join('\n\n')
  }
  const due = kind === 'wait' ? stepsFor(w, c, agentId).filter((s) => s.wait && !stepWaits(w, s)) : []
  const waited = due.length ? `${L('core.flow.engine.waitOver')}\n${fence(due.map((s) => `- [${stepRef(s)}] ${one(s.title, 100)}: ${one(s.wait!.text, 200)}`))}` : ''
  return [waited, said, startText(db, who, w, c, { again, docs })].filter(Boolean).join('\n\n')
}

const latest = (db: Db, cardId: string, agentId: string): FlowWork | undefined => db.flow.works(cardId).filter((x) => x.agentId === agentId).at(-1)

// The other sessions this agent still has open on the card.
function endOthers(db: Db, cardId: string, agentId: string, keep: string, now: number): void {
  for (const x of db.flow.works(cardId)) if (x.agentId === agentId && x.state !== 'ended' && x.id !== keep) db.flow.saveWork({ ...x, state: 'ended', endedAt: now })
}

const before = (c: FlowCard): NonNullable<FlowSent['was']> => ({ stageId: c.stageId, lead: c.lead, did: c.did, maker: c.maker, position: c.position, stageAt: c.stageAt, pinned: c.pinned, given: c.given })

// Puts the agent to work on the card and tells it. The caller asked whyNot; startCard asks again when it changes the card.
// `read`: the board as the caller has it, taken and given back patched, so a send reads it from the database only once.
export function sendCard(deps: EngineDeps, cardId: string, agentId: string, kind: FlowSent['kind'], now: number, opts: { byHand?: boolean; colleague?: boolean; read?: { world?: FlowWorld | undefined } } = {}): boolean {
  const { db } = deps
  const card = db.flow.card(cardId)!
  // Outside the tx: it says the new conversation on the app's events.
  const conversationId = dmWith({ db, emit: deps.emit } as Parameters<typeof dmWith>[0], agentId, card.askedBy)
  const events: CoreEvent[] = []
  const read = opts.read ?? {}
  const quiet: FlowDeps = { db, settings: deps.settings, emit: (e) => void events.push(e), read }
  const stopped: FlowWork[] = []
  const id = randomUUID()
  let thread: string | undefined
  let text = ''
  let work: FlowWork | undefined
  // A reply cut by a restart, or waiting to try again, would do the same work beside this message: it doesn't come back.
  const last = latest(db, cardId, agentId)
  if (last) stopWorks(deps, [last])
  db.tx(() => {
    const prev = latest(db, cardId, agentId)
    const reuse = !!prev && db.messageConversation(prev.messageId) === conversationId
    const open = !!prev && prev.state !== 'ended'
    const was = before(card)
    // Read before the start moves the card: what changed since it was last asked.
    const board = db.flow.board(card.boardId)!
    const moved = !!prev?.sent && moveOn(board, card, agentId)(prev.sent.mark, markOf(db, card))
    if (!open || !card.lead || workStage(board, card)!.id !== card.stageId) stopped.push(...startCard(quiet, agentId, cardId, opts, now).stopped)
    const started = db.flow.card(cardId)!
    const w = read.world ?? loadWorld(db, board, deps.settings(), now)
    read.world = undefined // until all of it is saved
    // Built before the new version is saved: the text says the rules again when they changed.
    text = words(deps, w, started, agentId, kind, reuse && open, prev?.sent ? answersSince(db, cardId, agentId, prev.sent.at) : [])
    // A wait on a card or step that is done ends here, once it was said.
    for (const s of stepsFor(w, started, agentId)) {
      if (s.wait?.kind !== 'task' || stepWaits(w, s)) continue
      const { wait: _w, ...step } = s
      db.flow.saveStep(step)
      w.steps = w.steps.map((x) => (x.id === step.id ? step : x))
    }
    const mark = markOf(db, started)
    const { endedAt: _e, asked: _a, restUntil: _r, stuck: _s, seen: _n, cut: _c, ...kept } = (reuse ? prev : undefined) ?? { id: randomUUID(), cardId, agentId, messageId: id, startedAt: now, turnAt: prev?.turnAt }
    work = {
      ...(kept as Pick<FlowWork, 'id' | 'cardId' | 'agentId' | 'messageId' | 'startedAt'>),
      stageId: started.stageId,
      state: 'going',
      backs: moved ? 0 : (prev?.backs ?? 0),
      asks: moved ? 1 : (prev?.asks ?? 0) + 1,
      ...(prev?.broke ? { broke: prev.broke } : {}),
      ...(reuse && prev?.again ? { again: 'used' as const } : {}),
      sent: { id, at: now, kind, mark, was, left: { stageId: started.stageId, lead: started.lead } },
      version: board.version
    }
    thread = reuse ? work.messageId : undefined
    endOthers(db, cardId, agentId, work.id, now)
    db.flow.saveWork(work)
    read.world = withSessions(db, w)
  })
  // Saved by now: a listener that breaks must not keep the message from going, nor have the agent sent another card.
  try {
    for (const e of events) deps.emit(e)
    deps.emit({ type: 'flow', boardId: card.boardId })
  } catch (e) {
    console.error('[flow] said', cardId, e)
  }
  stopWorks(deps, stopped)
  try {
    deps.send(conversationId, text, thread, card.askedBy, { id, fresh: true, origin: 'board', board: { kind: kind === 'nudge' ? 'nudge' : kind === 'start' ? 'start' : 'again', cardId, title: card.title, by: 'board' } })
  } catch (e) {
    console.error('[flow] send', cardId, e)
    lost(deps, work!, now)
    read.world = undefined
    return false
  }
  return true
}

// The message never got there: the work ends, and the card goes back as it was unless someone changed it since.
export function lost(deps: EngineDeps, work: FlowWork, now: number): void {
  const { db } = deps
  const card = db.flow.card(work.cardId)
  db.tx(() => {
    const { was, left, ...sent } = work.sent!
    if (card && was && left && card.stageId === left.stageId && card.lead === left.lead) {
      // What it didn't have isn't in a session read back from the database: it goes first.
      const { lead: _l, maker: _m, pinned: _p, given: _g, ...rest } = card
      db.flow.saveCard({ ...rest, ...was })
    }
    // Putting the card back is not progress.
    db.flow.saveWork({ ...work, state: 'ended', endedAt: now, broke: (work.broke ?? 0) + 1, restUntil: now + BROKEN_REST, sent: card ? { ...sent, mark: markOf(db, db.flow.card(card.id)!) } : sent })
  })
  if (card) deps.emit({ type: 'flow', boardId: card.boardId })
}

// ---------- a session begun inside a reply ----------

// Whether a card taken in this conversation may be worked on right in this reply: the agent's DM with who asked, and no
// one else changed what is asked. Anywhere else the engine starts it in that DM.
export const canStartHere = (db: Db, card: FlowCard, conversationId: string, agentId: string): boolean => !card.shared && dmOf(db, agentId, card.askedBy) === conversationId

// The work of a card taken in a reply (assumir_cartao, criar_cartao comecar): `messageId` is the thread's first message.
export function openSession(deps: FlowDeps, at: { cardId: string; agentId: string; messageId: string }, now = Date.now()): FlowWork | undefined {
  const { db } = deps
  const card = db.flow.card(at.cardId)
  if (!card) return undefined
  let work: FlowWork | undefined
  db.tx(() => {
    const prev = latest(db, at.cardId, at.agentId)
    const same = prev?.messageId === at.messageId
    const mark = markOf(db, card)
    work = {
      id: same ? prev.id : randomUUID(), cardId: at.cardId, agentId: at.agentId, stageId: card.stageId, messageId: at.messageId,
      state: 'going', startedAt: same ? prev.startedAt : now, backs: 0, asks: 1,
      sent: { id: at.messageId, at: now, kind: 'start', mark, heard: true },
      version: db.flow.board(card.boardId)?.version,
      ...(same && prev.prs ? { prs: prev.prs } : {}) // the changes it said the card has
    }
    endOthers(db, at.cardId, at.agentId, work.id, now)
    db.flow.saveWork(work)
  })
  deps.emit({ type: 'flow', boardId: card.boardId })
  return work
}
