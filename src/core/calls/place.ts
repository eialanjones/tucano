// A call the agent places. Everything that may refuse one is decided here, when it is asked for; then it rings,
// the voice is got ready meanwhile, and it is connected only once the person picks up, so nothing is said to a
// phone that is still ringing. From there on it is a call like any other (index.ts, record.ts).
import { randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import { errorFor } from '../../shared/errors'
import { CALLS_AT_ONCE, openNow, type CallSettings } from '../../shared/calls'
import { answererOf, dayStart, isGroupChat } from '../../shared/whatsapp'
import { voiceKey } from './elevenlabs'
import type { CallEndReason, CallEvent } from './policy'
import { GOODBYE_SECONDS, prepareVoice, type Voice, type VoiceHost } from './prepare'
import type { CallNumber } from './ports'
import { REASON_MAX } from './prompt'
import { log, type Live, type Placed } from './record'
import type { CallStore } from './store'

// A little over the program's own limits: placing it (15 s), ringing (45 s) and connecting the voice (10 s).
const GIVE_UP_MS = 80_000
const ONE_PERSON = /@(s\.whatsapp\.net|lid)$/

export interface PlaceAsk {
  agentId: string
  numberId: string
  chat: string
  reason: string
  askedAt?: number // when a person of the team typed the request: a call unanswered before it doesn't hold this one
}

// `refused`: nothing was dialed, and why, in words for the agent.
export type PlaceResult = { refused: string } | { outcome: Placed }

export interface PlaceHost extends VoiceHost {
  store: CallStore
  live: Map<string, Live>
  capable: Set<string>
  problems: Map<string, string>
  stamps: Map<string, number>
  settingsOf(n: CallNumber): CallSettings
  on(numberId: string): Live[]
  left(settings: CallSettings, usedSeconds: number, others: Live[]): number
  end(numberId: string, call: Live, reason: CallEndReason, seconds: number, why?: string): void
}

// What the link program knows the call by: its own id, or our ref until it has given one.
export const which = (call: Live): { call: string } | { ref: string } => (call.out && !call.out.bound ? { ref: call.id } : { call: call.id })

// The call is over: whoever waits for it hears how it came out (one that was already settled keeps its outcome). Before the record closes it.
export function settle(call: Live, reason: CallEndReason): void {
  if (!call.out) return
  clearTimeout(call.out.timer)
  const rang = call.row.state === 'ringing'
  if (!rang) return call.out.settle('dropped') // picked up, and over before the voice was on: the record tells the agent how it ended
  call.out.settle(reason === 'not_answered' ? 'unanswered' : reason === 'requested' ? 'cancelled' : 'failed')
}

export class Outgoing {
  constructor(private h: PlaceHost) {}

  // No await between the checks and the call being kept: two asks at once never dial one person twice.
  place(ask: PlaceAsk): Promise<PlaceResult> {
    const n = this.h.deps.port.number(ask.numberId)
    const settings = n && this.h.settingsOf(n)
    if (!n || n.kind !== 'qr' || !settings?.enabled || !settings.outgoing) return refused(L('core.calls.place.off'))
    if (n.status !== 'connected' || !this.h.capable.has(n.id) || !voiceKey() || !this.h.voice.ready) return refused(L('core.calls.place.notReady'))
    if (isGroupChat(ask.chat) || !ONE_PERSON.test(ask.chat)) return refused(L('core.calls.place.notPerson'))
    const wroteAt = this.h.deps.port.chat(n.id, ask.chat)?.inboundAt
    if (wroteAt === undefined) return refused(L('core.calls.place.neverWrote'))
    const agent = this.h.deps.agent(ask.agentId)
    if (!agent || agent.archived || answererOf(this.h.deps.port.access(n.id), ask.chat) !== agent.id) return refused(L('core.calls.place.notYours'))
    const now = Date.now()
    if (!this.h.desk.team(settings, ask.chat) && !openNow(settings.hours, now)) return refused(L('core.calls.place.hours'))
    if (this.h.deps.teamPaused()) return refused(L('core.calls.place.teamPaused'))
    if (this.h.deps.port.paused(n.id).includes(ask.chat)) return refused(L('core.calls.place.someoneThere'))
    const others = this.h.on(n.id)
    if (others.some((c) => c.row.chat === ask.chat)) return refused(L('core.calls.place.already'))
    if (others.length >= CALLS_AT_ONCE) return refused(L('core.calls.place.busy'))
    const left = this.h.left(settings, this.h.store.secondsSince(n.id, dayStart(now)), others)
    if (left < 60) return refused(L('core.calls.place.minutes'))
    if (this.h.store.tried(n.id, ask.chat, dayStart(now), Math.max(wroteAt, ask.askedAt ?? 0))) return refused(L('core.calls.place.unanswered'))

    const ref = randomUUID()
    let done!: (outcome: Placed) => void
    const outcome = new Promise<Placed>((resolve) => (done = resolve))
    const call: Live = {
      id: ref,
      row: { id: ref, numberId: n.id, chat: ask.chat, agentId: agent.id, direction: 'out', state: 'ringing', startedAt: now, seconds: 0, agreed: [], turns: [], reason: ask.reason.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX) },
      shown: false,
      shownAt: 0,
      maxSeconds: Math.floor(Math.min(settings.minutesPerCall * 60, left)),
      out: { bound: false, settle: done }
    }
    this.h.live.set(ref, call)
    this.h.stamps.set(n.id, now)
    this.h.records.ringing(call)
    // Got ready while it rings, so the voice starts at once when they pick up. A failure here is tried again then.
    call.out!.voice = this.prepare(call).catch((e: unknown) => {
      log(e)
      return undefined
    })
    call.out!.timer = setTimeout(() => this.drop(n.id, call), GIVE_UP_MS)
    call.out!.timer.unref()
    void this.h.deps.port.request(n.id, 'call_place', { chat: ask.chat, ref }).catch((e: unknown) => this.notPlaced(n.id, call, e))
    return outcome.then((o) => ({ outcome: o }))
  }

  // The program has dialled and says which call it is.
  placed(numberId: string, e: Extract<CallEvent, { event: 'call_placed' }>): void {
    const call = this.h.live.get(e.ref)
    if (!call?.out || call.row.numberId !== numberId) {
      // Given up here meanwhile: it must not stay ringing.
      void this.h.deps.port.request(numberId, 'call_hangup', { call: e.call }).catch(() => undefined)
      return
    }
    this.h.live.delete(e.ref)
    call.id = e.call
    call.out.bound = true
    this.h.live.set(e.call, call)
  }

  // They picked up. The call's time, on the clock and in the day's minutes, starts now.
  accepted(numberId: string, e: Extract<CallEvent, { event: 'call_accepted' }>): void {
    const call = this.h.live.get(e.call)
    if (!call?.out || call.row.numberId !== numberId || call.row.state !== 'ringing') return
    clearTimeout(call.out.timer)
    call.row.state = 'live'
    call.row.startedAt = Date.now()
    call.shown = true
    call.shownAt = 0
    this.h.records.update(call)
    void this.connect(numberId, call).catch(log)
  }

  private async prepare(call: Live): Promise<Voice> {
    const n = this.h.deps.port.number(call.row.numberId)
    const agent = this.h.deps.agent(call.row.agentId)
    if (!n || !agent) throw new Error('the call has no number or agent left')
    return prepareVoice(this.h, n, call, agent, this.h.settingsOf(n), call.maxSeconds!)
  }

  private async connect(numberId: string, call: Live): Promise<void> {
    const picked = Date.now()
    try {
      const voice = (await call.out!.voice) ?? (await this.prepare(call))
      if (this.h.live.get(call.id) !== call) return // over meanwhile
      await this.h.deps.port.request(numberId, 'call_answer', { call: call.id, url: voice.url, init: voice.init, maxSeconds: call.maxSeconds! + GOODBYE_SECONDS })
      console.log('[calls]', `our call connected in ${Date.now() - picked}ms`)
      if (this.h.problems.delete(numberId)) this.h.deps.port.changed()
      call.out!.settle('answered')
    } catch (err) {
      log(err)
      if (this.h.live.get(call.id) !== call) return
      const code = (err as { code?: string }).code
      // `no_call`: they hung up before the voice was on, which is no one's problem.
      if (code !== 'no_call') this.h.problems.set(numberId, code === 'voice_unavailable' ? L('core.calls.voiceUnreachable') : errorFor(err, true))
      this.drop(numberId, call, code === 'no_call')
    }
  }

  // The program refused to dial, or never answered the ask.
  private notPlaced(numberId: string, call: Live, err: unknown): void {
    log(err)
    // Ended or picked up meanwhile (after a stop, nothing may touch the data again).
    if (this.h.live.get(call.id) !== call || call.row.state !== 'ringing') return
    const code = (err as { code?: string }).code
    if (code === 'no_call') return this.h.end(numberId, call, 'requested', 0) // cancelled while it was being placed
    if (code === 'busy') call.out!.settle('busy')
    this.drop(numberId, call, code !== 'no_answer')
  }

  // Ends it as failed, hanging up unless the program no longer has it (`gone`).
  private drop(numberId: string, call: Live, gone = false): void {
    if (this.h.live.get(call.id) !== call) return
    if (!gone) void this.h.deps.port.request(numberId, 'call_hangup', which(call)).catch(log)
    this.h.end(numberId, call, 'failed', 0)
  }
}

const refused = (why: string): Promise<PlaceResult> => Promise.resolve({ refused: why })
