// The robot in the Google Meet (Attendee, on our own server), over its API. Its key comes from the server's
// environment (env.ts); what it answers is never logged or returned as it came, and no error quotes a key or a link.
import { attendeeConfig } from './env'

const TIMEOUT_MS = 10_000
const WAITING_ROOM_S = 600
const ALONE_S = 60

export class AttendeeError extends Error {
  constructor(public status: number) {
    super(`attendee ${status || 'unreachable'}`)
  }
}

export interface NewBot {
  link: string
  name: string
  language: 'pt-BR' | 'en-US' // of the Meet's own captions, which are what the agent reads
  audioUrl: string // wss://…/meet/ws/<token>
  maxSeconds: number
  room: string
}

export interface BotNow {
  state: string
  why: string[] // the types and sub types of what happened to it, oldest first
}

export interface Passage {
  uuid: string
  name: string
  joined: boolean // or left
  at: number
}

const PAGES_MAX = 20

export class Attendee {
  private async request(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const config = attendeeConfig()
    if (!config) throw new AttendeeError(0)
    let res: Response
    try {
      res = await fetch(`${config.url}/api/v1${path}`, {
        method,
        headers: { Authorization: `Token ${config.key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch {
      throw new AttendeeError(0)
    }
    if (!res.ok) {
      console.error('[meetings]', `Attendee answered ${res.status} to ${method} ${path.split('?')[0]!.replace(/bot_[A-Za-z0-9]+/, '…')}`)
      throw new AttendeeError(res.status)
    }
    return (await res.json().catch(() => ({}))) as Record<string, unknown>
  }

  // Whether it answers, with our key.
  async ping(): Promise<boolean> {
    return this.request('GET', '/bots').then(
      () => true,
      () => false
    )
  }

  // Its webhooks are set for the whole project at its installation (scripts/meet), not for each robot.
  async create(bot: NewBot): Promise<string> {
    const out = await this.request('POST', '/bots', {
      meeting_url: bot.link,
      bot_name: bot.name,
      transcription_settings: { meeting_closed_captions: { google_meet_language: bot.language } },
      recording_settings: { format: 'none' }, // no sound or video is kept
      websocket_settings: { audio: { url: bot.audioUrl, sample_rate: 16_000 } },
      automatic_leave_settings: { waiting_room_timeout_seconds: WAITING_ROOM_S, only_participant_in_meeting_timeout_seconds: ALONE_S, max_uptime_seconds: bot.maxSeconds },
      metadata: { room: bot.room },
      deduplication_key: bot.room // how a robot whose creation got no answer is found again
    })
    const id = out['id']
    if (typeof id !== 'string') throw new AttendeeError(502)
    return id
  }

  // Who came and went since it got in, oldest first. All of it, or an error.
  async passages(id: string): Promise<Passage[]> {
    const out: Passage[] = []
    let query = ''
    for (let page = 0; page < PAGES_MAX; page++) {
      const answer = await this.request('GET', `/bots/${encodeURIComponent(id)}/participant_events${query}`)
      if (!Array.isArray(answer['results'])) throw new AttendeeError(502)
      for (const e of answer['results'] as Record<string, unknown>[]) {
        const kind = e?.['event_type']
        if ((kind === 'join' || kind === 'leave') && typeof e['participant_uuid'] === 'string') out.push({ uuid: e['participant_uuid'], name: String(e['participant_name'] ?? ''), joined: kind === 'join', at: Number(e['timestamp_ms']) || 0 })
      }
      const next = answer['next']
      const cursor = typeof next === 'string' ? new URL(next, 'http://x').searchParams.get('cursor') : null
      if (!cursor) return out.sort((a, b) => a.at - b.at)
      query = `?cursor=${encodeURIComponent(cursor)}`
    }
    throw new AttendeeError(502)
  }

  // The robot of a room, when its id never came.
  async find(room: string): Promise<string | undefined> {
    const out = await this.request('GET', `/bots?deduplication_key=${encodeURIComponent(room)}`)
    const bots = Array.isArray(out['results']) ? (out['results'] as { id?: unknown; metadata?: { room?: unknown } | null }[]) : []
    const id = bots.find((b) => b?.metadata?.room === room)?.id
    return typeof id === 'string' ? id : undefined
  }

  async leave(id: string): Promise<void> {
    await this.request('POST', `/bots/${encodeURIComponent(id)}/leave`, {})
  }

  // To everyone in the meeting.
  async chat(id: string, message: string): Promise<void> {
    await this.request('POST', `/bots/${encodeURIComponent(id)}/send_chat_message`, { to: 'everyone', message })
  }

  async get(id: string): Promise<BotNow> {
    const out = await this.request('GET', `/bots/${encodeURIComponent(id)}`)
    const events = Array.isArray(out['events']) ? (out['events'] as Record<string, unknown>[]) : []
    return { state: String(out['state'] ?? ''), why: events.flatMap((e) => [e?.['type'], e?.['sub_type']]).filter((x): x is string => typeof x === 'string') }
  }
}
