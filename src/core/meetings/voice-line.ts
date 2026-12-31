// The voice of a meeting that is on: opening it (once more if it fails), what it is told, its tools and its end. The
// meeting itself (who is there, what is said, when it is called) is session.ts.
import { inLang, L } from '../../shared/lang'
import type { MeetVoiceStats } from '../../shared/meet-bridge'
import type { MeetingSettings } from '../../shared/meetings'
import { initData } from '../calls/elevenlabs'
import { lookupList, lookupsFor } from '../calls/lookups'
import { braceSafe } from '../calls/prompt'
import type { Attendee } from './attendee'
import type { MeetingsDeps } from './deps'
import { newFloor, step, type Floor } from './floor'
import type { BridgeLink } from './link'
import { meetPrompt } from './prompt'
import type { MeetingRow, MeetingStore } from './store'
import { meetTool, newToolUse, type ToolUse } from './tools'
import { VOICE_SESSION_MAX_S, type MeetVoice } from './voice'
import type { ToolAnswer, Work } from './work'

const VOICE_MIN_S = 20 // less than this left is none
const SAY_AGAIN_MS = 2 * 60_000
const IDLE_MS = 1_500
const ANSWER_MS = 4_000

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
  unknown(name: string): void // a name nobody said whose it is
  changed(): void
}

export interface Voice {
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
  first: string // what it opens saying
  retried: boolean // this is the second try
  again: boolean // open once more when this one is closed
  people: number // that it was told are in the room
}

export const noVoice = (seq = 0): Voice => ({ state: 'off', seq, sent: false, purpose: 'talk', since: 0, readyAt: 0, access: 'guests', speaking: false, spoke: false, quietAt: 0, spokeAt: 0, greeting: false, tools: 0, held: [], first: '', retried: false, again: false, people: 0 })

export abstract class MeetingVoice {
  over = false
  floor: Floor = newFloor()
  voice: Voice = noVoice()
  sound = false
  roomUnknown = false // picked up after a restart: joins aren't sent again
  protected captionAt = 0
  protected activeAt = 0 // the agent last did or said something
  protected use: ToolUse = newToolUse()
  private outOfVoiceSaid = false
  private voiceFailedAt = 0

  constructor(
    protected io: SessionIO,
    public row: MeetingRow
  ) {}

  abstract access(): 'team' | 'guests'
  abstract refresh(): void
  protected abstract restart(): void // closes a voice told for another kind of room, keeping its question
  protected abstract work: Work
  protected abstract get pending(): boolean // a question waits to be put to the voice
  protected abstract drop(): void // and is given up
  protected abstract flush(): void
  protected abstract people(): number
  protected abstract objective(access: 'team' | 'guests'): { objective?: string; aside?: boolean }
  protected abstract recent(): string
  protected abstract apply(next: ReturnType<typeof step>): void

  protected inWords<T>(fn: () => T): T {
    return inLang(this.io.deps.language() === 'pt' ? 'pt' : 'en', fn)
  }

  private voiceLeft(): number {
    return this.io.settings().voiceMinutes * 60 - this.row.voiceSeconds
  }

  protected canSpeak(): boolean {
    return this.io.settings().speak === 'called' && this.voiceLeft() >= VOICE_MIN_S
  }

  // Whether the voice can be told something of our own now.
  protected line(): 'ready' | 'busy' | 'off' | 'none' {
    const v = this.voice
    if (!this.canSpeak() || !this.sound || Date.now() - this.voiceFailedAt < SAY_AGAIN_MS) return 'none'
    if (v.state === 'off') return this.pending ? 'busy' : 'off'
    const now = Date.now()
    // It answered what was last said, or has had time to: what it is told doesn't cut in before.
    const settled = now - this.captionAt >= IDLE_MS && now - this.activeAt >= IDLE_MS && (this.activeAt > this.captionAt || now - this.captionAt >= ANSWER_MS)
    const idle = v.state === 'on' && v.purpose !== 'intro' && v.access === this.access() && !v.speaking && !v.tools && !this.pending && settled
    return idle ? 'ready' : 'busy'
  }

  protected tell(text: string): void {
    this.io.link.send({ type: 'voice_ask', room: this.row.room, text: braceSafe(text) })
    this.apply(step(this.floor, { type: 'ready', now: Date.now() }))
  }

