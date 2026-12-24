// Who may be answered right now (the link program's `calls_policy`, and the second look when a call rings).
// Pure: the same input always gives the same answer. The link program events a call brings are typed here too.
import { CALLS_AT_ONCE, openNow, type CallSettings } from '../../shared/calls'
import type { LinkCallEndReason, LinkCallEvent, LinkEvent } from '../whatsapp/link'
import { ALL_CHATS, answererOf, isGroupChat, type WhatsAppAccess } from '../../shared/whatsapp'

export interface CallPolicy {
  on: boolean
  all: boolean
  chats: string[]
  except: string[]
  maxCalls: number // at the same time
}

export const NOBODY: CallPolicy = { on: false, all: false, chats: [], except: [], maxCalls: CALLS_AT_ONCE }

export interface PolicyInput {
  settings: CallSettings
  access: readonly WhatsAppAccess[]
  live: (agentId: string) => boolean // exists and isn't archived
  paused: readonly string[] // a person answered there lately
  teamPaused: boolean // "Pausar tudo": the agents are paused, so nothing is answered
  usedSeconds: number // talked today
  team: readonly string[] // callers of the team: the hours aren't for them
  now: number
}

// Whether the number takes any call now: on, the agents not paused, and at least a minute left today.
const open = (p: Pick<PolicyInput, 'settings' | 'usedSeconds' | 'teamPaused'>): boolean =>
  p.settings.enabled && !p.teamPaused && p.settings.minutesPerDay * 60 - p.usedSeconds >= 60

const answerer = (p: PolicyInput, chat: string): string | undefined => {
  const id = answererOf(p.access, chat)
  return id && p.live(id) ? id : undefined
}

// The agent that would answer a call from this conversation now, or undefined when it must be left ringing.
export function answeringAgent(p: PolicyInput, chat: string): string | undefined {
  if (!open(p) || (!openNow(p.settings.hours, p.now) && !p.team.includes(chat)) || isGroupChat(chat) || p.paused.includes(chat)) return undefined
  if (p.settings.scope !== 'all' && !p.settings.chats.includes(chat)) return undefined
  return answerer(p, chat)
}

export function policyOf(p: PolicyInput): CallPolicy {
  if (!open(p)) return NOBODY
  const named = [...new Set(p.access.map((a) => a.chat).filter((c) => c !== ALL_CHATS && !isGroupChat(c)))]
  // Every conversation: there is an agent that answers whoever writes, and the few that don't go in `except`.
  if (p.settings.scope === 'all' && openNow(p.settings.hours, p.now) && answerer(p, ALL_CHATS)) {
    const except = new Set([...named.filter((c) => !answerer(p, c)), ...p.paused.filter((c) => !isGroupChat(c))])
    return { on: true, all: true, chats: [], except: [...except].sort(), maxCalls: CALLS_AT_ONCE }
  }
  const asked = p.settings.scope === 'all' ? [...new Set([...named, ...p.team])] : p.settings.chats
  const chats = asked.filter((c) => !!answeringAgent(p, c)).sort()
  return chats.length ? { on: true, all: false, chats, except: [], maxCalls: CALLS_AT_ONCE } : NOBODY
}

// ---------- what the link program says of a call (native/whatsapp/PROTOCOL.md, "Calls") ----------

export type CallEvent = Exclude<LinkCallEvent, { event: 'calls_status' }>
export type { LinkCallEndReason as CallEndReason }
// Everything about calls the service hears: theirs, and a new program or connection.
export type CallsEvent = LinkCallEvent | Extract<LinkEvent, { event: 'ready' | 'connected' }>
