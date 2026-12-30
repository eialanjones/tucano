// The rooms and the one core that commands them.

import { timingSafeEqual } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import { CORE_GRACE_MS, type MeetCommand, type MeetEvent } from '../shared/meet-bridge'
import { guard, log } from './log'
import { digest, Room } from './room'

const HELLO_WAIT_MS = 5000
const TOKEN = /^[A-Za-z0-9_-]{1,200}$/

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export class Hub {
  readonly rooms = new Map<string, Room>()
  private core?: WebSocket
  private readonly secretHash: Buffer

  constructor(secret: string) {
    this.secretHash = digest(secret)
  }

  get hasCore(): boolean {
    return this.core?.readyState === WebSocket.OPEN
  }

  emit = (event: MeetEvent): void => {
    if (this.core?.readyState === WebSocket.OPEN) this.core.send(JSON.stringify(event))
  }

  roomByToken(token: string): Room | undefined {
    const hash = digest(token)
    let found: Room | undefined
    for (const room of this.rooms.values()) if (timingSafeEqual(room.tokenHash, hash)) found = room
    return found
  }

  // A socket on /control: nothing but a good hello is answered until it has said one.
  control(socket: WebSocket): void {
    const timer = setTimeout(() => socket.close(1008), HELLO_WAIT_MS)
    let greeted = false
    socket.on('message', (data) =>
      guard('obeying the core', () => {
        const command = parse(data)
        if (!greeted) {
          clearTimeout(timer)
          greeted = command?.type === 'hello' && typeof command.secret === 'string' && timingSafeEqual(digest(command.secret), this.secretHash)
          if (!greeted) return socket.close(1008)
          this.adopt(socket)
        } else if (this.core === socket && command) {
          this.obey(command)
        }
      })
    )
    socket.on('close', () =>
      guard('losing the core', () => {
        clearTimeout(timer)
        if (this.core !== socket) return
        this.core = undefined
        this.orphan()
        log(`core gone, ${this.rooms.size} rooms waiting`)
      })
    )
  }

  private adopt(socket: WebSocket): void {
    const old = this.core
    this.core = undefined // so that nothing about the old core's voices reaches the new one
    if (old) {
      this.orphan()
      old.close(1000)
    }
    this.core = socket
    this.emit({ type: 'ready' })
    log(`core connected, ${this.rooms.size} rooms`)
  }

  // Voices close at once; each room waits to be opened again.
  private orphan(): void {
    for (const room of this.rooms.values()) {
      guard('closing a voice', () => room.voice?.close(false))
      room.dropTimer ??= setTimeout(() => guard('dropping a room', () => this.remove(room.id)), CORE_GRACE_MS)
    }
  }

  private remove(id: string): void {
    const room = this.rooms.get(id)
    if (!room) return
    this.rooms.delete(id)
    room.close()
    log(`room closed, ${this.rooms.size} left`)
  }

  private obey(command: MeetCommand): void {
    if (command.type === 'hello' || !text(command.room)) return
    const room = this.rooms.get(command.room)
    switch (command.type) {
      case 'room_open': {
        if (!TOKEN.test(String(command.token))) return
        const holder = this.roomByToken(command.token)
        if (holder && holder !== room) return // a token is one room's
        if (room) return room.reopen(command.token)
        this.rooms.set(command.room, new Room(command.room, command.token, this.emit))
        return log(`room opened, ${this.rooms.size} now`)
      }
      case 'room_close':
        return this.remove(command.room)
      case 'voice_open': {
        if (!room) return this.emit({ type: 'voice_failed', room: command.room, why: 'no_room' })
        if (!text(command.url) || !command.init || typeof command.init !== 'object') return this.emit({ type: 'voice_failed', room: command.room, why: 'refused' })
        const { url, init, context, question } = command
        return room.openVoice({ url, init, context, question })
      }
      case 'voice_context':
        if (text(command.text)) room?.voice?.context(command.text)
        return
      case 'voice_ask':
        if (text(command.text)) room?.voice?.ask(command.text)
        return
      case 'voice_close':
        return room?.voice?.close(true)
      case 'mute':
        return room?.mute(command.on === true)
      case 'tool_result':
        return room?.voice?.toolResult(command.id, String(command.result ?? ''), command.isError === true)
    }
  }

  close(): void {
    for (const room of this.rooms.values()) guard('closing a voice', () => room.voice?.close(false))
    for (const id of [...this.rooms.keys()]) guard('closing a room', () => this.remove(id))
    this.core?.close(1001)
  }
}

function parse(data: RawData): MeetCommand | undefined {
  try {
    const value = JSON.parse(data.toString())
    return value && typeof value.type === 'string' ? (value as MeetCommand) : undefined
  } catch {
    return undefined
  }
}
