// Agents in Google Meet. A robot (Attendee) sits in the meeting, a process of its own carries its sound
// (src/meet-bridge) and this service decides everything: when the voice opens (floor.ts), what it is told and may do
// (prompt.ts, tools.ts, room.ts) and what stays afterwards. One meeting at a time. Off until an admin turns it on:
// then, and only then, anything is opened or connected. Nothing here may take messages or calls down, and no word
// of what is said is ever written to a log.
import { randomBytes, randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import { errorFor } from '../../shared/errors'
import type { AttendeeHook, MeetEvent } from '../../shared/meet-bridge'
import { clampMeetingSettings, MEET_NAMES_MAX, type MeetName, type MeetingSettings, type MeetingsState } from '../../shared/meetings'
import { voiceKey } from '../calls/elevenlabs'
import { Attendee, AttendeeError } from './attendee'
import type { MeetingsDeps } from './deps'
import { attendeeConfig, bridgeSecret } from './env'
import { Leaver } from './leaving'
import { BridgeLink } from './link'
import { sameName } from './room'
import { botName, failed, log, Session, type SessionIO } from './session'
import { MeetingStore, type Line, type MeetingRow } from './store'
import { endLine, summaryTask } from './text'
import { meetLink, SAIR_DA_REUNIAO } from './tool-defs'
import { MeetVoice } from './voice'

export type { MeetingsDeps } from './deps'

const TICK_MS = 1_000
const SLOW_MS = 60_000
const POLL_MS = 30_000
const LEAVE_MS = 45_000 // the robot said it would leave and never said it left
const JOIN_MS = 3 * 60_000 // still joining, and not in the waiting room: it won't get there

export interface ToolContext {
  agentId: string
  conversationId: string
  threadId?: string
  askedBy?: string // the person who wrote what this reply answers; none in work nobody asked for
  written: string // what people wrote in this conversation or thread, lately
}

export class Meetings {
  private store: MeetingStore
  private voice: MeetVoice
  private attendee = new Attendee()
  private link: BridgeLink
  private leaver: Leaver
  private settings: MeetingSettings
  private live?: Session
  private entering = false
  private attendeeDown = false
  private summarizing = new Set<string>()
  private chain: Promise<unknown> = Promise.resolve()
  private tickTimer?: NodeJS.Timeout
  private slowTimer?: NodeJS.Timeout

  constructor(private deps: MeetingsDeps) {
    this.store = new MeetingStore(deps.dir)
    this.voice = new MeetVoice(deps.dir)
    this.settings = this.store.settings()
    this.leaver = new Leaver(this.store, this.attendee, () => this.emit())
    this.link = new BridgeLink(
      (e) => this.event(e),
      () => this.bridgeDown()
    )
  }

  start(): void {
    try {
      void this.leaver.sweep() // a robot left behind is taken out, meetings on or off
      if (!this.on()) return
      this.run()
      this.recover()
    } catch {
      failed('picking up the meetings')()
    }
  }

  // The app is closing: what is on stays on, to be picked up at the next start.
  stop(): void {
    clearInterval(this.tickTimer)
    clearInterval(this.slowTimer)
    this.tickTimer = this.slowTimer = undefined
    if (this.live) this.live.over = true
    this.live = undefined
    this.leaver.stop()
    this.link.stop()
    this.store.close()
  }

  // The workspace is being deleted: the robot leaves first.
  async wipe(): Promise<void> {
    const ids = new Set([this.live?.row.botId, ...(this.store.exists ? this.store.leaving().map((g) => g.botId) : [])])
    this.stop()
    for (const id of ids) if (id) await this.attendee.leave(id).catch(() => undefined)
  }

  private run(): void {
    this.link.start()
    this.slowTimer ??= setInterval(() => this.retrySummaries(), SLOW_MS)
    this.slowTimer.unref()
  }

  private why(): string | undefined {
    if (!this.deps.serverMode) return L('core.meetings.why.server')
    if (!this.deps.publicUrl?.startsWith('https://')) return L('core.meetings.why.https')
    if (!attendeeConfig()) return L('core.meetings.why.robot')
    if (!bridgeSecret()) return L('core.meetings.why.sound')
    if (!voiceKey()) return L('core.meetings.why.voiceKey')
    return undefined
  }

  private on(): boolean {
    return this.settings.enabled && !this.why()
  }

  offered(): boolean {
    return this.on()
  }

  private emit(): void {
    this.deps.changed()
  }

  // ---------- the settings screen ----------

  state(): MeetingsState {
    const why = this.why()
    const problem = this.leaver.pending ? L('core.meetings.problem.leaving') : this.on() ? (!this.link.ready ? L('core.meetings.problem.sound') : this.attendeeDown ? L('core.meetings.problem.robot') : undefined) : undefined
    const month = new Date()
    month.setDate(1)
    month.setHours(0, 0, 0, 0)
    const used = this.store.exists ? this.store.since(month.getTime()) : { meetings: 0, voiceSeconds: 0 }
    const row = this.live?.row
    return {
      available: !why,
      ...(why ? { why } : {}),
      settings: this.settings,
      ...(problem ? { problem } : {}),
      ...(row ? { now: { id: row.id, agentId: row.agentId, since: row.joinedAt ?? row.startedAt } } : {}),
      month: { meetings: used.meetings, voiceMinutes: Math.ceil(used.voiceSeconds / 60) }
    }
  }

  // Turning on answers once the sound's process and the robot's service have both answered, or says why not.
  update(patch: Partial<MeetingSettings>): Promise<MeetingsState> {
    const run = this.chain.then(() => this.apply(patch))
    this.chain = run.catch(() => undefined)
    return run
  }

  private async apply(patch: Partial<MeetingSettings>): Promise<MeetingsState> {
    const was = this.settings
    const next = clampMeetingSettings({ ...was, ...patch })
    let problem: string | undefined
    if (next.enabled && !was.enabled) {
      problem = this.why()
      if (!problem) {
        this.link.start()
        const [sound, robot] = await Promise.all([this.link.whenReady(8_000), this.attendee.ping()])
        problem = !sound ? L('core.meetings.problem.sound') : !robot ? L('core.meetings.problem.robot') : undefined
      }
      if (problem) {
        next.enabled = false
        this.link.stop()
      }
    }
    // Names seen while this waited are not lost.
    if (!('names' in patch)) next.names = this.settings.names
    this.settings = next
    this.store.saveSettings(next)
    this.live?.refresh()
    if (next.enabled && !was.enabled) {
      this.attendeeDown = false
      this.run()
      this.recover()
      if (next.speak === 'called') void this.voice.ensure().catch(failed('preparing the voice'))
    } else if (!next.enabled && was.enabled) {
      this.finish(['user_requested'])
      await this.leaver.sweep()
      clearInterval(this.slowTimer)
      this.slowTimer = undefined
      this.link.stop()
    } else if (this.live && next.speak === 'never') this.live.closeVoice()
    this.emit()
    return { ...this.state(), ...(problem ? { problem } : {}) }
  }

  // A name of the Meet that is nobody here: first in the list, for an admin to say whose it is. Those not yet said
  // make room, never what an admin linked.
  private unknownName(name: string): void {
    if (this.settings.names.some((n) => sameName(n.name, name))) return
    const names: MeetName[] = [{ name }, ...this.settings.names]
    if (names.length > MEET_NAMES_MAX) {
      const spare = names.map((n) => n.personId === undefined).lastIndexOf(true)
      if (spare <= 0) return
      names.splice(spare, 1)
    }
    this.settings = clampMeetingSettings({ ...this.settings, names })
    this.store.saveSettings(this.settings)
    this.emit()
  }

  // ---------- the agent's tools ----------

  async tool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<{ reply: string; error?: boolean }> {
    const no = (reply: string): { reply: string; error: boolean } => ({ reply, error: true })
    if (!this.on()) return no(L('core.meetings.tool.off'))
    if (!ctx.askedBy) return no(L('core.meetings.tool.needsPerson'))
    try {
      if (name === SAIR_DA_REUNIAO.name) {
        const live = this.live
        if (!live || live.row.agentId !== ctx.agentId) return no(L('core.meetings.tool.notInOne'))
        return { reply: await this.leave(live) }
      }
      return await this.enter(args, { ...ctx, askedBy: ctx.askedBy })
    } catch (e) {
      failed('a tool')()
      return no(errorFor(e, false))
    }
  }

  private async enter(args: Record<string, unknown>, ctx: ToolContext & { askedBy: string }): Promise<{ reply: string; error?: boolean }> {
    const no = (reply: string): { reply: string; error: boolean } => ({ reply, error: true })
    const link = meetLink(args['link'])
    if (!link) return no(L('core.meetings.tool.badLink'))
    // A link read in a file or a page sends nobody: a person has to have written it here.
    if (!ctx.written.toLowerCase().includes(link.slice(link.lastIndexOf('/') + 1))) return no(L('core.meetings.tool.pasteLink'))
    if (this.deps.paused()) return no(L('core.meetings.tool.paused'))
    if (this.live || this.entering) return no(L(this.live?.row.link === link && this.live.row.agentId === ctx.agentId ? 'core.meetings.tool.already' : 'core.meetings.tool.busy'))
    const agent = this.deps.agent(ctx.agentId)
    if (!agent || agent.archived) return no(L('core.meetings.tool.off'))
    // One robot at a time: not while an earlier one may still be in its room.
    if (this.leaver.pending) await this.leaver.sweep()
    if (this.leaver.pending) return no(L('core.meetings.tool.stillLeaving'))
    if (this.live || this.entering) return no(L('core.meetings.tool.busy'))
    this.entering = true
    try {
      if (!(await this.link.whenReady(5_000))) return no(L('core.meetings.problem.sound'))
      // A voice that can't be prepared now is tried again when it is called: the robot still listens.
      if (this.settings.speak === 'called') await this.voice.ensure().catch(failed('preparing the voice'))
      if (!this.on()) return no(L('core.meetings.tool.off'))
      // The kind of room the objective was written for. `so_equipe` is no longer offered: it only restricts it.
      const team = args['so_equipe'] === true && this.deps.admin(ctx.askedBy)
      const objective = typeof args['objetivo'] === 'string' ? args['objetivo'].trim().slice(0, 2_000) : ''
      const now = Date.now()
      const row: MeetingRow = { id: randomUUID(), room: randomUUID(), token: randomBytes(24).toString('base64url'), agentId: agent.id, conversationId: ctx.conversationId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}), askedBy: ctx.askedBy, link, access: team ? 'team' : 'guests', guests: false, asked: [], contextSince: 0, ...(objective ? { objective } : {}), state: 'joining', startedAt: now, voiceSeconds: 0, introduced: false, summaryPending: false, notes: [], written: 0 }
      this.store.put(row)
      const live = this.begin(this.session(row))
      this.link.send({ type: 'room_open', room: row.room, token: row.token })
      let botId: string
      try {
        botId = await this.attendee.create({
          link,
          name: botName(this.deps.language(), agent.name),
          language: this.deps.language() === 'pt' ? 'pt-BR' : 'en-US',
          audioUrl: `wss://${new URL(this.deps.publicUrl!).host}/meet/ws/${row.token}`,
          maxSeconds: this.settings.hoursPerMeeting * 3600,
          room: row.room
        })
      } catch (e) {
        // Whatever failed, no meeting is left half open. An answer that never came may still be a robot.
        const refused = e instanceof AttendeeError && e.status >= 400 && e.status < 500
        if (this.live === live) this.finish([], { quiet: true, gone: refused })
        if (e instanceof AttendeeError && !refused) this.attendeeDown = true
        return no(L('core.meetings.tool.couldNot'))
      }
      this.attendeeDown = false
      // Ended or turned off while the robot was being made: it doesn't stay.
      if (!this.isLive(live)) {
        this.leaver.add(row.id, row.room, botId)
        return no(L(this.on() ? 'core.meetings.tool.couldNot' : 'core.meetings.tool.off'))
      }
      live.row.botId = botId
      this.store.put(live.row)
      this.emit()
      return { reply: [L('core.meetings.tool.asked'), L(this.deps.admin(ctx.askedBy) ? 'core.meetings.tool.accessTeam' : 'core.meetings.tool.accessGuests')].join('\n') }
    } finally {
      this.entering = false
    }
  }

  private session(row: MeetingRow): Session {
    const io: SessionIO = { deps: this.deps, store: this.store, link: this.link, attendee: this.attendee, speaker: this.voice, settings: () => this.settings, changed: () => this.emit(), unknown: (name) => this.unknownName(name) }
    return new Session(io, row)
  }

  // Asked after a wait, when it may no longer be.
  private isLive(session: Session): boolean {
    return this.live === session
  }

  private begin(live: Session): Session {
    this.live = live
    clearInterval(this.tickTimer)
    this.tickTimer = setInterval(() => {
      try {
        this.tick()
      } catch {
        failed('the clock')()
      }
    }, TICK_MS)
    this.tickTimer.unref()
    this.emit()
    return live
  }

  private async leave(live: Session): Promise<string> {
    if (live.row.botId) {
      try {
        await this.attendee.leave(live.row.botId)
        live.leavingAt = Date.now()
        live.why.push('user_requested')
        live.closeVoice()
        return L('core.meetings.tool.leaving')
      } catch (e) {
        // It no longer knows the robot, or the robot is already out: there is nothing to wait for.
        if (e instanceof AttendeeError && (e.status === 400 || e.status === 404)) {
          if (this.live === live) this.finish(['user_requested'], { gone: true })
          return L('core.meetings.tool.leaving')
        }
      }
    }
    if (this.live === live) this.finish(['user_requested'])
    return L(this.leaver.pending ? 'core.meetings.tool.leaveRetry' : 'core.meetings.tool.leaving')
  }

  // After a restart: the robot may still be there. Who is in the room isn't known any more: guests.
  private recover(): void {
    if (this.live || !this.store.exists) return
    for (const row of this.store.unfinished()) {
      if (this.live || !row.botId) {
        this.store.put({ ...row, state: 'ended', endedAt: Date.now() })
        this.leaver.add(row.id, row.room, row.botId)
        continue
      }
      if (!row.guests) this.deps.say(row.conversationId, row.threadId, L('core.meetings.guestsAfterRestart'))
      const live = this.begin(this.session({ ...row, guests: true, contextSince: Date.now() }))
      live.roomUnknown = true
      this.store.put(live.row)
      this.link.send({ type: 'room_open', room: row.room, token: row.token })
      void this.poll(live)
      // Without the history nobody is told apart until the meeting ends.
      void this.attendee
        .passages(row.botId)
        .then((passages) => {
          if (this.isLive(live)) live.restore(passages)
        })
        .catch(failed('reading who is in the room'))
    }
    this.retrySummaries()
  }

  // ---------- the bridge ----------

  private event(e: MeetEvent): void {
    if (e.type === 'ready') {
      const live = this.live
      if (live) this.link.send({ type: 'room_open', room: live.row.room, token: live.row.token })
      this.emit()
      return
    }
    if (e.type === 'hook') return this.hook(e.body)
    if (this.live && e.room === this.live.row.room) this.live.heard(e)
  }

  private bridgeDown(): void {
    const live = this.live
    if (live) {
      live.sound = false
      live.countVoice()
      live.voiceOff()
    }
    this.emit()
  }

  private hook(body: AttendeeHook): void {
    const live = this.live
    if (!live || !body || typeof body !== 'object') return
    const ours = live.row.botId ? body.bot_id === live.row.botId : body.bot_metadata?.['room'] === live.row.room
    if (!ours || live.hooks.has(body.idempotency_key)) return
    live.hooks.add(body.idempotency_key)
    const data = body.data ?? {}
    const str = (k: string): string => (typeof data[k] === 'string' ? (data[k] as string) : '')
    switch (body.trigger) {
      case 'bot.state_change':
        live.why.push(...[str('event_type'), str('event_sub_type')].filter(Boolean))
        return this.botState(live, str('new_state'))
      case 'participant_events.join_leave': {
        const uuid = str('participant_uuid')
        if (!uuid) return
        if (str('event_type') === 'leave') live.leaves(uuid)
        else live.joins(uuid, str('participant_name'))
        return
      }
      case 'transcript.update': {
        const said = (data['transcription'] as { transcript?: unknown } | null | undefined)?.transcript
        if (typeof said === 'string') live.caption(str('speaker_uuid'), str('speaker_name'), said.trim(), Number(data['timestamp_ms']) || 0, Number(data['duration_ms']) || 0)
        return
      }
    }
  }

  private botState(live: Session, state: string): void {
    if (state === 'waiting_room') live.inLobby = true
    else if (live.inLobby && state === 'joining') {
      live.inLobby = false
      live.outsideSince = Date.now()
    }
    if (state === 'waiting_room' && !live.waitingSaid && live.row.state === 'joining') {
      live.waitingSaid = true
      this.deps.say(live.row.conversationId, live.row.threadId, L('core.meetings.waiting', { name: live.name() }))
    } else if (state === 'joined_recording' || state === 'joined_not_recording') this.joined(live)
    else if (['post_processing', 'ended', 'fatal_error', 'data_deleted'].includes(state)) this.finish(state === 'fatal_error' ? [...live.why, 'fatal_error'] : live.why, { gone: true })
  }

  private async poll(live: Session): Promise<void> {
    live.polledAt = Date.now()
    if (!live.row.botId) return
    try {
      const bot = await this.attendee.get(live.row.botId)
      if (this.live !== live) return
      this.attendeeDown = false
      live.why.push(...bot.why)
      this.botState(live, bot.state)
    } catch (e) {
      if (this.live !== live) return
      if (e instanceof AttendeeError && e.status === 404) this.finish(live.why, { gone: true })
      else this.attendeeDown = true
    }
  }

  private joined(live: Session): void {
    if (live.row.state !== 'joining') return
    live.row.state = 'joined'
    live.row.joinedAt = Date.now()
    this.store.put(live.row)
    this.deps.say(live.row.conversationId, live.row.threadId, L('core.meetings.joined', { name: live.name() }))
    this.emit()
    live.introduce()
  }

  // ---------- time and the end ----------

  private tick(): void {
    const live = this.live
    if (!live) return
    const now = Date.now()
    live.tick(now)
    if (live.row.state === 'joining' && !live.inLobby && now - live.outsideSince > JOIN_MS) return this.finish(live.why)
    if (live.leavingAt && now - live.leavingAt > LEAVE_MS) return this.finish(live.why)
    // The robot has the same limit; this is for when it doesn't keep it.
    if (!live.leavingAt && now - live.row.startedAt > this.settings.hoursPerMeeting * 3_600_000 + 60_000) {
      live.why.push('auto_leave_max_uptime_exceeded')
      live.leavingAt = now
      if (live.row.botId) void this.attendee.leave(live.row.botId).catch(failed('leaving'))
    }
    if (now - live.polledAt > POLL_MS) void this.poll(live)
  }

  // Once for a meeting. `quiet`: it never got to be asked in, and the agent already says so. `gone`: Attendee itself
  // says the robot is out; otherwise it is asked to leave until it does.
  private finish(why: string[], o: { quiet?: boolean; gone?: boolean } = {}): void {
    const live = this.live
    if (!live) return
    this.live = undefined
    clearInterval(this.tickTimer)
    this.tickTimer = undefined
    const row = live.row
    if (live.voice.sent) this.link.send({ type: 'voice_close', room: row.room })
    live.countVoice()
    live.end()
    this.link.send({ type: 'room_close', room: row.room })
    row.state = 'ended'
    row.endedAt = Date.now()
    row.endReason = why[why.length - 1]
    row.summaryPending = this.store.lines(row.id).some((l: Line) => !l.agent)
    this.store.put(row)
    if (!o.gone) this.leaver.add(row.id, row.room, row.botId)
    log(`ended after ${Math.round((row.endedAt - row.startedAt) / 1000)}s, ${Math.round(row.voiceSeconds)}s of voice`)
    if (!o.quiet) this.deps.say(row.conversationId, row.threadId, endLine(this.deps.agent(row.agentId)?.name ?? '', why, !!row.joinedAt))
    this.emit()
    if (row.summaryPending) void this.summarize(row).catch(failed('the summary'))
  }

  private retrySummaries(): void {
    if (!this.store.exists) return
    try {
      for (const row of this.store.unsummarized()) void this.summarize(row).catch(failed('the summary'))
    } catch {
      failed('the summaries')()
    }
  }

  // The agent writes it where it was asked in. Paused agents: it stays pending.
  private async summarize(row: MeetingRow): Promise<void> {
    if (this.summarizing.has(row.id) || this.deps.paused()) return
    this.summarizing.add(row.id)
    try {
      const agent = this.deps.agent(row.agentId)
      // Marked before the run: one that a restart cuts short is taken up again by the reply itself, never made twice.
      row.summaryPending = false
      this.store.put(row)
      if (!agent || agent.archived) return
      // With guests the transcript carries strangers' words: every write waits for a yes, and a card is only proposed.
      const guests = row.guests
      const reply = await this.deps.run({ ...(guests ? { readOnly: true, suggest: true } : {}), agentId: row.agentId, personId: row.askedBy, conversationId: row.conversationId, ...(row.threadId ? { threadId: row.threadId } : {}), note: L('core.meetings.summaryNote'), task: summaryTask(row, this.store.lines(row.id)) }).catch(() => undefined)
      if (reply) row.summary = reply.text
      // Only a pause is worth another try: anything else would post the note every minute, forever.
      else row.summaryPending = this.deps.paused()
      this.store.put(row)
    } finally {
      this.summarizing.delete(row.id)
    }
  }
}
