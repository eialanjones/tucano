// A call as it is kept: its row, the card in the agent's conversation with the owner (updated in place while the
// call is on, at most once a second), how it ends, the summary the voice service writes afterwards, and the one
// wake of the agent that follows. An ended call always carries a summary or a note, unless the summary is still
// being waited for (the card says so).
import type { Client } from './client-account'
import type { Lookup } from './lookups'
import type { Work } from './team'
import { L } from '../../shared/lang'
import type { CallCard, CallState } from '../../shared/calls'
import { dayStart, type WhatsAppChat } from '../../shared/whatsapp'
import type { CallEndReason } from './policy'
import type { CallRow, CallStore } from './store'
import type { Said } from './elevenlabs'

const CARD_EVERY_MS = 1_000
const SUMMARY_FIRST_MS = 5_000
const SUMMARY_EVERY_MS = 20_000
const SUMMARY_WAIT_MS = 5 * 60_000
const SUMMARY_MAX = 2_000
const WAKES_PER_DAY = 100 // most times ended calls may wake their agent, per number and day
const STALE_MS = 24 * 3_600_000 // a call still "on" for this long is an old row: closed without a word

export interface RecordDeps {
  store: CallStore
  number(numberId: string): { name: string } | undefined
  chat(numberId: string, chat: string): WhatsAppChat | undefined
  result(conversationId: string): Promise<Said | undefined>
  card(agentId: string, card: CallCard, existingMessageId?: string): string | undefined // posts or updates the call's message; returns its id
  wake(agentId: string, card: CallCard, noAudio: boolean): void
  paused(): boolean // "Pausar tudo": the agents don't run, so a wake waits for the pause to end
  changed(): void
}

// How a call the agent placed came out, for whoever asked for it.
export type Placed = 'answered' | 'unanswered' | 'cancelled' | 'busy' | 'dropped' | 'failed' | 'theyCalled'

export interface Placing {
  bound: boolean // the program's id of the call is known
  settle(outcome: Placed): void
  voice?: Promise<{ url: string; init: Record<string, unknown> } | undefined> // got ready while it rings
  timer?: NodeJS.Timeout
}

// A call that is on, as the service keeps it in memory.
export interface Live {
  id: string // the link program's id of the call (one the agent places: its ref until the program gives it); row.id is what is kept and shown
  row: CallRow
  out?: Placing // one the agent placed
  speaking?: 'agent' | 'person'
  shown: boolean // answered: it has its card
  shownAt: number
  client?: Client // recognised by their phone, and only their own account is theirs to ask about
  lookups?: Lookup[] // what this caller may have looked up
  maxSeconds?: number // the most it may last: what the other calls of the day count on
  // Waiting for their yes. `read`: the agent spoke since; `heard`: the person spoke after that; `no`: a no among it.
  // `heavy`: it deletes or reaches many, so it takes a plain yes (`yes`: the last thing heard was one), in time (`at`).
  // Either a `change` to their account or an `approval` waiting in Tucano.
  pending?: { change?: Lookup; approval?: string; args: string; summary: string; at: number; heavy?: boolean; read?: boolean; heard?: boolean; yes?: boolean; no?: boolean }
  question?: string // the last thing the agent asked
  agreed?: string // that question, once a plain yes answered it: goes with the next request, and only that one
  work?: Work // what a linked team caller had asked for
  running?: string // the change being made right now, in words
  helping?: string // what the agent itself was asked and hasn't answered yet
  helped?: number
  searches?: number // on the web, so far
  late?: boolean // the help asked for was already written down to be answered by message
  timer?: NodeJS.Timeout
}

export const phoneOf = (chat: string, known?: string): string => known?.replace(/\D/g, '') || (chat.endsWith('@s.whatsapp.net') ? chat.split('@')[0]!.replace(/\D/g, '') : '')

const noteOf = (reason: CallEndReason, spoke: boolean): string | undefined => {
  switch (reason) {
    case 'no_audio':
      return L('core.calls.note.noAudio')
    case 'voice_lost':
      return L('core.calls.note.voiceLost')
    case 'limit':
      return L('core.calls.note.limit')
    case 'disconnected':
      return L('core.calls.note.disconnected')
    case 'failed':
      return L('core.calls.note.failed')
    default:
      return spoke ? undefined : L('core.calls.note.nobodySpoke')
  }
}

const BROKEN: CallEndReason[] = ['failed', 'voice_lost', 'disconnected']

export class CallRecords {
  private timers = new Set<NodeJS.Timeout>()
  private wakes = new Map<string, { day: number; n: number }>() // kept in memory: it only guards against a flood in one day
  private held: { row: CallRow; noAudio: boolean }[] = [] // wakes that came while the agents were paused: also marked in the store, so a restart meanwhile doesn't lose them
  private closed = false