  protected async openVoice(purpose: Voice['purpose'], first = '', retried = false): Promise<void> {
    if (this.voice.state !== 'off' || this.io.deps.paused()) return
    const agent = this.io.deps.agent(this.row.agentId)
    if (!agent) return
    const seq = this.voice.seq + 1
    const access = this.access()
    this.voice = { ...noVoice(seq), state: 'opening', purpose, since: Date.now(), access, greeting: purpose === 'intro', first, retried }
    const current = (): boolean => !this.over && this.voice.seq === seq && this.voice.state === 'opening'
    let at = 'address'
    try {
      const url = await this.io.speaker.signedUrl()
      if (!current()) return
      // The room may have changed while the address was asked for.
      at = 'prepare'
      const now = this.access()
      this.voice.access = now
      this.voice.people = this.people()
      const language = this.io.deps.language() === 'pt' ? ('pt' as const) : ('en' as const)
      const lookups = now === 'team' ? lookupList(lookupsFor(this.io.deps.lookups, agent.id, this.row.askedBy)) : ''
      const prompt = this.inWords(() => meetPrompt({ agent, team: this.io.deps.workspace(), access: now, people: this.people(), ...this.objective(now), ...(lookups ? { lookups } : {}), web: agent.web !== false }))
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
      if (!this.voice.sent) this.voiceFailed('bridge')
    } catch (e) {
      if (current()) this.voiceFailed(`${at} ${e instanceof Error ? e.name : ''}`)
    }
  }

  protected ready(): void {
    const v = this.voice
    v.state = 'on'
    v.since = v.readyAt = Date.now()
    if (v.purpose === 'talk') this.floor = step(this.floor, { type: 'ready', now: v.readyAt }).floor
    for (const line of v.held) this.io.link.send({ type: 'voice_context', room: this.row.room, text: braceSafe(line) })
    v.held = []
    this.flush()
  }

  // Once more, at once, with what was waiting; only then is it said. `step`: which part, never what.
  protected voiceFailed(failedAt: string): void {
    const v = this.voice
    log(`voice did not open: ${failedAt}, after ${Date.now() - v.since} ms`)
    if (v.state === 'opening' && !v.retried) {
      v.again = true
      // The bridge still holds it: opened again when it says it is gone.
      if (failedAt === 'timeout' && v.sent) return this.closeVoice()
      return this.voiceOff()
    }
    this.drop()
    this.voiceOff()
    const now = Date.now()
    if (now - this.voiceFailedAt < SAY_AGAIN_MS) return
    this.voiceFailedAt = now
    this.chat(this.inWords(() => L('core.meetings.chat.noVoice'))).catch(failed('the chat'))
    this.io.deps.say(this.row.conversationId, this.row.threadId, L('core.meetings.noVoice', { name: this.name() }))
  }

  voiceOff(): void {
    const was = this.voice
    this.voice = noVoice(was.seq)
    this.work.lost()
    this.floor = step(this.floor, { type: 'gone', now: Date.now() }).floor
    if (!was.again || this.over) return
    if (this.pending) this.floor = { ...this.floor, mode: 'called', since: Date.now() }
    void this.openVoice(was.purpose, was.first, true).catch(failed('the voice'))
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

  protected voiceClosed(stats: MeetVoiceStats): void {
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

  protected async voiceTool(id: string, name: string, args: Record<string, unknown>): Promise<void> {
    const v = this.voice
    if (v.state !== 'on') return
    if (v.access !== this.access()) return this.restart()
    v.tools++
    let r: ToolAnswer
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
          help: (request, answer) => this.work.ask(request, answer),
          confirm: () => this.work.confirm(),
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
    if (this.over || this.voice !== v || v.state !== 'on') return r.dropped?.()
    if (v.access !== this.access()) {
      r.dropped?.()
      return this.restart()
    }
    this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
    this.io.link.send({ type: 'tool_result', room: this.row.room, id, result: r.text, ...(r.isError ? { isError: true } : {}) })
    r.sent?.()
  }

  async chat(text: string): Promise<void> {
    if (!this.row.botId) return
    await this.io.attendee.chat(this.row.botId, text)
  }

  name(): string {
    return this.io.deps.agent(this.row.agentId)?.name ?? ''
  }

  botName(agentName: string): string {
    return botName(this.io.deps.language(), agentName)
  }
}
