// One meeting while it is on: who is there, what is said, the voice (when it opens, what it is told and may do) and
// what answers in writing when it can't. The service (index.ts) brings the robot in and out.
import { inLang, L } from '../../shared/lang'
import type { MeetEvent, MeetVoiceStats } from '../../shared/meet-bridge'
import type { MeetingSettings } from '../../shared/meetings'
import { initData } from '../calls/elevenlabs'
import { lookupList, lookupsFor } from '../calls/lookups'
import { braceSafe } from '../calls/prompt'
import { withoutVoiceTags } from '../calls/text'
import type { Attendee } from './attendee'
import type { MeetingsDeps } from './deps'
import { addressed, firstName, newFloor, step, type Floor, type Step } from './floor'
import type { BridgeLink } from './link'
import { meetPrompt } from './prompt'
import { knownName, sameName } from './room'
import type { MeetingRow, MeetingStore } from './store'
import { helpTask, spoken } from './text'
import { meetTool, newToolUse, type ToolUse } from './tools'
import { VOICE_SESSION_MAX_S, type MeetVoice } from './voice'

const CONTEXT_MS = 3 * 60_000
const CONTEXT_MAX = 6_000
const VOICE_MIN_S = 20 // less than this left is none
const OPENING_MS = 12_000
const CLOSING_MS = 10_000
const INTRO_MAX_MS = 30_000
const INTRO_QUIET_MS = 1_500
const NO_SOUND_MS = 15_000 // joined and no sound: it introduces itself in the chat alone
const STALE_MS = 90_000 // a caption that came this late calls nobody
const CHAT_MAX = 450
const SAY_AGAIN_MS = 2 * 60_000
const SETTLE_MS = 3_000 // a safety net: Attendee repeats a caption when the person pauses
const ENDS = /[.?!…]\s*$/
const WRITTEN_MAX = 20

// A call whose sentence is still being said: it is asked once, whole.
interface Ask {
  by: string // the caller
  key: string // of the caption that called
  parts: Map<string, { by: string; who: string; text: string }> // by caption, a second caller's included
  growing: Set<string> // captions still being said
  since: number // when the calling caption was said
  until: number // taken as whole then
  busy: boolean // the voice was answering something else
  named: boolean // called by name, so that a longer version may show it wasn't
}

export const log = (text: string): void => console.log('[meetings]', text)
// Never the error itself: it may quote what was said.
export const failed = (what: string) => (): void => console.error('[meetings]', `${what} failed`)

export const botName = (language: string, agentName: string): string => inLang(language === 'pt' ? 'pt' : 'en', () => L('core.meetings.botName', { name: agentName }))

export interface SessionIO {
  deps: MeetingsDeps
  store: MeetingStore
  link: BridgeLink
  attendee: Attendee
  speaker: MeetVoice
  settings(): MeetingSettings
  changed(): void
}

interface Voice {
  state: 'off' | 'opening' | 'on' | 'closing'
  seq: number
  sent: boolean // the bridge was told to open it
  purpose: 'intro' | 'talk'
  since: number // of the state
  readyAt: number
  access: 'team' | 'guests' // what it was told
  speaking: boolean
  spoke: boolean
  quietAt: number
  spokeAt: number
  greeting: boolean // the introduction's turn is still to come
  tools: number
  held: string[] // said while it was opening
}

const noVoice = (seq = 0): Voice => ({ state: 'off', seq, sent: false, purpose: 'talk', since: 0, readyAt: 0, access: 'guests', speaking: false, spoke: false, quietAt: 0, spokeAt: 0, greeting: false, tools: 0, held: [] })

export class Session {
  over = false
  floor: Floor = newFloor()
  voice: Voice = noVoice()
  present = new Map<string, string>() // uuid -> name, without the robot
  private captions = new Map<string, { text: string; ms: number; at: number }>()
  hooks = new Set<string>()
  why: string[] = []
  private use: ToolUse = newToolUse()
  sound = false
  waitingSaid = false
  inLobby = false // waiting to be accepted
  outsideSince = Date.now() // joining, and not in the waiting room
  private outOfVoiceSaid = false
  private voiceFailedAt = 0
  private answering = false
  private ask?: Ask
  private speakers = new Map<string, string>() // uuid -> the name its captions carry
  private writtenOverSaid = false
  roomUnknown = false // picked up after a restart: joins aren't sent again
  private turns = 0
  private lastTurn?: string
  polledAt = Date.now()
  leavingAt = 0

  constructor(
    private io: SessionIO,
    public row: MeetingRow
  ) {}

  private inWords<T>(fn: () => T): T {
    return inLang(this.io.deps.language() === 'pt' ? 'pt' : 'en', fn)
  }

