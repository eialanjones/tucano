// What the meetings need from the rest of the core.
import type { Message } from '../../shared/types'
import type { LookupDeps } from '../calls/lookups'
import type { VoiceDesk } from '../voice-desk'

export interface MeetingRun {
  agentId: string
  personId: string // who sent the agent: the run is for them
  conversationId: string
  threadId?: string
  note: string
  task: string
  readOnly?: boolean // carries what was said in a room: whatever changes something waits for a yes
  act?: 'team' | 'guests' // asked for out loud by `personId`, a person of the team: it does it. 'guests': others were in the room
  answers?: string // the person's own words, answering what the agent asked in that thread
  suggest?: boolean // and may still propose a card on the board
}

export interface MeetingsDeps {
  dir: string
  serverMode: boolean
  publicUrl?: string
  agent(id: string): { id: string; name: string; role: string; instructions: string; archived?: boolean; web?: boolean } | undefined
  voiceId(agentId: string): string | undefined
  admin(personId: string): boolean
  people(): { id: string; name: string; admin: boolean }[] // of this Tucano, one entry for each name a person goes by
  desk: VoiceDesk // what came of the work it asked for, and the yes a person says
  paused(): boolean // "Pausar tudo"
  language(): string
  workspace(): string
  wiki(agentId: string, query: string): string
  lookups: LookupDeps
  dm(agentId: string, personId: string): string
  thread(conversationId: string, key: string, title: string): string
  run(o: MeetingRun): Promise<Message | undefined>
  say(conversationId: string, threadId: string | undefined, text: string): void
  written(agentId: string, system: string, prompt: string): Promise<string | undefined>
  changed(): void // the settings screen reads again
}
