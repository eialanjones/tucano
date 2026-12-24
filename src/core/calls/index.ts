// Calls on a number linked by QR code, answered by the agent that already answers that conversation, with a
// voice service's voice. The link program (native/whatsapp) carries the sound and only takes the calls the
// policy sent from here allows; this service decides it, answers, serves what the voice asks during the call and
// keeps the record (record.ts). Nothing here may take messages down: a link program that dies during a call
// gets calls switched off for that number.
import { randomUUID } from 'node:crypto'
import { inLang, L } from '../../shared/lang'
import { errorFor, UserError } from '../../shared/errors'
import { clampCallSettings, defaultCallSettings, TURN_TEXT_MAX, TURNS_MAX, type CallCard, type CallSettings, type CallsState } from '../../shared/calls'
import { ALL_CHATS, answererOf, dayStart, type WhatsAppAccess, type WhatsAppChat, type WhatsAppKind, type WhatsAppMessage, type WhatsAppSettings, type WhatsAppStatus } from '../../shared/whatsapp'
import { ElevenLabs, initData, voiceKey } from './elevenlabs'
import { answeringAgent, NOBODY, policyOf, type CallEndReason, type CallEvent, type CallsEvent, type PolicyInput } from './policy'
import { clientLookups, clientOf } from './client-account'
import { lookupList, lookupsFor, runLookup, stillAllowed, type Lookup, type LookupDeps } from './lookups'
import { braceSafe, buildPrompt, defaultGreeting } from './prompt'
import { CallRecords, log, type Live } from './record'
import { CallStore, callsWaiting } from './store'
import { linkTakesCalls } from './support'
import { withoutVoiceTags } from './text'

const TICK_MS = 60_000
const CRASH_WINDOW_MS = 10 * 60_000 // two unexpected deaths of a program this close switch calls off
const CRASH_AROUND_CALL_MS = 60_000 // a death this soon after a call rang or ended is a fault of the calls
const AGREED_MAX = 20
const AGREED_TEXT_MAX = 500
const ANSWER_MAX = 6_000
const GOODBYE_SECONDS = 12 // the voice says goodbye when the time is up, before the link cuts the line
const CHAT_MESSAGES = 30
const RECENT_MESSAGES = 12

export interface CallNumber {
  id: string
  name: string
  kind: WhatsAppKind
  settings: WhatsAppSettings
  status: WhatsAppStatus
}

// What the calls use of the numbers (callsPort in src/core/whatsapp/index.ts).
export interface CallsPort {
  number(id: string): CallNumber | undefined
  access(numberId: string): WhatsAppAccess[]
  chat(numberId: string, chat: string): WhatsAppChat | undefined
  messages(numberId: string, chat: string, limit: number): WhatsAppMessage[]
  paused(numberId: string): string[]
  saveCalls(numberId: string, s: CallSettings): void
  restartLink(numberId: string, force?: boolean): Promise<void> // a new run of its link program, keeping the session; `force`: one that fell, too
  request(numberId: string, cmd: string, params: Record<string, unknown>): Promise<unknown> // at once: never behind the sends
  changed(): void // the screen reads again
}

export interface CallsDeps {
  dir: string // the data folder
  port: CallsPort
  agent(id: string): { id: string; name: string; role: string; instructions: string; archived?: boolean } | undefined
  voice(agentId: string): string | undefined // a voice id
  wiki(agentId: string, query: string): string // the agent's own wiki search, as text; '' when it has none
  lookups: LookupDeps // what the agent reads in its connectors, for the callers allowed to ask
  teamPaused(): boolean // "Pausar tudo": the agents are paused
  language(): string
  workspace(): string
  card(agentId: string, card: CallCard, existingMessageId?: string): string | undefined
  wake(agentId: string, card: CallCard, noAudio: boolean): void
  notice(agentId: string | undefined, title: string, body: string): void // the owner hears that something broke
  voiceService?: ElevenLabs
  takesCalls?: () => Promise<boolean>
}

