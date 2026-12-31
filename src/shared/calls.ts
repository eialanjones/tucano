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

// A caller who may ask for data by voice, and the admin who allowed it: the core writes `by`, and a connector each
// person connects is read on that admin's account.
export interface CallLookup {
  chat: string
  by: string
  own?: boolean // only their own account, as any client; otherwise all the agent reads, as someone of the team
  change?: boolean // with `own`: may also have it changed during the call
  personId?: string // without `own`: the person of this Tucano on that phone, so what they ask runs and is approved as theirs
}

// How one number takes calls. Kept with the number's other settings (WhatsAppSettings.calls).
export interface CallSettings {
  enabled: boolean
  outgoing: boolean // the agent may also call whoever has written here; only while `enabled` is on
  scope: 'chosen' | 'all' // which conversations are answered: only `chats`, or every one that has an agent that answers
  chats: string[] // 'chosen': conversation ids
  greeting: string // the first sentence; empty: the one Tucano writes from the agent's name
  instructions: string // more for the agent to know on the phone, besides its own instructions
  clients: { see: boolean; change: boolean; by: string } // whoever is recognised as a client may ask about their own account, and have it changed; `by` as above
  lookups: CallLookup[] // whoever may ask, on a call, for what the agent reads in its connectors
  hours: CallHours
  minutesPerDay: number
  minutesPerCall: number
}

export const CALL_LIMITS = { minutesPerDay: 60, minutesPerDayMax: 1_440, minutesPerCall: 5, minutesPerCallMax: 30, chatsMax: 500 } as const
export const CALLS_AT_ONCE = 3 // on one number
export const GREETING_MAX = 300
export const CALL_INSTRUCTIONS_MAX = 3_000
export const CALL_LOOKUPS_MAX = 20

export const defaultCallSettings = (): CallSettings => ({
  enabled: false,
  outgoing: false,
  scope: 'chosen',
  chats: [],
  greeting: '',
  instructions: '',
  lookups: [],
  clients: { see: false, change: false, by: '' },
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
  const isChat = (c: unknown): c is string => typeof c === 'string' && !!c && c.length <= 100 && !isGroupChat(c)
  const chats = Array.isArray(s?.chats) ? s.chats.filter(isChat) : []
  const lookups = new Map<string, CallLookup>()
  for (const l of Array.isArray(s?.lookups) ? s.lookups : []) if (l && isChat(l.chat)) lookups.set(l.chat, { chat: l.chat, by: typeof l.by === 'string' ? l.by : '', ...(l.own === true ? { own: true, ...(l.change === true ? { change: true } : {}) } : typeof l.personId === 'string' && l.personId && l.personId.length <= 100 ? { personId: l.personId } : {}) })
  return {
    enabled: s?.enabled === true,
    outgoing: s?.outgoing === true,
    scope: s?.scope === 'all' ? 'all' : 'chosen',
    chats: [...new Set(chats)].slice(0, CALL_LIMITS.chatsMax),
    greeting: typeof s?.greeting === 'string' ? s.greeting.trim().slice(0, GREETING_MAX) : '',
    instructions: typeof s?.instructions === 'string' ? s.instructions.trim().slice(0, CALL_INSTRUCTIONS_MAX) : '',
    lookups: [...lookups.values()].slice(0, CALL_LOOKUPS_MAX),
    clients: { see: s?.clients?.see === true, change: s?.clients?.see === true && s.clients.change === true, by: typeof s?.clients?.by === 'string' ? s.clients.by : '' },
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

export type CallState = 'ringing' | 'live' | 'done' | 'missed' | 'failed' // 'ringing': the agent is calling

export interface CallTurn {
  who: 'agent' | 'person'
  text: string
}

// A heavy change (it deletes, or reaches many at once) the call ended without an answer to: done only once the person
// confirms by message.
export interface CallToConfirm {
  summary: string
  change: string // the tool
  args: string // its fields, as JSON, with the caller's own account in them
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
  reason?: string // why the agent is calling
  startedAt: number
  seconds?: number
  speaking?: 'agent' | 'person' // while live: who spoke last
  summary?: string
  done?: string[] // what was changed in the caller's account during the call
  toConfirm?: CallToConfirm[]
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
