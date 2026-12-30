// The socket to the voice service (ElevenLabs Agents) for one voice of one room, as native/whatsapp/call_voice.go
// drives it for a phone call. Its address is signed and what travels on it is what people say.

import { WebSocket, type RawData } from 'ws'
import { HELP_WAIT_MS, MEET_HELP_TOOL, TOOL_WAIT_MS, type MeetVoiceStats } from '../shared/meet-bridge'
import { guard, log } from './log'
import { MIC_STEP_MS, MicQueue, Playout } from './pacing'

const FORMAT = 'pcm_16000'
const READY_WAIT_MS = 8000
const READ_MAX = 16 << 20 // one audio message can be large
const WRITE_BACKLOG = 1 << 20 // this far behind, the connection is dead
const TICK_MS = 20
const DRAIN_MAX_MS = 5000 // the service ended: what it had said still plays
const LOUD_DB = -45 // room sound above this counts as someone talking

export interface VoiceOptions {
  url: string
  init: Record<string, unknown>
  context?: string
  question?: string
}

export interface VoiceEvents {
  play(chunk: Buffer): boolean // into the room; false when its socket is down
  ready(conversation: string): void
  failed(why: 'unreachable' | 'refused' | 'no_room'): void
  closed(conversation: string, asked: boolean, stats: MeetVoiceStats): void
  turn(who: 'agent' | 'person', text: string, fix?: boolean): void
  speaking(on: boolean): void
  tool(id: string, name: string, args: Record<string, unknown>): void
  gone(): void // the room has no voice any more; after failed or closed
}

interface Message {
  type?: string
  conversation_initiation_metadata_event?: { conversation_id?: string; agent_output_audio_format?: string; user_input_audio_format?: string }
  audio_event?: { audio_base_64?: string; event_id?: number }
  interruption_event?: { event_id?: number }
  ping_event?: { event_id?: number }
  user_transcription_event?: { user_transcript?: string }
  agent_response_event?: { agent_response?: string }
  agent_response_correction_event?: { corrected_agent_response?: string }
  client_tool_call?: { tool_name?: string; tool_call_id?: string; parameters?: unknown }
}