export class Calls {
  private store: CallStore
  private voice: ElevenLabs
  private records: CallRecords
  private live = new Map<string, Live>() // the call on each number: one at a time
  private capable = new Set<string>() // numbers whose link program is running with calls
  private refused = new Set<string>() // numbers whose link program couldn't attach calls
  private sent = new Map<string, string>() // the last policy each program was given
  private problems = new Map<string, string>() // the last thing that went wrong, per number
  private chains = new Map<string, Promise<unknown>>() // one change to a number at a time
  private timer?: NodeJS.Timeout
  private supported?: boolean
  private turning = new Set<string>() // numbers being switched on right now
  private deaths = new Map<string, number[]>() // when each number's program died on its own, lately
  private stamps = new Map<string, number>() // when a call last rang or ended, per number
  private seenPaused: boolean // the team pause as the screen last heard it
  private closed = false

  constructor(private deps: CallsDeps) {
    this.seenPaused = deps.teamPaused()
    this.store = new CallStore(deps.dir)
    this.voice = deps.voiceService ?? new ElevenLabs(deps.dir)
    this.records = new CallRecords({
      store: this.store,
      number: (id) => deps.port.number(id),
      chat: (id, chat) => deps.port.chat(id, chat),
      result: (c) => this.voice.result(c),
      card: (a, c, m) => deps.card(a, c, m),
      wake: (a, c, n) => deps.wake(a, c, n),
      paused: () => deps.teamPaused(),
      changed: () => deps.port.changed()
    })
  }

  // After the app is ready: what was left open is closed, and what support there is gets looked up.
  start(): void {
    this.closed = false
    try {
      if (callsWaiting(this.deps.dir)) this.records.recover()
    } catch (e) {
      log(e)
    }
    void this.support()
  }

  // Before the numbers stop: calls on are closed here, since their programs won't be heard again.
  stop(): void {
    for (const [numberId, call] of this.live) this.end(numberId, call, 'disconnected', this.elapsed(call), L('core.calls.note.interrupted'))
    this.closed = true
    this.records.stop()
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.store.close()
  }

  private async support(): Promise<boolean> {
    return (this.supported = await (this.deps.takesCalls ?? linkTakesCalls)())
  }

  private settingsOf(n: CallNumber): CallSettings {
    return n.settings.calls ? clampCallSettings(n.settings.calls) : defaultCallSettings()
  }

  private need(id: string): CallNumber {
    const n = this.deps.port.number(id)
    if (!n) throw new UserError(L('core.whatsapp.index.thatWhatsappNumberNoLonger'))
    return n
  }

  private elapsed(call: Live): number {
    return call.shown ? (Date.now() - call.row.startedAt) / 1000 : 0
  }

  // ---------- what the screen reads and does ----------

  private why(n: CallNumber): string | undefined {
    if (n.kind !== 'qr') return L('core.calls.onlyQr')
    if (!this.supported) return L('core.calls.programCantCall') // a program that refused calls this time is tried again on Turn on
    if (!voiceKey()) return L('core.calls.noKey')
    return undefined
  }

  async state(numberId: string): Promise<CallsState> {
    await this.support()
    const n = this.need(numberId)
    const why = this.why(n)
    const problem = this.problems.get(numberId)
    const settings = this.settingsOf(n)
    const paused = settings.enabled && this.deps.teamPaused()
    return {
      available: !why,
      ...(why ? { why } : {}),
      settings: { ...settings, lookups: settings.lookups.filter((l) => this.deps.lookups.admin(l.by)), clients: { ...settings.clients, see: settings.clients.see && this.deps.lookups.admin(settings.clients.by) } },
      usedToday: Math.ceil(this.store.secondsSince(numberId, dayStart(Date.now())) / 60),
      ...(problem ? { problem } : {}),
      ...(paused ? { paused: true } : {})
    }
  }

  // Answers only once calls are really on, or have failed (off again, with `problem` saying why).
  // `by`: the admin making the change, kept with each caller they allow to ask for data.
  update(numberId: string, patch: Partial<CallSettings>, by: string): Promise<CallsState> {
    const run = (this.chains.get(numberId) ?? Promise.resolve()).then(() => this.apply(numberId, patch, by))
    this.chains.set(numberId, run.catch(() => undefined))
    return run
  }

