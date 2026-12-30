// One meeting: the token Attendee comes in with, its socket, and at most one voice at a time.

import { createHash } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import { MEET_AUDIO_RATE, type MeetEvent } from '../shared/meet-bridge'
import { guard, log } from './log'
import { Voice, type VoiceOptions } from './voice'

const ATTENDEE_BACKLOG = 256 << 10 // a few seconds of sound not yet taken: drop rather than pile up

export const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

export class Room {
  voice?: Voice
  dropTimer?: NodeJS.Timeout // running while no core holds the room
  tokenHash: Buffer
  private socket?: WebSocket
  private muted = false

  constructor(
    readonly id: string,
    token: string,
    private readonly emit: (event: MeetEvent) => void
  ) {
    this.tokenHash = digest(token)
  }

  // Again from the core: the same token changes nothing, but a new core needs to know the sound is up.
  reopen(token: string): void {
    clearTimeout(this.dropTimer)
    this.dropTimer = undefined
    const hash = digest(token)
    if (!hash.equals(this.tokenHash)) {
      this.tokenHash = hash
      this.detach()
    } else if (this.socket) {
      this.emit({ type: 'room_sound', room: this.id, on: true })
    }
  }

  // Attendee reconnects by itself: the newest socket is the room's.
  attach(socket: WebSocket): void {
    const old = this.socket
    this.socket = socket
    old?.close(1000)
    socket.on('message', (data) => guard('reading the room', () => this.socket === socket && this.hear(data)))
    socket.on('close', () =>
      guard('losing the room', () => {
        if (this.socket !== socket) return
        this.socket = undefined
        this.emit({ type: 'room_sound', room: this.id, on: false })
        log('room sound down')
      })
    )
    if (!old) this.emit({ type: 'room_sound', room: this.id, on: true })
    log('room sound up')
  }

  private detach(): void {
    const socket = this.socket
    if (!socket) return
    this.socket = undefined
    socket.close(1000)
    this.emit({ type: 'room_sound', room: this.id, on: false })
  }

  private hear(data: RawData): void {
    if (!this.voice) return
    let message: { trigger?: unknown; data?: { chunk?: unknown; sample_rate?: unknown } } | null
    try {
      message = JSON.parse(data.toString())
    } catch {
      return
    }
    if (message?.trigger !== 'realtime_audio.mixed') return
    const { chunk, sample_rate } = message.data ?? {}
    if (typeof chunk !== 'string' || sample_rate !== MEET_AUDIO_RATE) return
    const pcm = Buffer.from(chunk, 'base64')
    if (pcm.length >= 2) this.voice.hear(pcm.subarray(0, pcm.length & ~1))
  }

  private play(chunk: Buffer): boolean {
    const socket = this.socket
    if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > ATTENDEE_BACKLOG) return false
    socket.send(JSON.stringify({ trigger: 'realtime_audio.bot_output', data: { chunk: chunk.toString('base64'), sample_rate: MEET_AUDIO_RATE } }))
    return true
  }

  openVoice(options: VoiceOptions): void {
    const room = this.id
    if (this.voice) return this.emit({ type: 'voice_failed', room, why: 'busy' })
    const voice: Voice = new Voice(options, this.muted, {
      play: (chunk) => this.play(chunk),
      ready: (conversation) => this.emit({ type: 'voice_ready', room, conversation }),
      failed: (why) => this.emit({ type: 'voice_failed', room, why }),
      closed: (conversation, asked, stats) => this.emit({ type: 'voice_closed', room, conversation, asked, stats }),
      turn: (who, text, fix) => this.emit({ type: 'turn', room, who, text, fix }),
      speaking: (on) => this.emit({ type: 'speaking', room, on }),
      tool: (id, name, args) => this.emit({ type: 'tool', room, id, name, args }),
      gone: () => {
        if (this.voice === voice) this.voice = undefined
      }
    })
    this.voice = voice
    voice.dial()
  }

  mute(on: boolean): void {
    this.muted = on
    this.voice?.mute(on)
  }

  close(): void {
    clearTimeout(this.dropTimer)
    this.voice?.close(true, 'no_room')
    const socket = this.socket
    this.socket = undefined
    socket?.close(1000)
  }
}
