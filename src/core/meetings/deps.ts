// What the meetings need from the rest of the core.
import type { Message } from '../../shared/types'
import type { LookupDeps } from '../calls/lookups'

export interface MeetingRun {
  agentId: string
  personId: string // who sent the agent: the run is for them
  conversationId: string
  threadId?: string
  note: string
  task: string
  readOnly?: boolean // carries what was said in a room: whatever changes something waits for a yes
  suggest?: boolean // and may still propose a card on the board
}

export interface MeetingsDeps {
  dir: string
  serverMode: boolean
  publicUrl?: string
  agent(id: string): { id: string; name: string; role: string; instructions: string; archived?: boolean; web?: boolean } | undefined
  voiceId(agentId: string): string | undefined
  admin(personId: string): boolean
  people(): string[] // the names of the people of this Tucano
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