type Command = { type: 'contextual_update' | 'user_message'; text: string }

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function levelDb(pcm: Buffer): number {
  let sum = 0
  for (let i = 0; i + 1 < pcm.length; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2
  return 10 * Math.log10(sum / Math.max(pcm.length / 2, 1) + 1e-10)
}

export class Voice {
  private ws?: WebSocket
  private state: 'dialing' | 'live' | 'draining' | 'done' = 'dialing'
  private opened = false
  private conversation = ''
  private readonly mic = new MicQueue()
  private readonly playout: Playout
  private readonly tools = new Map<string, NodeJS.Timeout>()
  private held: Command[] = [] // told while dialing: goes after the first context and question
  private readyTimer?: NodeJS.Timeout
  private ticker?: NodeJS.Timeout

  private readonly openedAt = performance.now()
  private readyAt = 0
  private micStart = 0
  private micSent = 0
  private lastTick = 0
  private drainTill = 0
  private lastLoud = 0
  private waiting?: { from: number; since: number } // an answer is due
  private firstSoundMs?: number
  private replies: number[] = []
  private interruptions = 0
  private lateMax = 0

  constructor(
    private readonly options: VoiceOptions,
    muted: boolean,
    private readonly events: VoiceEvents
  ) {
    this.playout = new Playout(
      (chunk, saidAt) => this.playChunk(chunk, saidAt),
      (on) => events.speaking(on)
    )
    this.playout.muted = muted
  }

  dial(): void {
    let ws: WebSocket
    try {
      ws = new WebSocket(this.options.url, { maxPayload: READ_MAX, perMessageDeflate: false })
    } catch {
      return this.fail('unreachable')
    }
    this.ws = ws
    this.readyTimer = setTimeout(() => this.fail('unreachable'), READY_WAIT_MS)
    ws.on('open', () =>
      guard('starting a voice', () => {
        this.opened = true
        this.write(this.options.init)
      }, () => this.fail('refused'))
    )
    ws.on('unexpected-response', () => this.fail('refused'))
    ws.on('message', (data) => guard('reading from the voice service', () => this.read(data), () => this.drop()))
    ws.on('error', () => {}) // 'close' follows
    ws.on('close', (code) => guard('closing a voice', () => this.socketClosed(code), () => this.drop()))
  }

  // ---------- from the core and the room ----------

  context(text: string): void {
    this.tell({ type: 'contextual_update', text })
  }

  ask(text: string): void {
    this.tell({ type: 'user_message', text })
  }

  mute(on: boolean): void {
    this.playout.mute(on)
  }

  hear(pcm: Buffer): void {
    if (this.state !== 'live') return
    const now = performance.now()
    if (levelDb(pcm) > LOUD_DB) this.lastLoud = now
    this.mic.push(pcm, now)
  }

  // Answers a tool once: not waiting means already answered or timed out.
  toolResult(id: string, result: string, isError = false): void {
    const timer = this.tools.get(id)
    if (!timer) return
    clearTimeout(timer)
    this.tools.delete(id)
    this.write({ type: 'client_tool_result', tool_call_id: id, result, is_error: isError })
  }

  // Ends it at once: what was left to say is not heard. `asked`: the core wanted it.
  close(asked: boolean, why: 'unreachable' | 'no_room' = 'unreachable'): void {
    if (this.state === 'done') return
    if (this.state === 'dialing') return this.fail(why)
    this.finish(asked)
  }

  // ---------- the voice service ----------

  private read(data: RawData): void {
    if (this.state === 'done') return
    let m: Message
    try {
      m = record(JSON.parse(data.toString())) as Message
    } catch {
      return
    }
    switch (m.type) {
      case 'conversation_initiation_metadata': {
        if (this.state !== 'dialing') return
        const meta = m.conversation_initiation_metadata_event
        if (meta?.user_input_audio_format !== FORMAT || meta.agent_output_audio_format !== FORMAT) return this.fail('refused')
        return this.start(String(meta.conversation_id ?? ''))
      }
      case 'audio': {
        const audio = m.audio_event
        if (typeof audio?.audio_base_64 !== 'string') return
        const pcm = Buffer.from(audio.audio_base_64, 'base64')
        return this.playout.push(Number(audio.event_id) || 0, pcm.subarray(0, pcm.length & ~1), performance.now())
      }
      case 'interruption':
        this.interruptions++
        return this.playout.interrupt(Number(m.interruption_event?.event_id) || 0)
      case 'ping':
        return this.write({ type: 'pong', event_id: m.ping_event?.event_id })
      case 'user_transcript': {
        const text = m.user_transcription_event?.user_transcript
        if (!text) return
        // The transcript comes well after they stopped: count from the last loud sound in the room.
        const now = performance.now()
        this.waiting = { from: now - this.lastLoud < 10_000 && this.lastLoud ? this.lastLoud : now, since: now }
        this.playout.boundary()
        return this.events.turn('person', String(text))
      }
      case 'agent_response': {
        const text = m.agent_response_event?.agent_response
        if (text) this.events.turn('agent', String(text))
        return
      }
      case 'agent_response_correction':
        return this.events.turn('agent', String(m.agent_response_correction_event?.corrected_agent_response ?? ''), true)
      case 'client_tool_call':
        return this.toolCall(m.client_tool_call)
    }
  }

  private toolCall(call: Message['client_tool_call']): void {
    const id = call?.tool_call_id
    if (!id || this.tools.has(id) || this.state !== 'live') return
    const name = String(call.tool_name ?? '')
    const wait = name === MEET_HELP_TOOL ? HELP_WAIT_MS : TOOL_WAIT_MS
    this.tools.set(
      id,
      setTimeout(() => guard('giving up on a tool', () => this.toolResult(id, 'No answer in time.', true)), wait)
    )
    this.playout.boundary()
    this.events.tool(id, name, record(call.parameters))
  }

  private start(conversation: string): void {
    clearTimeout(this.readyTimer)
    this.state = 'live'
    this.conversation = conversation
    this.readyAt = this.micStart = this.lastTick = performance.now()
    this.events.ready(conversation)
    if (this.options.context) this.context(this.options.context)
    if (this.options.question) this.ask(this.options.question)
    for (const message of this.held) this.tell(message)
    this.held = []
    this.ticker = setInterval(() => guard('pacing', () => this.tick(), () => this.drop()), TICK_MS)
    log(`voice ready after ${Math.round(this.readyAt - this.openedAt)} ms`)
  }

  private tell(message: Command): void {
    if (this.state === 'dialing') {
      if (this.held.length < 100) this.held.push(message)
      return
    }
    if (this.state !== 'live') return
    if (message.type === 'user_message') {
      const now = performance.now()
      this.waiting = { from: now, since: now }
      this.playout.boundary()
    }
    this.write(message)
  }

  private write(message: object): void {
    const ws = this.ws
    if (ws?.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > WRITE_BACKLOG) return ws.terminate()
    ws.send(JSON.stringify(message))
  }

  private tick(): void {
    const now = performance.now()
    this.lateMax = Math.max(this.lateMax, now - this.lastTick - TICK_MS)
    this.lastTick = now
    if (this.state === 'draining') {
      this.playout.tick(now, true)
      if (this.playout.drained(now) || now >= this.drainTill) this.finish(false)
      return
    }
    const due = Math.floor((now - this.micStart) / MIC_STEP_MS)
    if (due - this.micSent > 17) this.micSent = due - 1 // over 1 s behind: what is old no longer matters
    for (; this.micSent < due; this.micSent++) this.write({ user_audio_chunk: this.mic.chunk(now).toString('base64') })
    this.playout.tick(now)
  }

  private playChunk(chunk: Buffer, saidAt: number): boolean {
    if (!this.events.play(chunk)) return false
    const now = performance.now()
    this.firstSoundMs ??= Math.round(now - this.openedAt)
    if (this.waiting && saidAt >= this.waiting.since) {
      if (this.replies.length < 1000) this.replies.push(Math.round(now - this.waiting.from))
      this.waiting = undefined
    }
    return true
  }

  // ---------- ending ----------

  private socketClosed(code: number): void {
    if (this.state === 'dialing') return this.fail(this.opened ? 'refused' : 'unreachable')
    if (this.state !== 'live') return
    for (const timer of this.tools.values()) clearTimeout(timer)
    this.tools.clear()
    if (code !== 1000 && code !== 1001) return this.finish(false)
    this.state = 'draining'
    this.drainTill = performance.now() + DRAIN_MAX_MS
  }

  // Something broke on this side.
  private drop(): void {
    this.close(false)
  }

  private fail(why: 'unreachable' | 'refused' | 'no_room'): void {
    if (this.state !== 'dialing') return
    this.release()
    log(`voice failed after ${Math.round(performance.now() - this.openedAt)} ms`)
    this.events.failed(why)
    this.events.gone()
  }

  private finish(asked: boolean): void {
    this.release()
    this.playout.stop()
    const stats: MeetVoiceStats = {
      seconds: Math.round((performance.now() - this.readyAt) / 1000),
      firstSoundMs: this.firstSoundMs,
      replies: this.replies,
      interruptions: this.interruptions,
      gaps: this.playout.gaps,
      lateMaxMs: Math.round(Math.max(0, this.lateMax))
    }
    log(`voice closed: ${stats.seconds} s, ${stats.replies.length} replies, ${stats.gaps} gaps, late ${stats.lateMaxMs} ms`)
    this.events.closed(this.conversation, asked, stats)
    this.events.gone()
  }

  private release(): void {
    this.state = 'done'
    clearTimeout(this.readyTimer)
    clearInterval(this.ticker)
    for (const timer of this.tools.values()) clearTimeout(timer)
    this.tools.clear()
    this.held = []
    const ws = this.ws
    if (!ws) return
    if (ws.readyState === WebSocket.OPEN) ws.close(1000)
    else if (ws.readyState === WebSocket.CONNECTING) ws.terminate()
  }
}
