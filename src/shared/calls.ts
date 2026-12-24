// Calls on a WhatsApp number linked by QR code, answered by the agent that already answers that
// conversation (answererOf), with a voice service's voice. The link program (native/whatsapp) carries
// the sound; the core decides who may be answered and what the agent is told. What the core, the
// window and the link share lives here.
import { isGroupChat } from './whatsapp'

export interface CallHours {
  on: boolean
  days: number[] // 0 Sunday … 6 Saturday
  from: string // "08:00"
  to: string // "20:00"
  tz?: string // the zone those hours are in ("America/Sao_Paulo"): the window's, since a server's own is often UTC
}

// How one number takes calls. Kept with the number's other settings (WhatsAppSettings.calls).
export interface CallSettings {
  enabled: boolean
  scope: 'chosen' | 'all' // which conversations are answered: only `chats`, or every one that has an agent that answers
  chats: string[] // 'chosen': conversation ids
  greeting: string // the first sentence; empty: the one Tucano writes from the agent's name
  hours: CallHours
  minutesPerDay: number
  minutesPerCall: number
}

export const CALL_LIMITS = { minutesPerDay: 60, minutesPerDayMax: 1_440, minutesPerCall: 5, minutesPerCallMax: 30, chatsMax: 500 } as const
export const GREETING_MAX = 300

export const defaultCallSettings = (): CallSettings => ({
  enabled: false,
  scope: 'chosen',
  chats: [],
  greeting: '',
  hours: { on: false, days: [1, 2, 3, 4, 5], from: '08:00', to: '20:00' },
  minutesPerDay: CALL_LIMITS.minutesPerDay,
  minutesPerCall: CALL_LIMITS.minutesPerCall
})

// A time zone the system knows, or none.
export function validZone(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v || v.length > 60) return undefined
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v })
    return v
  } catch {
    return undefined
  }
}

const clock = (v: unknown, fallback: string): string => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback)
const whole = (v: unknown, fallback: number, min: number, max: number): number => Math.min(max, Math.max(min, typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback))

// What the screen (or an old row) asks for, brought inside what's allowed: never an error.
export function clampCallSettings(s: Partial<CallSettings> | undefined): CallSettings {
  const d = defaultCallSettings()
  const h: Partial<CallHours> = s?.hours && typeof s.hours === 'object' ? s.hours : {}
  const days = Array.isArray(h.days) ? [...new Set(h.days.filter((x): x is number => Number.isInteger(x) && x >= 0 && x <= 6))].sort() : d.hours.days
  const from = clock(h.from, d.hours.from)
  const to = clock(h.to, d.hours.to)
  const tz = validZone(h.tz)
  const chats = Array.isArray(s?.chats) ? s.chats.filter((c): c is string => typeof c === 'string' && !!c && c.length <= 100 && !isGroupChat(c)) : []
  return {
    enabled: s?.enabled === true,
    scope: s?.scope === 'all' ? 'all' : 'chosen',
    chats: [...new Set(chats)].slice(0, CALL_LIMITS.chatsMax),
    greeting: typeof s?.greeting === 'string' ? s.greeting.trim().slice(0, GREETING_MAX) : '',
    // Hours that end before they start, or no day at all, switch the limit off rather than closing the number for good.
    hours: { on: h.on === true && days.length > 0 && from < to, days: days.length ? days : d.hours.days, from, to, ...(tz ? { tz } : {}) },
    minutesPerDay: whole(s?.minutesPerDay, d.minutesPerDay, 1, CALL_LIMITS.minutesPerDayMax),
    minutesPerCall: whole(s?.minutesPerCall, d.minutesPerCall, 1, CALL_LIMITS.minutesPerCallMax)
  }
}

// Whether `now` is inside the hours, read in their own time zone (this computer's when none was given).
export function openNow(h: CallHours, now: number): boolean {
  if (!h.on) return true
  const zone = validZone(h.tz)
  const parts = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(zone ? { timeZone: zone } : {}) }).formatToParts(new Date(now))
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  const hm = `${get('hour')}:${get('minute')}`
  return h.days.includes(day) && hm >= h.from && hm < h.to
}

// ---------- a call, as it is kept and shown ----------

export type CallState = 'live' | 'done' | 'missed' | 'failed'

export interface CallTurn {
  who: 'agent' | 'person'
  text: string
}

// Message.call: the live line while it is on, the card when it is over.
export interface CallCard {
  id: string
  numberId: string
  numberName: string
  chat: string // the person's conversation on the number
  person: string // their name, or their number
  direction: 'in' | 'out'
  state: CallState
  startedAt: number
  seconds?: number
  speaking?: 'agent' | 'person' // while live: who spoke last
  summary?: string
  agreed?: string[] // what the agent wrote down as agreed during the call
  turns?: CallTurn[] // also while live
  note?: string // in words: why it failed, or why there is no summary
}

export const TURNS_MAX = 400
export const TURN_TEXT_MAX = 2_000

// A number's calls, for its screen (rpc callsState). Read again at each `whatsapp` event.
export interface CallsState {
  available: boolean // a QR number, a link program that can take calls, and a voice service key on the server
  why?: string // what is missing, in words
  settings: CallSettings
  usedToday: number // minutes
  problem?: string // the last thing that went wrong, in words
  paused?: boolean // calls are on, and "Pausar tudo" holds the agents: nothing is answered until it's off
}