  private async apply(numberId: string, patch: Partial<CallSettings>, by: string): Promise<CallsState> {
    const n = this.need(numberId)
    if (n.kind !== 'qr') throw new UserError(L('core.calls.onlyQr'))
    const cur = this.settingsOf(n)
    const given = Object.fromEntries(Object.entries(patch ?? {}).filter(([, v]) => v !== undefined)) as Partial<CallSettings>
    // Each caller keeps the admin who allowed them. One whose admin is no longer an admin is left out, to be allowed
    // again by someone: never moved to another admin's accounts.
    if (Array.isArray(given.lookups))
      given.lookups = given.lookups.flatMap((l) => {
        const had = cur.lookups.find((x) => x.chat === l?.chat)
        // One that comes with an admin but isn't kept anymore is an old copy of the list.
        if (had ? !this.deps.lookups.admin(had.by) : l?.by) return []
        const own = typeof l?.own === 'boolean' ? l.own : had?.own // an older app doesn't say it: it stays as it was
        // Opened from their own account to all the agent reads: that is on whoever opened it.
        return [{ chat: l?.chat, by: had && !(had.own && !own) ? had.by : by, own }]
      })
    if (given.clients) given.clients = { see: given.clients.see === true, by }
    const next = clampCallSettings({ ...cur, ...given, hours: given.hours ? { ...cur.hours, ...given.hours } : cur.hours, enabled: cur.enabled })
    this.problems.delete(numberId)
    this.deps.port.saveCalls(numberId, next)
    if (given.enabled === true) await this.turnOn(numberId, next)
    else if (given.enabled === false && cur.enabled) await this.turnOff(numberId, next)
    this.push(numberId)
    this.deps.port.changed()
    return this.state(numberId)
  }

  private async turnOn(numberId: string, settings: CallSettings): Promise<void> {
    this.turning.add(numberId)
    this.deaths.delete(numberId)
    this.stamps.delete(numberId)
    try {
      await this.support()
      this.refused.delete(numberId)
      const why = this.why(this.need(numberId))
      if (why) throw new UserError(why)
      if (this.need(numberId).status !== 'connected') throw new UserError(L('core.calls.connectFirst'))
      await this.voice.ensure() // made on the first activation, checked and remade if gone on the next ones
      if (settings.enabled && this.capable.has(numberId)) return
      this.deps.port.saveCalls(numberId, { ...settings, enabled: true })
      await this.deps.port.restartLink(numberId)
      if (!this.capable.has(numberId)) throw new UserError(L(this.refused.has(numberId) ? 'core.calls.programCantCall' : 'core.calls.startFailed'))
    } catch (e) {
      log(e)
      this.problems.set(numberId, errorFor(e, true))
      const n = this.deps.port.number(numberId)
      // It was connected a moment ago: it is linked again even if the attempt took it down.
      if (n && this.settingsOf(n).enabled) await this.turnOff(numberId, this.settingsOf(n), true)
    } finally {
      this.turning.delete(numberId)
    }
  }

  private async turnOff(numberId: string, settings: CallSettings, force = false): Promise<void> {
    await this.dropped(numberId)
    this.deps.port.saveCalls(numberId, { ...settings, enabled: false })
    await this.deps.port.restartLink(numberId, force).catch(log)
  }

  async hangup(callId: string): Promise<void> {
    for (const [numberId, call] of this.live) {
      if (call.row.id !== callId) continue
      try {
        await this.deps.port.request(numberId, 'call_hangup', { call: call.id })
      } catch (e) {
        log(e)
        this.end(numberId, call, 'requested', this.elapsed(call)) // the program no longer has it
      }
    }
  }

  // ---------- who may call ----------

  private input(n: CallNumber): PolicyInput {
    const now = Date.now()
    return {
      settings: this.settingsOf(n),
      access: this.deps.port.access(n.id),
      live: (id) => {
        const a = this.deps.agent(id)
        return !!a && !a.archived
      },
      paused: this.deps.port.paused(n.id),
      teamPaused: this.deps.teamPaused(),
      usedSeconds: this.store.secondsSince(n.id, dayStart(now)),
      now
    }
  }

