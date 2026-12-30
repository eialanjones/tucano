// The line to the meeting bridge (src/shared/meet-bridge.ts): on this machine, with the shared secret first. It comes
// back by itself after a fall; what is said while it is down is dropped, and the service opens its room again.
import { MEET_BRIDGE_PORT, type MeetCommand, type MeetEvent } from '../../shared/meet-bridge'
import { bridgeSecret } from './env'

const FIRST_MS = 1_000
const LAST_MS = 30_000

export class BridgeLink {
  private socket?: WebSocket
  private timer?: NodeJS.Timeout
  private wait = FIRST_MS
  private waiting: ((ok: boolean) => void)[] = []
  private on = false
  ready = false

  constructor(
    private events: (e: MeetEvent) => void, // `ready` among them, each time it is back
    private down: () => void
  ) {}

  start(): void {
    if (this.on) return
    this.on = true
    this.dial()
  }

  stop(): void {
    this.on = false
    clearTimeout(this.timer)
    const socket = this.socket
    this.socket = undefined
    this.ready = false
    socket?.close()
    this.settle(false)
  }

  whenReady(ms: number): Promise<boolean> {
    if (this.ready) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(timer)
        this.waiting = this.waiting.filter((x) => x !== done)
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), ms)
      this.waiting.push(done)
    })
  }

  send(command: MeetCommand): boolean {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(command))
    return true
  }

  private settle(ok: boolean): void {
    for (const done of [...this.waiting]) done(ok)
  }

  private dial(): void {
    const secret = bridgeSecret()
    if (!this.on || !secret) return
    const port = Number(process.env['MEET_BRIDGE_PORT']) || MEET_BRIDGE_PORT
    const socket = new WebSocket(`ws://127.0.0.1:${port}/control`)
    this.socket = socket
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', secret } satisfies MeetCommand))
    socket.onmessage = (m) => {
      if (this.socket !== socket) return
      try {
        const event = JSON.parse(String(m.data)) as MeetEvent
        if (event.type === 'ready') {
          this.ready = true
          this.wait = FIRST_MS
          this.settle(true)
        }
        this.events(event)
      } catch {
        // Its reason could quote what was said.
        console.error('[meetings]', 'an event from the bridge could not be handled')
      }
    }
    socket.onerror = () => undefined // `close` follows
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = undefined
      const was = this.ready
      this.ready = false
      if (was) this.down()
      this.timer = setTimeout(() => this.dial(), this.wait)
      this.timer.unref()
      this.wait = Math.min(this.wait * 2, LAST_MS)
    }
  }
}
