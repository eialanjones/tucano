// A robot is never forgotten in a room: its way out is kept in the database and asked for again until Attendee
// says it left, after a restart too.
import { AttendeeError, type Attendee } from './attendee'
import { attendeeConfig } from './env'
import type { MeetingStore } from './store'

const RETRY_MS = 30_000
const NEVER_MADE_MS = 15 * 60_000 // asked for without an answer, and Attendee still has none of it

export class Leaver {
  private timer?: NodeJS.Timeout
  private chain: Promise<void> = Promise.resolve()
  private stopped = false

  constructor(
    private store: MeetingStore,
    private attendee: Attendee,
    private changed: () => void
  ) {}

  get pending(): boolean {
    return !this.stopped && this.store.exists && this.store.leaving().length > 0
  }

  add(meetingId: string, room: string, botId?: string): void {
    this.store.addLeaving(meetingId, room, botId)
    void this.sweep()
  }

  sweep(): Promise<void> {
    this.chain = this.chain.then(() => this.pass()).catch(() => console.error('[meetings]', 'taking a robot out failed'))
    return this.chain
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
  }

  private async pass(): Promise<void> {
    clearTimeout(this.timer)
    if (this.stopped || !this.store.exists || !attendeeConfig()) return
    for (const gone of this.store.leaving()) {
      let out = false
      try {
        const id = gone.botId ?? (await this.attendee.find(gone.room))
        if (this.stopped) return
        if (id) {
          if (!gone.botId) this.store.addLeaving(gone.meetingId, gone.room, id)
          await this.attendee.leave(id)
          out = true
        } else out = Date.now() - gone.since > NEVER_MADE_MS
      } catch (e) {
        out = e instanceof AttendeeError && (e.status === 400 || e.status === 404)
      }
      if (this.stopped) return
      if (out) {
        this.store.left(gone.meetingId)
        this.changed()
      }
    }
    if (!this.store.leaving().length) return
    this.timer = setTimeout(() => void this.sweep(), RETRY_MS)
    this.timer.unref()
  }
}
