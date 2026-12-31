// One meeting while it is on: who is there, what is said, the voice (when it opens, what it is told and may do) and
// what answers in writing when it can't. The service (index.ts) brings the robot in and out.
import { L } from '../../shared/lang'
import type { MeetEvent } from '../../shared/meet-bridge'
import { braceSafe } from '../calls/prompt'
import { withoutVoiceTags } from '../calls/text'
import { WrittenAnswers } from './answer'
import { Heard } from './asked'
import type { Passage } from './attendee'
import { addressed, asksSomething, firstName, saysSomething, step, type Step } from './floor'
import { peopleLine } from './prompt'
import { personOf, Presence, sameName } from './room'
import type { MeetingRow } from './store'
import { spoken } from './text'
import { botName, failed, MeetingVoice, type SessionIO } from './voice-line'
import { Work } from './work'

export { botName, failed, log, type SessionIO } from './voice-line'

const CONTEXT_MS = 3 * 60_000
const CONTEXT_MAX = 6_000
const OPENING_MS = 12_000
const CLOSING_MS = 10_000
const INTRO_MAX_MS = 30_000
const INTRO_QUIET_MS = 1_500
const NO_SOUND_MS = 15_000 // joined and no sound: it introduces itself in the chat alone
const STALE_MS = 90_000 // a caption that came this late calls nobody
const SETTLE_MS = 3_000 // a safety net: Attendee repeats a caption when the person pauses
const ENDS = /[.?!…]\s*$/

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

export class Session extends MeetingVoice {
  presence: Presence
  private heardSaid = new Heard()
  protected work: Work
  private writer: WrittenAnswers
  private kind: 'team' | 'guests' = 'guests' // as last seen
  private restarted = false
  private strangers = new Set<string>() // names already spoken of
  private asked?: { ask: Ask; answered: boolean } // the last question put to the voice
  private interlocutor?: string // uuid of whoever last spoke with it
  private captions = new Map<string, { text: string; ms: number; at: number }>()
  hooks = new Set<string>()
  why: string[] = []
  waitingSaid = false
  inLobby = false // waiting to be accepted
  outsideSince = Date.now() // joining, and not in the waiting room
  private ask?: Ask
  private speakers = new Map<string, string>() // uuid -> the name its captions carry
  private turns = 0
  private lastTurn?: string
  private lastText = ''
  polledAt = Date.now()
  leavingAt = 0

  constructor(io: SessionIO, row: MeetingRow) {
    super(io, row)
    const { deps, store } = io
    this.presence = new Presence({ people: () => deps.people(), links: () => io.settings().names, robot: (name) => this.isRobot(name) })
    const save = (): void => store.put(this.row)
    this.work = new Work({
      deps,
      row,
      heard: this.heardSaid,
      member: (uuid) => this.presence.member(uuid),
      access: () => this.access(),
      unsure: () => this.roomUnknown,
      searched: () => this.use.searches > 0,
      speaking: () => this.voice.speaking,
      accepted: () => (this.asked = undefined),
      teamLines: (since) => this.teamLines(since),
      name: () => this.name(),
      line: () => this.line(),
      quiet: (ms) => Date.now() - this.captionAt >= ms,
      open: () => void this.openVoice('talk').catch(failed('the voice')),
      tell: (text) => this.tell(text),
      chat: (text) => this.chat(text),
      words: (fn) => this.inWords(fn),
      save,
      over: () => this.over
    })
    this.writer = new WrittenAnswers({
      deps,
      row,
      access: () => this.access(),
      objective: (access) => this.objective(access),
      people: () => this.presence.size,
      lines: (since) => this.teamLines(since),
      recent: () => this.recent(),
      words: (fn) => this.inWords(fn),
      chat: (text) => this.chat(text),
      answered: (text) => void this.agentLine(text),
      save,
      over: () => this.over
    })
  }

  protected get pending(): boolean {
    return !!this.ask
  }

  protected drop(): void {
    this.ask = undefined
  }