  // Gives the program the policy, when it differs from what it has. What the program holds is unknown (and so always
  // sent) except right after its `ready`, when it holds nobody.
  private push(numberId: string): void {
    if (this.closed || !this.capable.has(numberId)) return
    try {
      const n = this.deps.port.number(numberId)
      if (!n) return
      const policy = voiceKey() && this.voice.ready ? policyOf(this.input(n)) : NOBODY
      const next = JSON.stringify(policy)
      if (next === this.sent.get(numberId)) return
      this.sent.set(numberId, next)
      void this.deps.port.request(numberId, 'calls_policy', { ...policy }).catch((e: unknown) => {
        this.sent.delete(numberId)
        log(e)
      })
    } catch (e) {
      log(e)
    }
  }

  // Something about the numbers changed (rules, settings, a pause, an agent), or a minute went by.
  changed(): void {
    this.records.flush() // wakes held while the agents were paused go, now that they may run
    const paused = this.deps.teamPaused()
    const flipped = this.seenPaused !== paused
    this.seenPaused = paused
    if (flipped) this.deps.port.changed() // the number's screen says whether the team is paused
    for (const id of this.capable) this.push(id)
    for (const [numberId, call] of this.live) {
      const agent = this.deps.agent(call.row.agentId)
      const may = agent && !agent.archived && answererOf(this.deps.port.access(numberId), call.row.chat) === agent.id
      if (!may) void this.hangup(call.row.id)
    }
  }

  // ---------- what the link says ----------

  // Whether this number's link program is to be started with calls.
  async wants(numberId: string): Promise<boolean> {
    const n = this.deps.port.number(numberId)
    if (!n || !this.settingsOf(n).enabled || !voiceKey() || !(await this.support())) return false
    if (!this.voice.current) void this.voice.ensure().then(() => this.push(numberId), log)
    return true
  }

  event(numberId: string, e: CallsEvent): void {
    if (this.closed) return
    switch (e.event) {
      case 'ready':
      case 'calls_status': // the library could not attach to a new connection
        // A new program holds nobody until its first policy; a new connection says nothing of what it holds.
        if (e.event === 'ready') this.sent.set(numberId, JSON.stringify(NOBODY))
        else this.sent.delete(numberId)
        if (e.calls === true) {
          this.capable.add(numberId)
          this.refused.delete(numberId)
          if (!this.timer) {
            this.timer = setInterval(() => this.changed(), TICK_MS)
            this.timer.unref()
          }
          this.push(numberId)
        } else {
          this.capable.delete(numberId)
          // Only a program started with calls says anything about them.
          if (e.calls === false) {
            this.refused.add(numberId)
            this.problems.set(numberId, L('core.calls.programCantCall'))
            console.error('[calls]', 'the link program could not attach calls:', String(e.callsProblem ?? '').slice(0, 200))
            this.deps.port.changed()
          }
        }
        return
      case 'connected':
        this.sent.delete(numberId)
        this.push(numberId)
        return
      case 'call_ringing':
        this.stamps.set(numberId, Date.now())
        void this.answer(numberId, e).catch(log)
        return
      case 'call_skipped':
        this.stamps.set(numberId, Date.now())
        console.log('[calls]', `left ringing on the phone: ${String(e.reason)}`)
        return
      default:
        this.during(numberId, e)
    }
  }

  private during(numberId: string, e: Exclude<CallEvent, { event: 'call_ringing' | 'call_skipped' }>): void {
    const call = this.live.get(numberId)
    if (!call || call.id !== e.call) return
    switch (e.event) {
      case 'call_started':
        if (e.conversation) call.row.conversationId = e.conversation
        this.answered(call)
        return
      case 'call_turn': {
        const turn = { who: e.who === 'agent' ? ('agent' as const) : ('person' as const), text: (e.who === 'agent' ? withoutVoiceTags(String(e.text ?? '')) : String(e.text ?? '')).slice(0, TURN_TEXT_MAX) }
        if (!e.fix && !/[\p{L}\p{N}]/u.test(turn.text)) return // the service writes silence down as "..."
        const last = e.fix ? call.row.turns.map((t) => t.who).lastIndexOf('agent') : -1
        if (last >= 0) call.row.turns.splice(last, 1, ...(turn.text ? [turn] : []))
        else if (turn.text && call.row.turns.length < TURNS_MAX) call.row.turns.push(turn)
        call.speaking = turn.who
        this.records.update(call)
        return
      }
      case 'call_tool':
        void this.tool(numberId, call, e)
        return
      case 'call_ended':
        // Numbers only: no name, no phone, nothing that was said.
        console.log('[calls]', `ended: ${String(e.reason)}${e.detail ? ` (${String(e.detail).replace(/\d{6,}/g, '…').slice(0, 120)})` : ''} after ${Number(e.seconds) || 0}s ${JSON.stringify(e.metrics ?? {})}`)
        this.end(numberId, call, e.reason, Number(e.seconds) || 0)
    }
  }