  // What the bridge says of this room.
  heard(e: Exclude<MeetEvent, { type: 'ready' | 'hook' }>): void {
    const v = this.voice
    switch (e.type) {
      case 'room_sound':
        this.sound = e.on
        this.introduce()
        return
      case 'voice_ready':
        if (v.state === 'opening') this.ready()
        return
      case 'voice_failed':
        if (v.state === 'off') return
        if (v.state === 'closing') return this.voiceOff()
        return this.voiceFailed()
      case 'voice_closed':
        return this.voiceClosed(e.stats)
      case 'turn': {
        if (e.who !== 'agent') return // people's words come from the captions, with their names
        const text = withoutVoiceTags(e.text).trim()
        if (e.fix && this.lastTurn) this.io.store.dropLine(this.row.id, this.lastTurn)
        if (!/[\p{L}\p{N}]/u.test(text)) return
        v.spoke = true
        // The introduction answers nobody.
        if (v.greeting) v.greeting = false
        else v.spokeAt = Date.now()
        this.lastTurn = this.agentLine(text)
        this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
        return
      }
      case 'speaking':
        v.speaking = e.on
        v.quietAt = e.on ? 0 : Date.now()
        this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
        return
      case 'tool':
        void this.voiceTool(e.id, e.name, e.args).catch(failed('a tool of the voice'))
        return
    }
  }

  tick(now: number): void {
    const v = this.voice
    this.introduce()
    if (v.state !== 'off' && (this.io.deps.paused() || (v.access === 'team' && this.access() !== 'team'))) this.closeVoice()
    if (v.state === 'opening' && now - v.since > OPENING_MS) {
      if (v.sent) this.io.link.send({ type: 'voice_close', room: this.row.room })
      this.voiceFailed()
    } else if (v.state === 'closing' && now - v.since > CLOSING_MS) this.voiceOff()
    else if (v.state === 'on' && v.purpose === 'intro' && ((v.spoke && !v.speaking && v.quietAt && now - v.quietAt > INTRO_QUIET_MS) || now - v.since > INTRO_MAX_MS)) this.closeVoice()
    if (this.io.deps.paused()) this.ask = undefined
    this.flush()
    this.apply(step(this.floor, { type: 'tick', now, busy: this.voice.speaking || this.voice.tools > 0 || this.voice.state === 'opening' || !!this.ask }))
  }

  // Once: by voice and in the chat, then the voice closes and it only listens.
  introduce(): void {
    const row = this.row
    if (row.state !== 'joined' || row.introduced || (!this.sound && Date.now() - (row.joinedAt ?? 0) < NO_SOUND_MS)) return
    row.introduced = true
    this.io.store.put(row)
    const text = this.inWords(() => L('core.meetings.intro', { name: firstName(this.name()) }))
    this.chat(text).catch(failed('the introduction'))
    if (this.sound && this.canSpeak()) void this.openVoice('intro', text).catch(failed('the voice'))
  }

  // ---------- who is there, and what is said ----------

  private isRobot(name: string): boolean {
    return sameName(name, this.botName(this.name()))
  }

  // Our own robot sends no join: one with its name is somebody else.
  sees(uuid: string, name: string): void {
    this.present.set(uuid, name)
    if (this.row.access !== 'team' || knownName(name, this.io.deps.people())) return
    this.row.access = 'guests'
    this.row.objective = undefined // written for the team
    this.row.contextSince = Date.now()
    this.io.store.put(this.row)
    this.io.deps.say(this.row.conversationId, this.row.threadId, L('core.meetings.stranger', { who: name.replace(/\s+/g, ' ').slice(0, 60) }))
    this.closeVoice() // what it was told is the team's
  }

  // What may be shared now: the team's only while everyone is of it and whoever sent the agent is still an admin.
  access(): 'team' | 'guests' {
    return this.row.access === 'team' && this.present.size > 0 && this.io.deps.admin(this.row.askedBy) ? 'team' : 'guests'
  }

  // The objective goes only into the kind of room it was written for.
  private objective(access: 'team' | 'guests'): { objective?: string } {
    return this.row.objective && this.row.access === access ? { objective: this.row.objective } : {}
  }

  private agentLine(text: string): string {
    const key = `v:${Date.now()}:${++this.turns}`
    this.io.store.line(this.row.id, { key, who: this.name(), agent: true, text, at: Date.now() })
    return key
  }