  protected people(): number {
    return this.presence.size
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
        return this.voiceFailed(e.why)
      case 'voice_closed':
        return this.voiceClosed(e.stats)
      case 'turn': {
        // People's words come from the captions, with their names: here only that it was given something to answer.
        if (e.who !== 'agent') return this.heardSaid.spoken()
        const text = withoutVoiceTags(e.text).trim()
        // Cut short, it keeps the moment it was said.
        if (e.fix && this.lastTurn) {
          this.heardSaid.cut(text)
          this.io.store.dropLine(this.row.id, this.lastTurn)
          this.work.cut(this.lastText, text)
        }
        if (!/[\p{L}\p{N}]/u.test(text)) return
        this.activeAt = Date.now()
        this.lastText = text
        if (!e.fix) {
          this.heardSaid.turned(text)
          if (this.asked) this.asked.answered = true
          if (!v.greeting) this.work.turned(text)
        }
        v.spoke = true
        // The introduction answers nobody.
        if (v.greeting) v.greeting = false
        else v.spokeAt = Date.now()
        this.lastTurn = this.agentLine(text)
        this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
        return
      }
      case 'speaking':
        this.activeAt = Date.now()
        v.speaking = e.on
        v.quietAt = e.on ? 0 : Date.now()
        if (!e.on) {
          this.heardSaid.quiet()
          this.work.heardOut()
        }
        this.apply(step(this.floor, { type: 'exchange', now: Date.now() }))
        return
      case 'tool':
        this.activeAt = Date.now()
        if (this.asked) this.asked.answered = false
        void this.voiceTool(e.id, e.name, e.args).catch(failed('a tool of the voice'))
        return
    }
  }

  tick(now: number): void {
    const v = this.voice
    this.introduce()
    this.refresh()
    if (this.canSpeak()) this.io.speaker.prefetch()
    if (v.state !== 'off' && this.io.deps.paused()) this.closeVoice()
    if (v.state === 'opening' && now - v.since > OPENING_MS) this.voiceFailed('timeout')
    else if (v.state === 'closing' && now - v.since > CLOSING_MS) this.voiceOff()
    else if (v.state === 'on' && v.purpose === 'intro' && ((v.spoke && !v.speaking && v.quietAt && now - v.quietAt > INTRO_QUIET_MS) || now - v.since > INTRO_MAX_MS)) this.closeVoice()
    if (this.io.deps.paused()) this.ask = undefined
    this.flush()
    this.work.tick(now)
    this.answerUnheard(now)
    this.apply(step(this.floor, { type: 'tick', now, busy: this.voice.speaking || this.voice.tools > 0 || this.voice.state === 'opening' || !!this.ask || this.work.awaiting() }))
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
  joins(uuid: string, name: string): void {
    this.presence.join(uuid, name)
    this.noticed(name)
    this.refresh()
  }

  leaves(uuid: string): void {
    this.presence.leave(uuid)
    this.refresh()
  }

  // Picked up after a restart and told who came and went: who is in the room is known again.
  restore(passages: Passage[]): void {
    if (!passages.some((p) => p.joined)) return
    this.presence.restore(passages)
    this.roomUnknown = false
    this.restarted = true
    this.refresh()
  }

  // Somebody not known by that name: said once, and kept for an admin to say whose it is.
  private noticed(name: string): void {
    const who = name.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!who || this.strangers.has(who) || personOf(name, this.io.settings().names, this.io.deps.people()) !== undefined) return
    this.strangers.add(who)
    if (!this.isRobot(name)) this.io.unknown(name)
    this.io.deps.say(this.row.conversationId, this.row.threadId, this.inWords(() => L('core.meetings.stranger', { who })))
  }

  // What may be shared now: the team's only while everyone is of it and whoever sent the agent is still an admin.
  access(): 'team' | 'guests' {
    return !this.roomUnknown && this.presence.team() && this.io.deps.admin(this.row.askedBy) ? 'team' : 'guests'
  }

  // Who is in the room changed, or what is known of them.
  refresh(): void {
    if (this.over) return
    const guests = this.roomUnknown || this.presence.strangers()
    // After a restart it stays as stored: what was there before is only partly known.
    if (!this.roomUnknown && !this.restarted && guests !== this.row.guests) {
      this.row.guests = guests
      this.io.store.put(this.row)
    }
    const kind = this.access()
    if (kind !== this.kind) {
      this.kind = kind
      if (kind === 'guests') {
        this.row.contextSince = Date.now() // what was said by the team alone isn't told to a voice for guests
        this.io.store.put(this.row)
      }
      this.work.lost()
    }
    const v = this.voice
    if ((v.state !== 'on' && !(v.state === 'opening' && v.sent)) || v.access === kind) {
      if (v.state === 'on' && v.people !== this.presence.size) {
        v.people = this.presence.size
        const text = this.inWords(() => peopleLine(v.people))
        if (text) this.io.link.send({ type: 'voice_context', room: this.row.room, text: braceSafe(text) })
      }
      return
    }
    // With guests, at once. For the team alone, when it is doing nothing: the introduction is never cut.
    if (kind === 'team' && (v.purpose === 'intro' || v.speaking || v.tools > 0)) return
    this.restart()
  }

  protected restart(): void {
    this.requeue()
    this.closeVoice()
  }

  // A question it had not answered goes to the voice that comes next.
  private requeue(): void {
    const last = this.asked
    if (!last || last.answered || this.ask) return
    this.asked = undefined
    this.ask = { ...last.ask, growing: new Set(), until: 0, busy: false }
    this.floor = { ...this.floor, mode: 'called', since: Date.now() }
  }

  // The objective: written for the team it goes to the team alone; for guests, the team reads it as context.
  protected objective(access: 'team' | 'guests'): { objective?: string; aside?: boolean } {
    if (!this.row.objective || (this.row.access === 'team' && access !== 'team')) return {}
    return { objective: this.row.objective, aside: this.row.access === 'guests' && access === 'team' }
  }

  // What an order is read with: the words of the team's people and the agent's own.
  private teamLines(since: number) {
    return this.io.store.lines(this.row.id, since).filter((l) => l.agent || !!this.presence.speaker(l.key.slice(0, l.key.lastIndexOf(':'))))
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
    if (had && text === had.text) {
      this.heardSaid.settled(key)
      return this.settled(key)
    }
    if (had && ms < had.ms) return
    const now = Date.now()
    const said = stamp > now - 6 * 3_600_000 && stamp < now + 60_000
    const at = had?.at ?? (said ? stamp : now - ms - 1_500)
    this.captions.set(key, { text, ms, at })
    this.captionAt = now
    this.heardSaid.caption(key, uuid, text, at, ms)
    this.presence.speaks(uuid, speaker)
    this.noticed(speaker)
    this.refresh()
    const who = speaker.replace(/\s+/g, ' ').slice(0, 80) || L('core.meetings.someone')
    this.speakers.set(uuid, who)
    this.io.store.line(this.row.id, { key, who, agent: false, text, at })
    const delta = had && text.startsWith(had.text) ? text.slice(had.text.length).trim() : text
    if (said && now - (stamp + ms) > STALE_MS) return
    // Whoever calls it is who it is talking with.
    if (addressed(text, this.name()).how !== 'none') this.interlocutor = uuid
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
    // Said straight to the voice that is open: kept until it answers, in case that voice has to go.
    if (v.state === 'on' && !v.tools && !this.ask) {
      const alone = this.presence.size === 1
      if (alone ? saysSomething(text, this.name()) : uuid === this.interlocutor && (asksSomething(text) || addressed(text, this.name()).how !== 'none')) this.remember(uuid, key, who, text)
    }
    // Without the voice only its name calls it, or a room of one would get an answer to every sentence.
    const alone = !this.roomUnknown && this.presence.size === 1 && this.canSpeak() && this.sound
    this.apply(step(this.floor, { type: 'line', key, by: uuid, text, agentName: this.name(), alone, at, now }))
  }

  private remember(uuid: string, key: string, who: string, text: string): void {
    const parts = new Map([[key, { by: uuid, who, text: this.heardSaid.latest(uuid) || text }]])
    this.asked = { ask: { by: uuid, key, parts, growing: new Set(), since: Date.now(), until: 0, busy: false, named: false }, answered: false }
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
  protected flush(): void {
    const ask = this.ask
    if (!ask || (ask.growing.size > 0 && Date.now() < ask.until)) return
    // With two callers, each sentence says whose it is.
    const several = [...ask.parts.values()].some((p) => p.by !== ask.by)
    const question = [...ask.parts.values()].map((p) => (several ? `${p.who}: ${p.text}` : p.text)).join(' ')
    const v = this.voice
    if (!this.canSpeak() || !this.sound) {
      this.ask = undefined
      this.floor = step(this.floor, { type: 'gone', now: Date.now() }).floor
      void this.writer.answer(question).catch(failed('a written answer'))
    } else if (v.state === 'off') void this.openVoice('talk').catch(failed('the voice'))
    else if (v.state === 'on') {
      // Told for another kind of room: it goes, and the question waits for the next one.
      if (v.access !== this.access()) return this.closeVoice()
      this.ask = undefined
      v.purpose = 'talk'
      // It answered from what it heard meanwhile: told, not asked again.
      const answered = !ask.busy && v.readyAt <= ask.since && v.spokeAt > ask.since
      this.heardSaid.take(ask.parts.keys())
      this.interlocutor = ask.by
      if (answered) this.io.link.send({ type: 'voice_context', room: this.row.room, text: braceSafe(question) })
      else {
        this.asked = { ask, answered: false }
        this.heardSaid.spoken()
        this.io.link.send({ type: 'voice_ask', room: this.row.room, text: question })
      }
      this.floor = step(this.floor, { type: 'ready', now: Date.now() }).floor
    }
  }

  protected apply(next: Step): void {
    this.floor = next.floor
    if (next.close) {
      this.ask = undefined
      this.closeVoice()
    }
    if (next.open) this.called({ ...next.open, who: this.speakers.get(next.open.by) ?? '' })
  }

  protected recent(): string {
    return spoken(this.io.store.lines(this.row.id, Math.max(this.row.contextSince, Date.now() - CONTEXT_MS))).slice(-CONTEXT_MAX)
  }

  // Called: the voice opens at once, the question goes when its sentence is whole.
  private called(call: NonNullable<Step['open']> & { who: string }): void {
    if (this.io.deps.paused()) return
    const v = this.voice
    const now = Date.now()
    const parts = new Map([[call.key, { by: call.by, who: call.who, text: call.question }]])
    this.heardSaid.from(this.captions.get(call.key)?.at ?? now)
    this.interlocutor = call.by
    this.ask = { by: call.by, key: call.key, parts, growing: new Set(ENDS.test(call.question) ? [] : [call.key]), since: this.captions.get(call.key)?.at ?? now, until: now + SETTLE_MS, busy: v.speaking, named: call.named }
    if (v.state === 'opening' || v.state === 'on') v.purpose = 'talk'
    if (v.state === 'off' && this.canSpeak() && this.sound) void this.openVoice('talk').catch(failed('the voice'))
    this.flush()
  }

  // ---------- the voice ----------

  // Spoken to and silent: the voice service takes a sentence for people talking among themselves. Put to it as a
  // question, once. Alone with one person everything is for it; in a room, a question of whoever was talking with it.
  private answerUnheard(now: number): void {
    const v = this.voice
    if (v.state !== 'on' || v.purpose !== 'talk' || v.speaking || v.tools || this.ask || this.io.deps.paused()) return
    // Whatever it did or said after a sentence answered it.
    const said = this.heardSaid.unanswered(Math.max(v.readyAt, this.activeAt + 1_000))
    if (!said || now - said.end > STALE_MS) return
    const alone = !this.roomUnknown && this.presence.size === 1
    if (alone ? !saysSomething(said.text, this.name()) : said.uuid !== this.interlocutor || !asksSomething(said.text)) return
    this.heardSaid.take(said.keys)
    this.heardSaid.spoken()
    this.io.link.send({ type: 'voice_ask', room: this.row.room, text: said.text })
    this.remember(said.uuid, said.keys[said.keys.length - 1]!, this.speakers.get(said.uuid) ?? '', said.text)
    this.apply(step(this.floor, { type: 'exchange', now }))
  }

  // The meeting ended.
  end(): void {
    this.over = true
    this.work.stop()
  }
}
