// What the calls are given: what they use of the WhatsApp numbers, and of the rest of the app.
import type { CallCard, CallSettings } from '../../shared/calls'
import type { WhatsAppAccess, WhatsAppChat, WhatsAppKind, WhatsAppMessage, WhatsAppSettings, WhatsAppStatus } from '../../shared/whatsapp'
import type { VoiceDesk } from '../voice-desk'
import type { ElevenLabs } from './elevenlabs'
import type { LookupDeps } from './lookups'
import type { HelpAsk, HelpSaid } from './serve'

export interface CallNumber {
  id: string
  name: string
  kind: WhatsAppKind
  settings: WhatsAppSettings
  status: WhatsAppStatus
}

// What the calls use of the numbers (callsPort in src/core/whatsapp/index.ts).
export interface CallsPort {
  number(id: string): CallNumber | undefined
  access(numberId: string): WhatsAppAccess[]
  chat(numberId: string, chat: string): WhatsAppChat | undefined
  messages(numberId: string, chat: string, limit: number): WhatsAppMessage[]
  paused(numberId: string): string[]
  saveCalls(numberId: string, s: CallSettings): void
  restartLink(numberId: string, force?: boolean): Promise<void> // a new run of its link program, keeping the session; `force`: one that fell, too
  request(numberId: string, cmd: string, params: Record<string, unknown>): Promise<unknown> // at once: never behind the sends
  changed(): void // the screen reads again
}

export interface CallsDeps {
  dir: string // the data folder
  port: CallsPort
  agent(id: string): { id: string; name: string; role: string; instructions: string; archived?: boolean; web?: boolean } | undefined
  voice(agentId: string): string | undefined // a voice id
  wiki(agentId: string, query: string): string // the agent's own wiki search, as text; '' when it has none
  help(ask: HelpAsk): Promise<HelpSaid> // the agent itself, asked during a call
  say(agentId: string, numberId: string, chat: string, text: string): Promise<void> // a message from the agent, with its limits
  lookups: LookupDeps // what the agent reads in its connectors, for the callers allowed to ask
  desk: VoiceDesk // what came of the work it asked for, and the yes a caller says
  linked(personId: string, agentId: string): boolean // a caller's person: still here, and sees that agent
  mayLink(by: string, personId: string): boolean // whether this admin may link a caller to that person
  teamPaused(): boolean // "Pausar tudo": the agents are paused
  language(): string
  workspace(): string
  card(agentId: string, card: CallCard, existingMessageId?: string): string | undefined
  wake(agentId: string, card: CallCard, noAudio: boolean): void
  notice(agentId: string | undefined, title: string, body: string): void // the owner hears that something broke
  voiceService?: ElevenLabs
  takesCalls?: () => Promise<boolean>
}