  // A caption comes again, longer, under the same speaker and start.
  caption(uuid: string, speaker: string, text: string, stamp: number, ms: number): void {
    if (!uuid || !text || this.isRobot(speaker)) return
    const key = `${uuid}:${stamp}`
    const had = this.captions.get(key)
    if (had && text === had.text) return this.settled(key)
    if (had && ms < had.ms) return
    const now = Date.now()
    const said = stamp > now - 6 * 3_600_000 && stamp < now + 60_000
    const at = had?.at ?? (said ? stamp : now - ms - 1_500)
    this.captions.set(key, { text, ms, at })
    this.sees(uuid, speaker)
    const who = speaker.replace(/\s+/g, ' ').slice(0, 80) || L('core.meetings.someone')
    this.speakers.set(uuid, who)
    this.io.store.line(this.row.id, { key, who, agent: false, text, at })
    const delta = had && text.startsWith(had.text) ? text.slice(had.text.length).trim() : text
    if (said && now - (stamp + ms) > STALE_MS) return
    // More of the question being waited for.
    const ask = this.ask
    // An earlier sentence of theirs may still be coming, late: it is no part of it.
    if (ask && (ask.parts.has(key) || (ask.by === uuid && at >= ask.since))) return this.more(key, uuid, who, text)
    // Somebody else calls while that question is still being said: it goes with it.
    if (ask && !this.floor.used.includes(key) && at >= ask.since - 5_000 && addressed(text, this.name()).how === 'called') {
      this.floor = { ...this.floor, used: [...this.floor.used, key] }
      return this.more(key, uuid, who, text)
    }
    const v = this.voice
    if (delta && v.state === 'opening') v.held.push(`${who}: ${delta}`)
    else if (delta && v.state === 'on') this.io.link.send({ type: 'voice_context', room: this.row.room, text: braceSafe(`${who}: ${delta}`) })
    // Without the voice only its name calls it, or a room of one would get an answer to every sentence.
    const alone = !this.roomUnknown && this.present.size === 1 && this.canSpeak() && this.sound
    this.apply(step(this.floor, { type: 'line', key, by: uuid, text, agentName: this.name(), alone, at, now }))
  }

  private more(key: string, by: string, who: string, text: string): void {
    const ask = this.ask!
    const calling = key === ask.key ? addressed(text, this.name()) : undefined
    // Longer, it turns out to be a mention ("Clara como eu disse, ela...").
    if (calling?.how === 'none' && ask.named && ask.parts.size === 1) {
      this.ask = undefined
      this.closeVoice()
      this.floor = step(this.floor, { type: 'gone', now: Date.now() }).floor
      return
    }
    const grown = ask.parts.has(key)
    // A new caption of theirs: the ones before it are over.
    if (!grown) for (const [k, part] of ask.parts) if (part.by === by) ask.growing.delete(k)
    ask.parts.set(key, { by, who, text: calling?.question || text })
    // The calling caption again, longer, comes when the person paused.
    if (ENDS.test(text) || (grown && calling)) ask.growing.delete(key)
    else ask.growing.add(key)
    ask.until = Date.now() + SETTLE_MS
    this.flush()
  }

  // The same caption again, unchanged: the person paused.
  private settled(key: string): void {
    this.ask?.growing.delete(key)
    this.apply(step(this.floor, { type: 'settled', key, now: Date.now() }))
    this.flush()
  }

  // A call whose sentence is whole goes on: to the voice, or to the chat when it can't speak.
  private flush(): void {
    const ask = this.ask
    if (!ask || (ask.growing.size > 0 && Date.now() < ask.until)) return
    // With two callers, each sentence says whose it is.
    const several = [...ask.parts.values()].some((p) => p.by !== ask.by)
    const question = [...ask.parts.values()].map((p) => (several ? `${p.who}: ${p.text}` : p.text)).join(' ')
    const v = this.voice
    if (!this.canSpeak() || !this.sound) {
      this.ask = undefined
      this.floor = step(this.floor, { type: 'gone', now: Date.now() }).floor
      void this.answerWritten(question).catch(failed('a written answer'))
    } else if (v.state === 'off') void this.openVoice('talk').catch(failed('the voice'))
    else if (v.state === 'on') {
      this.ask = undefined
      v.purpose = 'talk'
      // It answered from what it heard meanwhile: told, not asked again.
      const answered = !ask.busy && v.readyAt <= ask.since && v.spokeAt > ask.since
      this.io.link.send({ type: answered ? 'voice_context' : 'voice_ask', room: this.row.room, text: answered ? braceSafe(question) : question })
      this.floor = step(this.floor, { type: 'ready', now: Date.now() }).floor
    }
  }

  private apply(next: Step): void {
    this.floor = next.floor
    if (next.close) {
      this.ask = undefined
      this.closeVoice()
    }
    if (next.open) this.called({ ...next.open, who: this.speakers.get(next.open.by) ?? '' })
  }

