// The new board's engine: once a minute, and right after a change asks for it, it settles what each session did and hands
// whole cards to the agents that are free. One message per agent per tick, about the first card in line for it: one to go
// on with or a new one, whichever is higher on the board (planOrder). Whether anything may be sent is whyNot's alone to say (shared/flow/rules.ts).
import { paceFor } from '../../shared/board-now'
import { WAIT_MAX_ROUNDS } from '../../shared/board-work'
import { focusOn, inPlan, isHalted, planOrder, startable, stepsFor, stepsOf, stepWaits, upForGrabs, whyNot, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowSent, FlowWork } from '../../shared/flow/types'
import { flowOn, inQuietHours } from '../../shared/types'
import { boardRuns, workOfMessage, stillWanted } from './engine-live'
import { answered, dueOf } from './engine-due'
import { markOf, MAX_ASKS, MAX_BACKS, MAX_BROKE, moveOn, seenOf, sendCard, stopWorks, type EngineDeps } from './engine-send'
import { giveUp, keep, settleWork, tellStuck, tidyBoard } from './engine-settle'
import { goOn, isIts } from './halt'
import { holdReleases } from './changes'
import type { OpResult } from './ops-base'
import { wakePlanner } from './plan-wake'
import { BROKEN_REST, loadWorld, withSessions } from './world'

export { flowState } from './engine-state'
export { canStartHere, openSession, type EngineDeps } from './engine-send'

const MIN = 60_000

// ---------- what comes next ----------

interface Pick {
  w: FlowWorld
  card: FlowCard
  kind: FlowSent['kind']
  colleague?: boolean
  early?: boolean // a new card before the pace's gap has passed
}
const better = (a: Pick, b: Pick): number => planOrder(a.w, a.card, b.card, b.w)

// Cards whose message to an agent couldn't be written: left alone until something happens on them, or for a while, so one
// bad card doesn't take that agent's turn every time. Only in memory: a restart tries each once more.
const failed = new WeakMap<EngineDeps, Map<string, { at: number; last?: string | undefined }>>()
const lastEvent = (deps: EngineDeps, cardId: string): string | undefined => deps.db.flow.events({ cardId }).at(-1)?.id
function skip(deps: EngineDeps, agentId: string, cardId: string, now: number): void {
  const all = failed.get(deps) ?? new Map<string, { at: number; last?: string | undefined }>()
  failed.set(deps, all.set(`${agentId} ${cardId}`, { at: now, last: lastEvent(deps, cardId) }))
}
function skipped(deps: EngineDeps, agentId: string, cardId: string, now: number): boolean {
  const f = failed.get(deps)?.get(`${agentId} ${cardId}`)
  return !!f && now - f.at < BROKEN_REST && f.last === lastEvent(deps, cardId)
}

// With the plan on, an agent that still has a ready step of its own on a card it may go on with takes no new one.
function holdsWork(deps: EngineDeps, w: FlowWorld, agentId: string): boolean {
  return w.works.some((work) => {
    const card = work.agentId === agentId ? w.cards.find((c) => c.id === work.cardId) : undefined
    // One that waits and is owed nothing would hold the agent for good.
    return !!card && inPlan(w.board, card, agentId) && (work.state === 'back' || !!dueOf(deps, w, card, work)) && !skipped(deps, agentId, card.id, w.at) &&
      stepsFor(w, card, agentId).some((s) => !stepWaits(w, s)) && !whyNot(w, card, agentId)
  })
}

// The agent's next card on every board, in the order people see. The pace's gap since its last turn holds only new cards,
// and only while there is nothing else to do: with a card to go on with, it works now anyway, and on the first in line.
// `holds`: a card of its own in the plan is still to go on with, so no colleague's is taken on a board of the plan.
function ownPick(deps: EngineDeps, worlds: FlowWorld[], agentId: string, lastTurn: number): { pick?: Pick; has: boolean; holds: boolean } {
  const all: Pick[] = []
  let has = false
  let goesOn = false // there is a card to go on with
  const holds = worlds.some((w) => holdsWork(deps, w, agentId))
  for (const w of worlds) {
    const open = new Set<string>()
    for (const work of w.works) {
      if (work.agentId !== agentId) continue
      open.add(work.cardId)
      const card = w.cards.find((c) => c.id === work.cardId)
      const due = card && dueOf(deps, w, card, work)
      if (due && !skipped(deps, agentId, card.id, w.at) && !whyNot(w, card, agentId)) {
        all.push({ w, card, kind: due })
        goesOn = true
      }
    }
    const rested = w.at - lastTurn >= paceFor(w.now, agentId).speed.next * MIN
    let fresh = false
    for (const card of startable(w, agentId)) {
      if (open.has(card.id) || skipped(deps, agentId, card.id, w.at)) continue
      has = true
      // A card it already worked on that came back or was answered is not a new one.
      const last = deps.db.flow.works(card.id).filter((x) => x.agentId === agentId).at(-1)
      if (last && answered(deps, last)) {
        all.push({ w, card, kind: 'back' })
        goesOn = true
      } else if (!fresh && (!holds || !inPlan(w.board, card, agentId) || card.urgent)) {
        all.push({ w, card, kind: 'start', early: !rested })
        fresh = true // startable is already best first
      }
    }
  }
  return { pick: all.filter((p) => goesOn || !p.early).sort(better)[0], has, holds }
}

