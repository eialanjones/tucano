// The two queues between the room and the voice service, paced on the wall clock. No socket here.
// The mic side follows native/whatsapp/call_audio.go. The room side differs because Attendee plays all it
// is given from a queue nobody can empty: whatever is sent is heard, so only a little is sent ahead.

import { MEET_AUDIO_RATE } from '../shared/meet-bridge'

const BYTES_PER_MS = (MEET_AUDIO_RATE * 2) / 1000

export const MIC_STEP_MS = 60
const MIC_FRAME = MIC_STEP_MS * BYTES_PER_MS
const MIC_CUSHION = 2 * MIC_FRAME
const MIC_MAX = 1000 * BYTES_PER_MS // about 1 s behind, and the oldest goes
const MIC_STALE_MS = 200

export class MicQueue {
  private buf: Buffer = Buffer.alloc(0)
  private primed = false
  private lastPush = 0

  push(pcm: Buffer, now: number): void {
    this.buf = Buffer.concat([this.buf, pcm])
    if (this.buf.length > MIC_MAX) this.buf = this.buf.subarray(this.buf.length - MIC_MAX)
    this.lastPush = now
  }

  // The next 60 ms to send: the room's sound, or silence where there is none. After running dry it waits
  // for a small cushion, so uneven arrival doesn't cut silence into the middle of words.
  chunk(now: number): Buffer {
    const out = Buffer.alloc(MIC_FRAME)
    const stale = now - this.lastPush > MIC_STALE_MS
    if (!this.primed && this.buf.length < MIC_CUSHION && !stale) return out
    if (this.buf.length < MIC_FRAME && !stale) {
      this.primed = false
      return out
    }
    const n = this.buf.copy(out)
    this.buf = this.buf.subarray(n)
    this.primed = this.buf.length > 0
    return out
  }
}

const OUT_MS = 100 // Attendee only plays whole chunks of this
const OUT_BYTES = OUT_MS * BYTES_PER_MS
const AHEAD_MS = 400 // cut off, up to this much is still heard
const SPEECH_MAX = 180_000 * BYTES_PER_MS // the service talks faster than real time
const TAIL_WAIT_MS = 150 // a tail shorter than a chunk waits for the rest of its sentence
const QUIET_AFTER_MS = 150 // so `speaking` doesn't flicker between chunks
const GAP_WINDOW_MS = 1000

interface Piece {
  pcm: Buffer
  at: number // when the voice service sent it
}

export class Playout {
  gaps = 0
  private pieces: Piece[] = []
  private bytes = 0
  private dropThrough = -1 // audio of an interrupted turn (event_id up to this) is thrown away
  private lastPush = 0
  private playEnd = 0 // when what was taken from the queue finishes playing
  private heardEnd = 0 // when what really reached the room finishes playing
  private midTurn = false // more audio right after running dry would be a gap
  private padded = false
  private expected = false // the next silence is someone else's turn, or a tool
  private speaking = false
  muted = false

  // `send` answers false when the room has no socket: that sound is lost, as time passes.
  constructor(
    private readonly send: (chunk: Buffer, saidAt: number) => boolean,
    private readonly onSpeaking: (on: boolean) => void
  ) {}

  push(eventId: number, pcm: Buffer, now: number): void {
    if (this.muted || eventId <= this.dropThrough || !pcm.length || this.bytes + pcm.length > SPEECH_MAX) return
    const dry = this.bytes < OUT_BYTES && (this.padded || now > this.playEnd) && now - this.playEnd < GAP_WINDOW_MS
    if (dry && this.midTurn && !this.expected) this.gaps++
    this.midTurn = this.expected = false
    this.pieces.push({ pcm, at: now })
    this.bytes += pcm.length
    this.lastPush = now
  }

  // Someone else's turn, or a tool: silence from here on is expected.
  boundary(): void {
    this.expected = true
  }

  interrupt(eventId: number): void {
    this.drop()
    this.dropThrough = Math.max(this.dropThrough, eventId)
  }

  mute(on: boolean): void {
    this.muted = on
    if (on) this.drop()
  }

  private drop(): void {
    this.pieces = []
    this.bytes = 0
    this.midTurn = false
  }

  // `flush`: nothing more is coming, so a short tail doesn't wait.
  tick(now: number, flush = false): void {
    while (this.bytes && this.playEnd - now <= AHEAD_MS - OUT_MS) {
      // A tail waits for the rest of its sentence, and longer while there is still sound ahead to play.
      if (this.bytes < OUT_BYTES && !flush && (now - this.lastPush < TAIL_WAIT_MS || this.playEnd - now > OUT_MS / 2)) break
      this.padded = this.bytes < OUT_BYTES
      const { chunk, at } = this.take()
      this.playEnd = Math.max(this.playEnd, now) + OUT_MS
      this.midTurn = true
      if (!this.send(chunk, at)) continue
      this.heardEnd = this.playEnd
      this.say(true)
    }
    if (this.speaking && now >= this.heardEnd + QUIET_AFTER_MS) this.say(false)
  }

  // One chunk, padded with silence when the queue has less.
  private take(): { chunk: Buffer; at: number } {
    const chunk = Buffer.alloc(OUT_BYTES)
    const at = this.pieces[0]?.at ?? 0
    let filled = 0
    for (let piece = this.pieces[0]; piece && filled < OUT_BYTES; piece = this.pieces[0]) {
      const n = piece.pcm.copy(chunk, filled)
      filled += n
      this.bytes -= n
      if (n === piece.pcm.length) this.pieces.shift()
      else piece.pcm = piece.pcm.subarray(n)
    }
    return { chunk, at }
  }

  drained(now: number): boolean {
    return !this.bytes && now >= this.heardEnd
  }

  stop(): void {
    this.drop()
    this.say(false)
  }

  private say(on: boolean): void {
    if (this.speaking === on) return
    this.speaking = on
    this.onSpeaking(on)
  }
}