  private answered(call: Live): void {
    if (call.shown || call.row.state !== 'live') return
    call.shown = true
    call.shownAt = 0
    if (this.problems.delete(call.row.numberId)) this.deps.port.changed()
    this.records.update(call)
  }

  private end(numberId: string, call: Live, reason: CallEndReason, seconds: number, why?: string): void {
    if (this.live.get(numberId) !== call) return
    this.live.delete(numberId)
    this.stamps.set(numberId, Date.now())
    try {
      this.records.close(call, reason, seconds, why)
    } catch (e) {
      log(e)
    }
    this.push(numberId) // the day's minutes may be used up now
  }

  // A call rang inside the policy: it is looked at again, and answered only if it still may be. Otherwise
  // nothing is done and it keeps ringing on the phone.
  private async answer(numberId: string, e: Extract<CallEvent, { event: 'call_ringing' }>): Promise<void> {
    const rang = Date.now()
    const n = this.deps.port.number(numberId)
    if (!n || this.live.has(numberId) || !voiceKey() || !this.voice.ready) {
      console.log('[calls]', `left ringing on the phone: ${this.live.has(numberId) ? 'busy' : 'the voice is not ready'}`)
      return
    }
    const input = this.input(n)
    const agentId = answeringAgent(input, e.chat)
    const agent = agentId ? this.deps.agent(agentId) : undefined
    if (!agent) {
      console.log('[calls]', 'left ringing on the phone: not allowed any more')
      return
    }
    const settings = input.settings
    const call: Live = { id: e.call, row: { id: e.call, numberId, chat: e.chat, agentId: agent.id, direction: 'in', state: 'live', startedAt: rang, seconds: 0, agreed: [], turns: [] }, shown: false, shownAt: 0 }
    if (this.store.call(e.call)) call.row.id = `${e.call}:${randomUUID()}` // never written over an earlier call
    this.live.set(numberId, call)
    let asked = false // the answer went to the program: it may have taken the call
    try {
      const person = this.records.person(numberId, e.chat, e.phone)
      const [url, client] = await Promise.all([this.voice.signedUrl(), this.asksAsClient(settings, e.chat) ? clientOf(this.deps.lookups, person.phone, e.chat) : undefined])
      const signed = Date.now()
      const language = this.deps.language() === 'pt' ? ('pt' as const) : ('en' as const)
      const voiceId = this.deps.voice(agent.id)
      const recent = this.recent(numberId, agent.id, e.chat, RECENT_MESSAGES).map((m) => ({ fromMe: m.fromMe, text: m.text }))
      call.client = client
      const lookups = (call.lookups = this.mayAsk(settings, call))
      const words = inLang(language, () => ({
        prompt: buildPrompt({ agent, team: this.deps.workspace(), person, numberName: n.name, recent, minutesPerCall: settings.minutesPerCall, extra: settings.instructions, ...(client && lookups.length ? { client: client.name } : {}), lookups: lookupList(lookups), zone: settings.hours.tz }),
        firstMessage: settings.greeting ? braceSafe(settings.greeting) : defaultGreeting(agent.name)
      }))
      if (this.live.get(numberId) !== call) return // it stopped ringing meanwhile
      const left = settings.minutesPerDay * 60 - input.usedSeconds // open() wants a minute at least, so this is one at least
      const maxSeconds = Math.min(settings.minutesPerCall * 60, left)
      asked = true
      await this.deps.port.request(numberId, 'call_answer', { call: e.call, url, init: initData({ ...words, language, maxSeconds, ...(voiceId ? { voiceId } : {}) }), maxSeconds: maxSeconds + GOODBYE_SECONDS })
      console.log('[calls]', `answered in ${Date.now() - rang}ms (voice address ${signed - rang}ms)`)
      this.answered(call)
    } catch (err) {
      log(err)
      if (this.live.get(numberId) !== call || call.shown) return
      const code = (err as { code?: string }).code
      // `no_call`: they gave up before it was answered, which is no one's problem.
      if (code !== 'no_call') this.problems.set(numberId, code === 'voice_unavailable' ? L('core.calls.voiceUnreachable') : errorFor(err, true))
      // The program may have answered it after all (a timeout): it is hung up, and its error is no one's problem here.
      if (asked && code !== 'no_call' && code !== 'voice_unavailable') void this.deps.port.request(numberId, 'call_hangup', { call: e.call }).catch(log)
      this.end(numberId, call, 'failed', 0)
    }
  }