// With nothing of its own: the first card in line that a colleague of the same job hasn't begun. `holds`: see ownPick.
function colleaguePick(deps: EngineDeps, worlds: FlowWorld[], agentId: string, lastTurn: number, holds: boolean): Pick | undefined {
  const all: Pick[] = []
  for (const w of worlds) {
    if (holds && focusOn(w.board)) continue
    if (w.at - lastTurn < paceFor(w.now, agentId).speed.next * MIN) continue
    for (const card of w.cards) {
      if (!upForGrabs(w, card, agentId) || skipped(deps, agentId, card.id, w.at) || whyNot(w, card, agentId, { colleague: true })) continue
      all.push({ w, card, kind: 'start', colleague: true })
    }
  }
  return all.sort(better)[0]
}

// True when a message went out. `read` leaves with the board as it now stands, or empty to read it again.
function deliver(deps: EngineDeps, pick: Pick, agentId: string, now: number, read: { world?: FlowWorld | undefined }): boolean {
  const { db } = deps
  const { w, card, kind, colleague } = pick
  const prev = db.flow.works(card.id).filter((x) => x.agentId === agentId).at(-1)
  if (prev) {
    // A wait that came back too often isn't sent again, and neither is a card asked about too often.
    const came = kind === 'wait' && stepsOf(w, card.id).some((s) => s.wait?.until !== undefined && s.wait.until <= now && !stepWaits(w, s) && (s.wait.rounds ?? 0) + 1 >= WAIT_MAX_ROUNDS)
    const spent = ((prev.asks ?? 0) >= MAX_ASKS || prev.backs >= MAX_BACKS) && !(prev.sent && moveOn(w.board, card, agentId)(prev.sent.mark, markOf(db, card)))
    // Messages that never got out: the reply that would have said so doesn't exist.
    const failing = (prev.broke ?? 0) >= MAX_BROKE
    if (came || spent || failing) {
      const { endedAt: _e, ...open } = prev
      keep(deps, prev, giveUp(deps, { ...open, state: 'waiting', turnAt: now, seen: seenOf(w, card, agentId) }, card, came ? 'rounds' : failing ? 'broke' : 'asks', now), w.board.id)
      read.world = withSessions(db, w)
      return false
    }
  }
  return sendCard(deps, card.id, agentId, kind === 'start' && prev ? 'again' : kind, now, { colleague, read })
}

// ---------- the tick ----------

export function flowTick(deps: EngineDeps, now = Date.now()): void {
  const { db } = deps
  const settings = deps.settings()
  if (!flowOn(settings) || settings.paused) return
  const attempt = (what: string, fn: () => void): void => {
    try {
      fn()
    } catch (e) {
      console.error('[flow]', what, e)
    }
  }
  // A reply of a session someone else ended must not run again, however it came back.
  attempt('cut', () => stopWorks(deps, boardRuns(db, now).flatMap((r) => (r.work?.cut !== undefined && r.message.author.kind === 'agent' && r.message.at <= r.work.cut ? [r.work] : []))))
  // Before any board is read: a wait that cites changes is decided by what was read of them, not by an agent.
  attempt('releases', () => holdReleases(deps, now))
  const read = new Map<string, FlowWorld>()
  for (const work of db.flow.openWorks()) attempt(work.id, () => settleWork(deps, work, now, read))
  const boards = db.flow.boards()
  for (const board of boards) attempt(board.id, () => tidyBoard(deps, board.id, now, read))
  // Quiet hours: what the sessions did is still settled, and nothing is sent.
  if (inQuietHours(settings.quietHours, new Date(now))) return

  // One read of each board for the whole tick, patched as messages go out.
  const worlds = new Map(boards.map((b) => [b.id, read.has(b.id) ? withSessions(db, read.get(b.id)!) : loadWorld(db, b, settings, now)]))
  const team = [...new Set([...worlds.values()].flatMap((w) => w.agents))]
  // Busy: a reply to board work running or in line, a message of ours not yet settled, or a planner at its plan.
  const busy = new Set([...boardRuns(db, now).filter((r) => !r.later).map((r) => r.agentId), ...db.flow.openWorks().filter((x) => x.state === 'going').map((x) => x.agentId), ...wakePlanner(deps, now)])
  const turns = db.flow.turns()
  // Heads of cards the app stopped asking about first: it takes their turn in this tick.
  attempt('tell', () => tellStuck(deps, worlds, busy))
  // Longest idle first, so a free place under a limit goes to who has waited.
  const free = team.filter((id) => !busy.has(id)).sort((a, b) => (turns.get(a) ?? 0) - (turns.get(b) ?? 0))
  // False: it couldn't even be written, and the agent's next card is tried. A message that was lost isn't that.
  const send = (pick: Pick, agentId: string): boolean => {
    let written = false
    const box: { world?: FlowWorld | undefined } = { world: worlds.get(pick.w.board.id) }
    attempt(`${agentId} ${pick.card.id}`, () => {
      deliver(deps, pick, agentId, now, box)
      written = true
    })
    if (!written) {
      skip(deps, agentId, pick.card.id, now)
      delete box.world
    }
    // Read again only when the send didn't leave it whole.
    worlds.set(pick.w.board.id, box.world ?? loadWorld(db, pick.w.board, settings, now))
    return written
  }
  // Everyone's own cards first: a colleague's is only taken when its lead could not start it just now.
  const idle: { agentId: string; holds: boolean }[] = []
  for (const agentId of free) {
    attempt(agentId, () => {
      for (;;) {
        const { pick, has, holds } = ownPick(deps, [...worlds.values()], agentId, turns.get(agentId) ?? 0)
        if (!pick && !has) idle.push({ agentId, holds })
        if (!pick || send(pick, agentId)) return
      }
    })
  }
  for (const { agentId, holds } of idle)
    attempt(agentId, () => {
      for (;;) {
        const pick = colleaguePick(deps, [...worlds.values()], agentId, turns.get(agentId) ?? 0, holds)
        if (!pick || send(pick, agentId)) return
      }
    })
  // What gave up in this pass.
  attempt('tell', () => tellStuck(deps, worlds, busy))
}