  private recent(): string {
    return spoken(this.io.store.lines(this.row.id, Math.max(this.row.contextSince, Date.now() - CONTEXT_MS))).slice(-CONTEXT_MAX)
  }

  // Called: the voice opens at once, the question goes when its sentence is whole.
  private called(call: NonNullable<Step['open']> & { who: string }): void {
    if (this.io.deps.paused()) return
    const v = this.voice
    const now = Date.now()
    const parts = new Map([[call.key, { by: call.by, who: call.who, text: call.question }]])
    this.ask = { by: call.by, key: call.key, parts, growing: new Set(ENDS.test(call.question) ? [] : [call.key]), since: this.captions.get(call.key)?.at ?? now, until: now + SETTLE_MS, busy: v.speaking, named: call.named }
    if (v.state === 'opening' || v.state === 'on') v.purpose = 'talk'
    if (v.state === 'off' && this.canSpeak() && this.sound) void this.openVoice('talk').catch(failed('the voice'))
    this.flush()
  }

  // ---------- the voice ----------

  private voiceLeft(): number {
    return this.io.settings().voiceMinutes * 60 - this.row.voiceSeconds
  }

  private canSpeak(): boolean {
    return this.io.settings().speak === 'called' && this.voiceLeft() >= VOICE_MIN_S
  }

  private async openVoice(purpose: Voice['purpose'], first = ''): Promise<void> {
    if (this.voice.state !== 'off' || this.io.deps.paused()) return
    const agent = this.io.deps.agent(this.row.agentId)
    if (!agent) return
    const seq = this.voice.seq + 1
    const access = this.access()
    this.voice = { ...noVoice(seq), state: 'opening', purpose, since: Date.now(), access, greeting: purpose === 'intro' }
    const current = (): boolean => !this.over && this.voice.seq === seq && this.voice.state === 'opening'
    try {
      const url = await this.io.speaker.signedUrl()
      if (!current()) return
      // The room may have changed while the address was asked for.
      const now = this.access()
      this.voice.access = now
      const language = this.io.deps.language() === 'pt' ? ('pt' as const) : ('en' as const)
      const lookups = now === 'team' ? lookupList(lookupsFor(this.io.deps.lookups, agent.id, this.row.askedBy)) : ''
      const prompt = this.inWords(() => meetPrompt({ agent, team: this.io.deps.workspace(), access: now, ...this.objective(now), ...(lookups ? { lookups } : {}), web: agent.web !== false }))
      const voiceId = this.io.deps.voiceId(agent.id)
      const recent = this.recent()
      const context = recent ? braceSafe(this.inWords(() => L('core.meetings.prompt.soFar', { recent }))) : ''
      this.voice.sent = this.io.link.send({
        type: 'voice_open',
        room: this.row.room,
        url,
        init: initData({ prompt, firstMessage: braceSafe(first), language, maxSeconds: Math.floor(Math.min(VOICE_SESSION_MAX_S, this.voiceLeft())), ...(voiceId ? { voiceId } : {}) }),
        ...(context ? { context } : {})
      })
      if (!this.voice.sent) this.voiceFailed()
    } catch {
      if (current()) this.voiceFailed()
    }
  }

  private ready(): void {
    const v = this.voice
    v.state = 'on'
    v.since = v.readyAt = Date.now()
    if (v.purpose === 'talk') this.floor = step(this.floor, { type: 'ready', now: v.readyAt }).floor
    for (const line of v.held) this.io.link.send({ type: 'voice_context', room: this.row.room, text: braceSafe(line) })
    v.held = []
    this.flush()
  }

  private voiceFailed(): void {
    this.ask = undefined
    this.voiceOff()
    const now = Date.now()
    if (now - this.voiceFailedAt < SAY_AGAIN_MS) return
    this.voiceFailedAt = now
    this.chat(this.inWords(() => L('core.meetings.chat.noVoice'))).catch(failed('the chat'))
    this.io.deps.say(this.row.conversationId, this.row.threadId, L('core.meetings.noVoice', { name: this.name() }))
  }

  voiceOff(): void {
    this.voice = noVoice(this.voice.seq)
    this.floor = step(this.floor, { type: 'gone', now: Date.now() }).floor
  }

  closeVoice(): void {
    const v = this.voice
    if (v.state === 'off' || v.state === 'closing') return
    if (!v.sent) return this.voiceOff()
    v.state = 'closing'
    v.since = Date.now()
    this.io.link.send({ type: 'voice_close', room: this.row.room })
  }