  // Whether this caller is looked at as a client: the ones an admin chose for that, and everyone once it is on for all.
  private asksAsClient(s: CallSettings, chat: string): boolean {
    const one = s.lookups.find((l) => l.chat === chat && this.deps.lookups.admin(l.by))
    return one ? !!one.own : s.clients.see && this.deps.lookups.admin(s.clients.by)
  }

  // What this caller may have looked up right now: all the agent reads, their own account, or nothing.
  private mayAsk(s: CallSettings, call: Live): Lookup[] {
    const chosen = s.lookups.find((l) => l.chat === call.row.chat && this.deps.lookups.admin(l.by))
    if (this.asksAsClient(s, call.row.chat)) {
      const c = call.client
      // A link nobody of the team confirmed only counts for a caller an admin chose by hand.
      if (!c || (c.by !== 'time' && !chosen?.own)) return []
      return clientLookups(this.deps.lookups, call.row.agentId, c, inLang(this.deps.language() === 'pt' ? 'pt' : 'en', () => L('core.calls.prompt.theirAccount')))
    }
    const by = chosen?.by
    return by ? lookupsFor(this.deps.lookups, call.row.agentId, by) : []
  }

  // The latest messages with this person, only while the agent may read that conversation.
  private recent(numberId: string, agentId: string, chat: string, limit: number): WhatsAppMessage[] {
    if (!this.deps.port.access(numberId).some((a) => a.agentId === agentId && (a.chat === chat || a.chat === ALL_CHATS))) return []
    return this.deps.port.messages(numberId, chat, limit)
  }

  // What the voice can do during a call: look up and write down. It always gets an answer it can speak.
  private async tool(numberId: string, call: Live, e: Extract<CallEvent, { event: 'call_tool' }>): Promise<void> {
    let result: string
    let isError = false
    try {
      const arg = (k: string): string => {
        const v = e.args?.[k]
        return typeof v === 'string' ? v.trim() : ''
      }
      if (e.name === 'consultar_wiki') {
        const q = arg('pergunta').slice(0, 300)
        const n = this.deps.port.number(numberId)
        const team = !!n && this.settingsOf(n).lookups.some((l) => l.chat === call.row.chat && !l.own && this.deps.lookups.admin(l.by))
        // The wiki is the team's own (people, pay, clients): only for whoever is allowed all the agent reads.
        if (!team) result = L('core.calls.tool.noWiki')
        else result = q ? this.deps.wiki(call.row.agentId, q).trim().slice(0, ANSWER_MAX) || L('core.calls.tool.nothingFound') : L('core.calls.tool.sayWhat')
      } else if (e.name === 'ver_conversa') {
        const lines = this.recent(numberId, call.row.agentId, call.row.chat, CHAT_MESSAGES)
          .filter((m) => m.text.trim())
          .map((m) => `${m.fromMe ? L('core.calls.prompt.us') : L('core.calls.person')}: ${m.text.trim().replace(/\s+/g, ' ').slice(0, 400)}`)
        result = lines.join('\n').slice(-ANSWER_MAX) || L('core.calls.tool.noMessages')
      } else if (e.name === 'consultar_dados') {
        const n = this.deps.port.number(numberId)
        const now = n ? this.mayAsk(this.settingsOf(n), call) : []
        const found = await runLookup(this.deps.lookups, stillAllowed(call.lookups ?? [], now), arg('consulta'), typeof e.args?.['dados'] === 'object' ? JSON.stringify(e.args['dados']) : arg('dados'))
        result = found.text
        isError = !!found.isError
      } else if (e.name === 'anotar_recado') {
        const note = arg('texto').slice(0, AGREED_TEXT_MAX)
        if (!note) result = L('core.calls.tool.sayWhat')
        else if (call.row.agreed.length >= AGREED_MAX) result = L('core.calls.tool.tooMany')
        else {
          call.row.agreed.push(note)
          this.records.update(call)
          result = L('core.calls.tool.noted')
        }
      } else {
        result = L('core.calls.tool.cant')
        isError = true
      }
    } catch (err) {
      log(err)
      result = L('core.calls.tool.cant')
      isError = true
    }
    void this.deps.port.request(numberId, 'call_tool_result', { call: e.call, tool: e.tool, result, ...(isError ? { isError: true } : {}) }).catch(log)
  }