// ---------- what the rest of the app calls ----------

const timers = new WeakMap<EngineDeps, ReturnType<typeof setTimeout>>()
export function scheduleTick(deps: EngineDeps): void {
  if (timers.has(deps)) return
  const timer = setTimeout(() => {
    timers.delete(deps)
    flowTick(deps)
  }, 500)
  timer.unref?.()
  timers.set(deps, timer)
}

// Effects only speed things up: the tick reaches the same result from the database. Stopping is the one that can't wait.
export function applyEffects(deps: EngineDeps, effects: OpResult | OpResult[]): void {
  if (!flowOn(deps.settings())) return
  stopWorks(deps, [effects].flat().flatMap((r) => r.stopped))
  scheduleTick(deps)
}

// Told to go on in the agent's conversation. The card may be someone else's by now: then only its own part goes on.
function goOnHere(deps: EngineDeps, card: FlowCard, agentId: string): boolean {
  return goOn(deps.db, card.id, agentId, !!card.halt && isIts(loadWorld(deps.db, deps.db.flow.board(card.boardId)!, deps.settings()), card, agentId))
}

// A reply began: when it is work on a card, the session is going (it counts against the limits). False: it waited in line
// and its card is someone else's by now, so it isn't to run.
export function noteTurnStart(deps: EngineDeps, messageId: string): boolean {
  if (!flowOn(deps.settings())) return true
  const message = deps.db.message(messageId)
  if (!message) return true
  if (!stillWanted(deps.db, { agentId: message.author.kind === 'agent' ? message.author.id : '', threadId: message.threadId, asked: message.run?.replyTo })) return false
  let work = workOfMessage(deps.db, message)
  const card = work && deps.db.flow.card(work.cardId)
  const asked = deps.db.message(message.run?.replyTo ?? '')
  // Answering what someone wrote after it was stopped: the stop is over for it, its session ended meanwhile or not.
  const stop = work?.stuck?.why === 'stopped' ? work.stuck.at : card && work && isHalted(card, work.agentId) ? card.halt!.at : undefined
  if (work && card && stop !== undefined && asked?.author.kind === 'person' && asked.origin !== 'board' && asked.at > stop && goOnHere(deps, card, work.agentId)) {
    work = deps.db.flow.works(card.id).find((x) => x.id === work!.id)
    deps.emit({ type: 'flow', boardId: card.boardId })
  }
  if (!work || work.state === 'ended') return true
  const { asked: _a, ...rest } = work
  keep(deps, work, { ...rest, state: 'going', ...(rest.sent ? { sent: { ...rest.sent, heard: true } } : {}) }, deps.db.flow.card(work.cardId)?.boardId)
  return true
}

// A person pressed Try again or Continue on a reply of a card's work they had stopped: the stop is over.
export function noteGoOn(deps: EngineDeps, messageId: string): void {
  const message = flowOn(deps.settings()) ? deps.db.message(messageId) : undefined
  const work = message && workOfMessage(deps.db, message)
  const card = work && deps.db.flow.card(work.cardId)
  if (!work || !card || !goOnHere(deps, card, work.agentId)) return
  deps.emit({ type: 'flow', boardId: card.boardId })
  const now = deps.db.flow.works(card.id).find((x) => x.id === work.id)!
  // With its session over that reply doesn't run again: the app starts it on the card.
  if (now.state === 'ended') scheduleTick(deps)
  else if (work.stuck?.why === 'stopped') deps.db.flow.saveWork({ ...now, turnAt: Date.now() })
}

export function noteTurnEnd(deps: EngineDeps): void {
  if (flowOn(deps.settings())) scheduleTick(deps)
}