  // The time of a voice whose end won't be heard.
  countVoice(): void {
    const v = this.voice
    if (v.readyAt) this.row.voiceSeconds += (Date.now() - v.readyAt) / 1000
    v.readyAt = 0
    this.io.store.put(this.row)
  }

  private voiceClosed(stats: MeetVoiceStats): void {
    this.row.voiceSeconds += Math.max(0, stats.seconds)
    this.io.store.put(this.row)
    // Numbers only.
    log(`voice closed after ${Math.round(stats.seconds)}s ${JSON.stringify({ firstSoundMs: stats.firstSoundMs, replies: stats.replies, interruptions: stats.interruptions, gaps: stats.gaps, lateMaxMs: stats.lateMaxMs })}`)
    this.voiceOff()
    if (this.io.settings().speak === 'called' && !this.canSpeak() && !this.outOfVoiceSaid) {
      this.outOfVoiceSaid = true
      this.chat(this.inWords(() => L('core.meetings.chat.voiceOver'))).catch(failed('the chat'))
    }
    this.flush() // called while it was closing
    this.io.changed()
  }

  private async voiceTool(id: string, name: string, args: Record<string, unknown>): Promise<void> {
    const v = this.voice
    if (v.state !== 'on') return
    v.tools++
    let r: { text: string; isError?: boolean }
    try {
      r = await meetTool(
        {
          agentId: this.row.agentId,
          askedBy: this.row.askedBy,
          access: () => this.access(),
          use: this.use,
          notes: this.row.notes,
          noted: () => this.io.store.put(this.row),
          chat: (text) => this.chat(text),
          help: (request) => this.help(request),
          web: () => this.io.deps.agent(this.row.agentId)?.web !== false,
          wiki: (q) => this.io.deps.wiki(this.row.agentId, q),
          lookups: this.io.deps.lookups
        },
        name,
        args
      )
    } catch {
      failed('a tool of the voice')()
      r = { text: L('core.calls.tool.cant'), isError: true }
    } finally {
      v.tools--
    }
    // Another voice, or none: its answer is for nobody.
    if (this.over || this.voice !== v || v.state !== 'on') return
    this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
    this.io.link.send({ type: 'tool_result', room: this.row.room, id, result: r.text, ...(r.isError ? { isError: true } : {}) })
  }

  async chat(text: string): Promise<void> {
    if (!this.row.botId) return
    await this.io.attendee.chat(this.row.botId, text)
  }

  // The agent itself, for whoever sent it, in their own conversation with it. It changes nothing.
  private async help(request: string): Promise<string | undefined> {
    const { row } = this
    const conversationId = this.io.deps.dm(row.agentId, row.askedBy)
    const title = L('core.meetings.helpTitle')
    const reply = await this.io.deps.run({ agentId: row.agentId, personId: row.askedBy, conversationId, threadId: this.io.deps.thread(conversationId, `meet ${row.id}`, title), note: title, task: helpTask(request, this.io.store.lines(row.id, Date.now() - CONTEXT_MS)), readOnly: true })
    return reply?.run?.status === 'done' ? reply.text : undefined
  }

  // Called and not able to speak: the answer goes to the meeting's chat.
  private async answerWritten(question: string): Promise<void> {
    if (this.answering) return
    const agent = this.io.deps.agent(this.row.agentId)
    if (!agent) return
    if (this.row.written >= WRITTEN_MAX) {
      if (this.writtenOverSaid) return
      this.writtenOverSaid = true
      return this.chat(this.inWords(() => L('core.meetings.chat.writtenOver')))
    }
    this.row.written++
    this.io.store.put(this.row)
    this.answering = true
    try {
      const access = this.access()
      let answer: string | undefined
      if (access === 'team') answer = await this.help(this.inWords(() => L('core.meetings.task.written', { question })))
      else {
        const [system, prompt] = this.inWords(() => [
          meetPrompt({ agent, team: this.io.deps.workspace(), access, written: true, ...this.objective(access) }),
          L('core.meetings.prompt.question', { recent: this.recent(), question })
        ])
        answer = await this.io.deps.written(agent.id, system!, prompt!)
      }
      // A stranger came in while it was being written: not sent.
      if (this.over || (access === 'team' && this.access() !== 'team')) return
      const text = (answer?.trim() || this.inWords(() => L('core.meetings.chat.noAnswer'))).slice(0, CHAT_MAX)
      await this.chat(text)
      this.agentLine(text)
    } finally {
      this.answering = false
    }
  }

  name(): string {
    return this.io.deps.agent(this.row.agentId)?.name ?? ''
  }

  botName(agentName: string): string {
    return botName(this.io.deps.language(), agentName)
  }
}
