// The meetings' own database (meetings.db), opened at the first use, and their settings (meet-settings.json, apart
// from the database so that reading them at start opens nothing). Who said what and the summary stay; no sound.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { clampMeetingSettings, type MeetingSettings } from '../../shared/meetings'

export interface MeetingRow {
  id: string
  botId?: string
  room: string
  token: string // the bridge's room is opened again with it after a restart
  agentId: string
  conversationId: string
  threadId?: string
  askedBy: string
  link: string
  access: 'team' | 'guests' // the kind of room the objective was written for
  guests: boolean // somebody from outside the team was there at some point
  asked: { what: string; done: boolean; failed?: boolean }[] // out loud, during the meeting
  contextSince: number // what the voice may be told starts here: moved when a stranger comes in
  objective?: string
  state: 'joining' | 'joined' | 'ended'
  startedAt: number
  joinedAt?: number
  endedAt?: number
  voiceSeconds: number
  introduced: boolean
  summaryPending: boolean
  summary?: string
  notes: string[]
  endReason?: string
  written: number // answers given in the chat, without the voice
}

export interface Line {
  key: string // of the caption or of the voice's turn: the same key again replaces it
  who: string
  agent: boolean
  text: string
  at: number
}

type Raw = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const list = (v: unknown): string[] => {
  try {
    const x = JSON.parse(str(v)) as unknown
    return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []
  } catch {
    return []
  }
}

const asked = (v: unknown): MeetingRow['asked'] => {
  try {
    const x = JSON.parse(str(v)) as unknown
    return Array.isArray(x) ? (x as MeetingRow['asked']).filter((a) => typeof a?.what === 'string') : []
  } catch {
    return []
  }
}

const rowOf = (r: Raw): MeetingRow => ({
  id: str(r['id']),
  ...(r['bot_id'] ? { botId: str(r['bot_id']) } : {}),
  room: str(r['room']),
  token: str(r['token']),
  agentId: str(r['agent_id']),
  conversationId: str(r['conversation_id']),
  ...(r['thread_id'] ? { threadId: str(r['thread_id']) } : {}),
  askedBy: str(r['asked_by']),
  link: str(r['link']),
  access: r['access'] === 'team' ? 'team' : 'guests',
  guests: !!r['guests'],
  asked: asked(r['asked']),
  contextSince: Number(r['context_since']) || 0,
  ...(r['objective'] ? { objective: str(r['objective']) } : {}),
  state: r['state'] === 'joining' || r['state'] === 'joined' ? r['state'] : 'ended',
  startedAt: Number(r['started_at']) || 0,
  ...(r['joined_at'] ? { joinedAt: Number(r['joined_at']) } : {}),
  ...(r['ended_at'] ? { endedAt: Number(r['ended_at']) } : {}),
  voiceSeconds: Number(r['voice_seconds']) || 0,
  introduced: !!r['introduced'],
  summaryPending: !!r['summary_pending'],
  ...(r['summary'] ? { summary: str(r['summary']) } : {}),
  notes: list(r['notes']),
  ...(r['end_reason'] ? { endReason: str(r['end_reason']) } : {}),
  written: Number(r['written']) || 0
})

export class MeetingStore {
  private db?: DatabaseSync

  constructor(private dir: string) {}

  private get file(): string {
    return join(this.dir, 'meetings.db')
  }

  private get settingsFile(): string {
    return join(this.dir, 'meet-settings.json')
  }

  get exists(): boolean {
    return existsSync(this.file)
  }

  settings(): MeetingSettings {
    try {
      return clampMeetingSettings(JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Partial<MeetingSettings>)
    } catch {
      return clampMeetingSettings(undefined)
    }
  }

  saveSettings(s: MeetingSettings): void {
    writeFileSync(`${this.settingsFile}.tmp`, JSON.stringify(s), { mode: 0o600 })
    renameSync(`${this.settingsFile}.tmp`, this.settingsFile)
  }

