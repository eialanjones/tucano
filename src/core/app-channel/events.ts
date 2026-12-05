// What the app channel streams for each conversation (docs/app-channel.md §1, SSE): kept in memory, the last
// MAX_EVENTS per conversation for KEEP_MS, so a backend that reconnects with Last-Event-ID gets what it missed.
// Ids grow per conversation and start from the clock, so they keep growing across a restart of the server.
// Pure: the server holds one log and writes the stream (src/server/app-http.ts).

export type AppEventName = 'queued' | 'started' | 'step' | 'delta' | 'message' | 'done' | 'failed' | 'ping'
export interface AppEvent {
  id: number
  event: AppEventName
  data: unknown
  at: number
}

export const MAX_EVENTS = 500
export const KEEP_MS = 15 * 60_000
const SWEEP_MS = 60_000

type Listener = (e: AppEvent) => void

export class AppEventLog {
  private logs = new Map<string, { events: AppEvent[]; last: number }>()
  private listeners = new Map<string, Set<Listener>>()

  constructor(private now: () => number = Date.now) {
    setInterval(() => this.sweep(), SWEEP_MS).unref()
  }

  push(conversationId: string, event: AppEventName, data: unknown): AppEvent {
    const at = this.now()
    const log = this.logs.get(conversationId) ?? { events: [], last: 0 }
    this.logs.set(conversationId, log)
    const e: AppEvent = { id: Math.max(log.last + 1, at), event, data, at }
    log.last = e.id
    log.events.push(e)
    if (log.events.length > MAX_EVENTS) log.events.splice(0, log.events.length - MAX_EVENTS)
    for (const l of this.listeners.get(conversationId) ?? []) l(e)
    return e
  }

  // An id of its own for an event written to one stream only (the state a late subscriber starts from): the next
  // pushed event still comes after it.
  reserve(conversationId: string): number {
    const log = this.logs.get(conversationId) ?? { events: [], last: 0 }
    this.logs.set(conversationId, log)
    log.last = Math.max(log.last + 1, this.now())
    return log.last
  }

  // What came after `lastId` (all that is kept when there is none), still within KEEP_MS.
  since(conversationId: string, lastId?: number): AppEvent[] {
    const cutoff = this.now() - KEEP_MS
    return (this.logs.get(conversationId)?.events ?? []).filter((e) => e.at >= cutoff && (lastId === undefined || e.id > lastId))
  }

  subscribe(conversationId: string, l: Listener): () => void {
    const set = this.listeners.get(conversationId) ?? new Set<Listener>()
    this.listeners.set(conversationId, set)
    set.add(l)
    return () => {
      set.delete(l)
      if (!set.size) this.listeners.delete(conversationId)
    }
  }

  private sweep(): void {
    const cutoff = this.now() - KEEP_MS
    for (const [id, log] of this.logs) {
      log.events = log.events.filter((e) => e.at >= cutoff)
      // The last id stays while anyone listens, so the next event still comes after what they saw.
      if (!log.events.length && !this.listeners.has(id)) this.logs.delete(id)
    }
  }
}

// One event as the stream writes it.
export const sseFrame = (e: AppEvent): string => `id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`