  constructor(private deps: RecordDeps) {}

  person(numberId: string, chat: string, phone?: string): { name: string; phone: string } {
    const c = this.deps.chat(numberId, chat)
    const name = c?.name && !/^\+?\d+$/.test(c.name) && c.name !== chat.split('@')[0] ? c.name : ''
    return { name, phone: phoneOf(chat, phone ?? c?.phone) }
  }

  cardOf(row: CallRow, speaking?: 'agent' | 'person'): CallCard {
    const p = this.person(row.numberId, row.chat)
    return {
      id: row.id,
      numberId: row.numberId,
      numberName: this.deps.number(row.numberId)?.name ?? '',
      chat: row.chat,
      person: p.name || (p.phone ? `+${p.phone}` : L('core.calls.prompt.someone')),
      direction: row.direction,
      state: row.state,
      startedAt: row.startedAt,
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.state === 'ringing' ? {} : row.state !== 'live' ? { seconds: row.seconds } : speaking ? { speaking } : {}),
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.agreed.length ? { agreed: row.agreed } : {}),
      ...(row.done?.length ? { done: row.done } : {}),
      ...(row.toConfirm?.length ? { toConfirm: row.toConfirm } : {}),
      ...(row.turns.length ? { turns: row.turns } : {}),
      ...(row.note ? { note: row.note } : {})
    }
  }

  // Posts the call's message, or updates it. A failure here never touches the call.
  private post(row: CallRow, speaking?: 'agent' | 'person'): void {
    try {
      this.deps.store.put(row)
      const id = this.deps.card(row.agentId, this.cardOf(row, speaking), row.messageId)
      if (id && id !== row.messageId) {
        row.messageId = id
        this.deps.store.put(row)
      }
    } catch (e) {
      log(e)
    }
  }

  // The card of a call the agent is placing, as soon as it starts.
  ringing(call: Live): void {
    this.post(call.row)
    this.deps.changed()
  }

  // The card of a call that is on: now when a second has passed since the last one, else at that second's end.
  update(call: Live): void {
    if (!call.shown || call.timer || call.row.state !== 'live') return // over: what is kept of it isn't touched from here
    const wait = call.shownAt + CARD_EVERY_MS - Date.now()
    const show = (): void => {
      call.timer = undefined
      call.shownAt = Date.now()
      // The seconds so far are kept with the row, so a restart in the middle of the call still counts them.
      call.row.seconds = Math.max(0, Math.round((call.shownAt - call.row.startedAt) / 1000))
      this.post(call.row, call.speaking)
    }
    if (wait <= 0) return show()
    call.timer = setTimeout(show, wait)
    call.timer.unref()
  }

  // How a call ends. One that came in and was never answered leaves no message; one the agent placed has its card
  // already, which says so, and the agent isn't woken.
  close(call: Live, reason: CallEndReason, seconds: number, why?: string): void {
    if (call.timer) clearTimeout(call.timer)
    call.timer = undefined
    const row = call.row
    if (row.state === 'ringing') {
      const missed = reason === 'not_answered' || reason === 'requested'
      row.state = missed ? 'missed' : 'failed'
      row.seconds = 0
      const note = why ?? (reason === 'requested' ? L('core.calls.note.cancelled') : missed ? undefined : reason === 'failed' ? L('core.calls.note.notPlaced') : noteOf(reason, false))
      if (note) row.note = note
      this.post(row)
      this.deps.changed()
      return
    }
    if (row.state !== 'live') return
    row.seconds = Math.max(0, Math.round(seconds))
    const spoke = row.turns.some((t) => t.who === 'person')
    if (!call.shown && !row.seconds) {
      row.state = 'missed'
      try {
        this.deps.store.put(row)
      } catch (e) {
        log(e)
      }
      this.deps.changed()
      return
    }
    const state: CallState = reason === 'no_audio' || (BROKEN.includes(reason) && !spoke) ? 'failed' : 'done'
    row.state = state
    const summaryComing = spoke && !!row.conversationId
    const note = why ?? noteOf(reason, spoke) ?? (summaryComing ? undefined : L('core.calls.note.noSummary'))
    if (note) row.note = note
    this.post(row)
    this.deps.changed() // the day's minutes moved
    // Unheard: the agent offers to go on by message at once, whether or not a summary is still coming.
    if (reason === 'no_audio') this.wake(row, true)
    if (!summaryComing) return reason === 'no_audio' ? undefined : this.wake(row, false)
    const until = Date.now() + SUMMARY_WAIT_MS
    try {
      this.deps.store.await({ id: row.id, until })
    } catch (e) {
      log(e)
    }
    this.follow(row.id, until, SUMMARY_FIRST_MS)
  }

  // Waits for the service's summary; the turns are the ones heard here.
  private follow(id: string, until: number, wait: number): void {
    if (this.closed) return
    const t = setTimeout(() => {
      this.timers.delete(t)
      void this.look(id, until).catch(log)
    }, wait)
    t.unref()
    this.timers.add(t)
  }

  private async look(id: string, until: number): Promise<void> {
    const conversation = this.deps.store.call(id)?.conversationId
    const said = conversation ? await this.deps.result(conversation) : undefined
    if (this.closed) return
    const row = this.deps.store.call(id) // read again: the number may be gone meanwhile
    if (!row) return this.deps.store.settled(id)
    if (!said?.summary && !said?.done && conversation && Date.now() < until) return this.follow(id, until, SUMMARY_EVERY_MS)
    // A call cut off by a restart: the service's own length is the more complete count when it is longer.
    if (said?.seconds && (!row.seconds || row.note === L('core.calls.note.interrupted'))) row.seconds = Math.max(row.seconds, said.seconds)
    if (said?.summary) row.summary = said.summary.slice(0, SUMMARY_MAX)
    else if (!row.summary) row.note ??= L('core.calls.note.noSummary')
    this.deps.store.settled(id) // before the wake, so a restart can't wake twice
    this.post(row)
    // Nobody heard and still owed: held by a pause until now (such a call never waits for a summary).
    this.wake(row, row.note === L('core.calls.note.noAudio') && !row.turns.some((t) => t.who === 'person'))
  }

  private wake(row: CallRow, noAudio: boolean): void {
    // A wake is a run of the agent: only a call with something to act on, and at most WAKES_PER_DAY a day per number.
    // A call the agent placed that was picked up always wakes it: it was told the summary would come.
    // One nobody was heard on has woken it already, as the call ended (close).
    const placedUp = row.direction === 'out' && (row.state === 'done' || row.state === 'failed') && row.note !== L('core.calls.note.noAudio')
    const owed = noAudio || placedUp || (row.state === 'done' && (!!row.summary || row.agreed.length > 0 || !!row.toConfirm?.length || row.turns.some((t) => t.who === 'person')))
    if (!owed || this.closed) return
    if (this.deps.paused()) {
      try {
        this.deps.store.await({ id: row.id, until: Date.now() }) // `recover` takes it from here
      } catch (e) {
        log(e)
      }
      this.held.push({ row, noAudio })
      return
    }
    this.deliver(row, noAudio)
  }

  private deliver(row: CallRow, noAudio: boolean): void {
    const day = dayStart(Date.now())
    const cur = this.wakes.get(row.numberId)
    const n = cur && cur.day === day ? cur.n : 0
    if (n >= WAKES_PER_DAY) return
    this.wakes.set(row.numberId, { day, n: n + 1 })
    try {
      this.deps.wake(row.agentId, this.cardOf(row), noAudio)
    } catch (e) {
      log(e)
    }
  }

  // The agents are running again: the wakes held during the pause go, each once.
  flush(): void {
    if (this.closed || this.deps.paused() || !this.held.length) return
    for (const h of this.held.splice(0)) {
      this.deps.store.settled(h.row.id)
      this.deliver(h.row, h.noAudio)
    }
  }

  // At start: calls the app left on are closed, and the summaries still owed are waited for again.
  recover(): void {
    for (const p of this.deps.store.pending()) this.follow(p.id, p.until, SUMMARY_FIRST_MS)
    for (const row of this.deps.store.live()) {
      // The seconds kept on the row (the last update) are what the call had when the app stopped: they still count.
      if (row.state === 'live' && Date.now() - row.startedAt <= STALE_MS && row.messageId) {
        this.close({ id: row.id, row, shown: true, shownAt: 0 }, 'disconnected', row.seconds, L('core.calls.note.interrupted'))
        continue
      }
      row.state = 'failed'
      row.note ??= L('core.calls.note.interrupted')
      if (row.messageId) this.post(row)
      else this.deps.store.put(row)
    }
  }

  // A number is leaving: the cards still waiting for a summary stop waiting.
  forget(numberId: string): void {
    this.held = this.held.filter((h) => h.row.numberId !== numberId)
    for (const p of this.deps.store.pending()) {
      const row = this.deps.store.call(p.id)
      if (row && row.numberId !== numberId) continue
      this.deps.store.settled(p.id)
      if (!row) continue
      if (!row.summary) row.note ??= L('core.calls.note.noSummary')
      this.post(row)
    }
    this.deps.store.removeNumber(numberId)
  }

  stop(): void {
    this.closed = true
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }
}

export function log(e: unknown): void {
  console.error('[calls]', e instanceof Error ? e.message : String(e))
}