  private open(): DatabaseSync {
    if (this.db) return this.db
    const db = new DatabaseSync(this.file)
    db.exec('PRAGMA busy_timeout = 3000')
    db.exec(`
      CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, bot_id TEXT, room TEXT NOT NULL, token TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, thread_id TEXT, asked_by TEXT NOT NULL, link TEXT NOT NULL, access TEXT NOT NULL, context_since INTEGER NOT NULL DEFAULT 0, objective TEXT, state TEXT NOT NULL, started_at INTEGER NOT NULL, joined_at INTEGER, ended_at INTEGER, voice_seconds INTEGER NOT NULL DEFAULT 0, introduced INTEGER NOT NULL DEFAULT 0, summary_pending INTEGER NOT NULL DEFAULT 0, summary TEXT, notes TEXT, end_reason TEXT, written INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS leaving (meeting_id TEXT PRIMARY KEY, room TEXT NOT NULL, bot_id TEXT, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lines (meeting_id TEXT NOT NULL, key TEXT NOT NULL, who TEXT NOT NULL, agent INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (meeting_id, key));
    `)
    const has = new Set((db.prepare('PRAGMA table_info(meetings)').all() as Raw[]).map((c) => str(c['name'])))
    // The default is the careful one, also for a version before this that writes a row without it.
    if (!has.has('guests')) db.exec("ALTER TABLE meetings ADD COLUMN guests INTEGER NOT NULL DEFAULT 1; UPDATE meetings SET guests = 0 WHERE access = 'team'")
    if (!has.has('asked')) db.exec('ALTER TABLE meetings ADD COLUMN asked TEXT')
    return (this.db = db)
  }

  close(): void {
    this.db?.close()
    this.db = undefined
  }

  put(m: MeetingRow): void {
    this.open()
      .prepare('INSERT OR REPLACE INTO meetings (id, bot_id, room, token, agent_id, conversation_id, thread_id, asked_by, link, access, context_since, objective, state, started_at, joined_at, ended_at, voice_seconds, introduced, summary_pending, summary, notes, end_reason, written, guests, asked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(m.id, m.botId ?? null, m.room, m.token, m.agentId, m.conversationId, m.threadId ?? null, m.askedBy, m.link, m.access, m.contextSince, m.objective ?? null, m.state, m.startedAt, m.joinedAt ?? null, m.endedAt ?? null, Math.round(m.voiceSeconds), m.introduced ? 1 : 0, m.summaryPending ? 1 : 0, m.summary ?? null, JSON.stringify(m.notes), m.endReason ?? null, m.written, m.guests ? 1 : 0, JSON.stringify(m.asked))
  }

  // Robots that may still be in a room, until Attendee says they are out.
  addLeaving(meetingId: string, room: string, botId?: string): void {
    this.open()
      .prepare('INSERT INTO leaving (meeting_id, room, bot_id, since) VALUES (?, ?, ?, ?) ON CONFLICT (meeting_id) DO UPDATE SET bot_id = COALESCE(excluded.bot_id, bot_id)')
      .run(meetingId, room, botId ?? null, Date.now())
  }

  leaving(): { meetingId: string; room: string; botId?: string; since: number }[] {
    return (this.open().prepare('SELECT * FROM leaving').all() as Raw[]).map((r) => ({ meetingId: str(r['meeting_id']), room: str(r['room']), ...(r['bot_id'] ? { botId: str(r['bot_id']) } : {}), since: Number(r['since']) || 0 }))
  }

  left(meetingId: string): void {
    this.open().prepare('DELETE FROM leaving WHERE meeting_id = ?').run(meetingId)
  }

  unfinished(): MeetingRow[] {
    return (this.open().prepare("SELECT * FROM meetings WHERE state != 'ended' ORDER BY started_at DESC").all() as Raw[]).map(rowOf)
  }

  unsummarized(): MeetingRow[] {
    return (this.open().prepare("SELECT * FROM meetings WHERE state = 'ended' AND summary_pending = 1").all() as Raw[]).map(rowOf)
  }

  since(at: number): { meetings: number; voiceSeconds: number } {
    const r = this.open().prepare('SELECT COUNT(joined_at) AS n, COALESCE(SUM(voice_seconds), 0) AS s FROM meetings WHERE started_at >= ?').get(at) as Raw
    return { meetings: Number(r['n']) || 0, voiceSeconds: Number(r['s']) || 0 }
  }

  line(meetingId: string, l: Line): void {
    // A caption that grew keeps the moment it started.
    this.open()
      .prepare('INSERT INTO lines (meeting_id, key, who, agent, text, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (meeting_id, key) DO UPDATE SET text = excluded.text')
      .run(meetingId, l.key, l.who, l.agent ? 1 : 0, l.text, l.at)
  }

  dropLine(meetingId: string, key: string): void {
    this.open().prepare('DELETE FROM lines WHERE meeting_id = ? AND key = ?').run(meetingId, key)
  }

  lines(meetingId: string, since = 0): Line[] {
    return (this.open().prepare('SELECT * FROM lines WHERE meeting_id = ? AND at >= ? ORDER BY at, rowid').all(meetingId, since) as Raw[]).map((r) => ({
      key: str(r['key']),
      who: str(r['who']),
      agent: !!r['agent'],
      text: str(r['text']),
      at: Number(r['at']) || 0
    }))
  }
}