  // The program died on its own. Calls go off for that number when it died during a call, or just after one rang or
  // ended (a fault in them), or the second time within ten minutes while calls are on: a fault in them must not keep
  // taking messages down. Nothing is counted while the number is being turned on (turnOn rolls itself back).
  exit(numberId: string): void {
    this.capable.delete(numberId)
    this.sent.delete(numberId)
    if (this.turning.has(numberId)) return
    const n = this.deps.port.number(numberId)
    const call = this.live.get(numberId)
    if (!call && !(n && this.settingsOf(n).enabled)) return
    const now = Date.now()
    const stamp = this.stamps.get(numberId)
    const around = stamp !== undefined && now - stamp <= CRASH_AROUND_CALL_MS // read before `end` stamps the call's own end
    if (call) {
      const agentId = call.row.agentId
      this.end(numberId, call, 'failed', this.elapsed(call), L('core.calls.note.programStopped'))
      this.switchOff(numberId, L('core.calls.switchedOff'), agentId)
      return
    }
    if (around) return this.switchOff(numberId, L('core.calls.switchedOff'))
    const deaths = [...(this.deaths.get(numberId) ?? []).filter((t) => now - t <= CRASH_WINDOW_MS), now]
    this.deaths.set(numberId, deaths)
    if (deaths.length >= 2) this.switchOff(numberId, L('core.calls.switchedOffCrashes'))
  }

  // A program started with calls never got going: messages must not stay down for it.
  failedToStart(numberId: string): void {
    const n = this.deps.port.number(numberId)
    if (this.closed || this.turning.has(numberId) || !n || !this.settingsOf(n).enabled) return // switching on rolls itself back
    this.capable.delete(numberId)
    this.switchOff(numberId, L('core.calls.startFailed'))
  }

  // Calls off for this number, its link made again without them, and the owner told.
  private switchOff(numberId: string, problem: string, agentId?: string): void {
    const n = this.deps.port.number(numberId)
    if (!n) return
    this.problems.set(numberId, problem)
    this.deaths.delete(numberId)
    this.stamps.delete(numberId)
    this.deps.port.saveCalls(numberId, { ...this.settingsOf(n), enabled: false })
    void this.deps.port.restartLink(numberId, true).catch(log) // replaces the program that would come back with calls on
    this.deps.notice(agentId, L('core.calls.switchedOffTitle', { number: n.name }), problem)
    this.deps.port.changed()
  }

  // The link is about to be stopped on purpose (off, disconnected, removed): the call on it is ended first.
  async dropped(numberId: string): Promise<void> {
    const call = this.live.get(numberId)
    const hung = call ? this.deps.port.request(numberId, 'call_hangup', { call: call.id }).catch(log) : undefined
    this.capable.delete(numberId)
    this.sent.delete(numberId)
    if (call) this.end(numberId, call, 'requested', this.elapsed(call))
    await hung
  }

  // Called while the number is still there.
  removed(numberId: string): void {
    this.problems.delete(numberId)
    this.refused.delete(numberId)
    this.deaths.delete(numberId)
    this.stamps.delete(numberId)
    try {
      this.records.forget(numberId)
    } catch (e) {
      log(e)
    }
  }
}
