// The voice of the meetings: an attendant of its own at ElevenLabs ("Tucano · reunião"), made once and given at each
// opening the agent's prompt, first sentence, language and voice. It is told it is in a room of several people: it
// waits, and may say nothing at all (skip_turn).
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { L } from '../../shared/lang'
import { UserError } from '../../shared/errors'
import { HELP_WAIT_MS, MEET_HELP_TOOL, TOOL_WAIT_MS } from '../../shared/meet-bridge'
import { askElevenLabs, Gone, RETENTION_DAYS } from '../calls/elevenlabs'
import { MEET_CONFIRM_TOOL } from './tools'

const NAME = 'Tucano · reunião'
const VERSION = 2 // bumped when the configuration below changes: it is then made again
const SIGNED_URL_TIMEOUT_MS = 4_000
const ADDRESS_MS = 10 * 60_000 // it lives 15, and is used once
const ADDRESS_AGAIN_MS = 30_000
export const VOICE_SESSION_MAX_S = 1800
const LISTENING = ['aham', 'uhum', 'hum', 'hm', 'uh huh', 'mm hmm']

const text = (description: string): { type: 'string'; description: string } => ({ type: 'string', description })

const tools = (): Record<string, unknown>[] => {
  const client = (name: string, description: string, props: Record<string, unknown>, waitMs = TOOL_WAIT_MS, more?: Record<string, unknown>): Record<string, unknown> => ({
    type: 'client',
    name,
    description,
    expects_response: true,
    response_timeout_secs: waitMs / 1000,
    tool_error_handling_mode: 'passthrough',
    pre_tool_speech: 'auto',
    ...(Object.keys(props).length ? { parameters: { type: 'object', required: Object.keys(props).filter((k) => k !== 'resposta'), properties: props } } : {}),
    ...more
  })
  return [
    client('consultar_wiki', "Searches the team's knowledge base. Only when your instructions say you may. Summarise in your own words; do not read it out.", { pergunta: text('What to look for, in a few words.') }),
    client('consultar_dados', "Looks something up in the team's systems (read only). Only with a name from the list of lookups in your instructions; with no list there, never call it. Say only what the answer contains.", {
      consulta: text('The name of the lookup, exactly as in the list.'),
      dados: text('Its fields as a JSON object. Fields marked * are required. {} for none.')
    }),
    client('pesquisar_internet', 'Searches the internet for something public or current. Only when your instructions say you may. Never for matters of the team itself.', { pergunta: text('What to search for, in a few words. Never a name, document or anything private.') }),
    client(MEET_HELP_TOOL, 'Does it or finds it out, with all your tools and the other agents, while the meeting goes on: anything a person of the team asks you to do, change, send, check or ask another agent. Call it at once, never put it off to after the meeting. The answer may come later: you are then told and say it. Never for passwords or keys.', { pedido: text('What the person asked, with everything needed to do it.'), resposta: { type: 'boolean', description: 'true when this is the person answering a question you just passed on from an earlier request.' } }, HELP_WAIT_MS, { execution_mode: 'async' }),
    client(MEET_CONFIRM_TOOL, 'Call it right after someone answers yes or no to a confirmation a system notice asked you to get. It checks by itself what was said and by whom: never decide it yourself.', {}),
    client('anotar', 'Writes down, in one clear sentence, a promise, a decision or something explicitly to be kept for later. Never instead of doing what a person of the team asks now: that is pedir_ajuda.', { texto: text('What was agreed.') }),
    client('enviar_no_chat', "Sends a short message to everyone in the meeting's chat: links, codes, numbers or a list that shouldn't be read aloud.", { texto: text('The message, as people will read it.') })
  ]
}

const attendantConfig = (toolIds: string[]): Record<string, unknown> => ({
  name: NAME,
  tags: ['tucano'],
  conversation_config: {
    agent: {
      language: 'pt',
      first_message: '',
      prompt: {
        prompt: 'This meeting could not be prepared. Say nothing: always call skip_turn.',
        tool_ids: toolIds,
        built_in_tools: { skip_turn: { type: 'system', name: 'skip_turn', description: '', params: { system_tool_type: 'skip_turn' } } }
      }
    },
    tts: { model_id: 'eleven_v4_turbo', expressive_mode: true, agent_output_audio_format: 'pcm_16000' },
    // Patient, and as long as the service allows before it takes a turn on a silence: people talk among themselves.
    turn: { turn_eagerness: 'patient', turn_timeout: 30, initial_wait_time: 30, interruption_ignore_terms: LISTENING },
    asr: { user_input_audio_format: 'pcm_16000' },
    conversation: { max_duration_seconds: VOICE_SESSION_MAX_S, client_events: ['conversation_initiation_metadata', 'ping', 'audio', 'interruption', 'user_transcript', 'agent_response', 'agent_response_correction', 'client_tool_call'] },
    language_presets: { en: { overrides: {} } }
  },
  platform_settings: {
    summary_language: 'pt',
    auth: { enable_auth: true },
    overrides: {
      conversation_config_override: {
        agent: { prompt: { prompt: true }, first_message: true, language: true },
        tts: { voice_id: true },
        conversation: { max_duration_seconds: true }
      }
    },
    privacy: { retention_days: RETENTION_DAYS }
  }
})

export class MeetVoice {
  private made?: { agentId: string; toolIds: string[]; version: number }
  private preparing?: Promise<string>
  private next?: { url: string; at: number } // an address asked for ahead
  private asking?: Promise<void>
  private failedAt = 0

  constructor(private dir: string) {}

  private get file(): string {
    return join(this.dir, 'meet-attendant.json')
  }

  private request(method: string, path: string, body?: unknown, timeout?: number): Promise<Record<string, unknown>> {
    return askElevenLabs(fetch, method, path, body, timeout)
  }

  // Made on first use and again when it is gone or of an older shape. One at a time.
  ensure(): Promise<string> {
    return (this.preparing ??= this.make().finally(() => (this.preparing = undefined)))
  }

  private async make(): Promise<string> {
    if (!this.made)
      try {
        this.made = JSON.parse(readFileSync(this.file, 'utf8')) as { agentId: string; toolIds: string[]; version: number }
      } catch {
        // none yet
      }
    if (this.made?.version === VERSION) {
      try {
        await this.request('GET', `/agents/${encodeURIComponent(this.made.agentId)}`)
        return this.made.agentId
      } catch (e) {
        if (!(e instanceof Gone)) throw e
      }
    }
    const old = this.made
    try {
      const toolIds: string[] = []
      for (const tool_config of tools()) {
        const id = (await this.request('POST', '/tools', { tool_config }))['id']
        if (typeof id !== 'string') throw new UserError(L('core.calls.voiceRefused'))
        toolIds.push(id)
      }
      const agentId = (await this.request('POST', '/agents/create', attendantConfig(toolIds)))['agent_id']
      if (typeof agentId !== 'string') throw new UserError(L('core.calls.voiceRefused'))
      this.made = { agentId, toolIds, version: VERSION }
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.made), { mode: 0o600 })
      renameSync(`${this.file}.tmp`, this.file)
      this.next = undefined
      if (old) void this.remove(old)
      return agentId
    } catch (e) {
      if (e instanceof Gone) throw new UserError(L('core.calls.voiceRefused'))
      throw e
    }
  }

  // The one replaced leaves nothing behind at the service, when it can.
  private async remove(old: { agentId: string; toolIds: string[] }): Promise<void> {
    const paths = [`/agents/${encodeURIComponent(old.agentId)}`, ...(old.toolIds ?? []).map((id) => `/tools/${encodeURIComponent(id)}`)]
    for (const path of paths) await this.request('DELETE', path).catch(() => undefined)
  }

  // Asked for ahead, so that a call for the agent doesn't wait for it.
  prefetch(): void {
    const now = Date.now()
    if (this.asking || (this.next && now - this.next.at < ADDRESS_MS) || now - this.failedAt < ADDRESS_AGAIN_MS) return
    this.asking = this.address()
      .then((url) => void (this.next = { url, at: Date.now() }))
      .catch(() => void (this.failedAt = Date.now()))
      .finally(() => (this.asking = undefined))
  }

  // The one-time address a voice's sound goes to.
  async signedUrl(): Promise<string> {
    await this.asking
    const ready = this.next
    this.next = undefined
    const url = ready && Date.now() - ready.at < ADDRESS_MS ? ready.url : await this.address()
    this.prefetch()
    return url
  }

  private async address(): Promise<string> {
    const id = this.made?.version === VERSION ? this.made.agentId : await this.ensure()
    try {
      const url = (await this.request('GET', `/conversation/get-signed-url?agent_id=${encodeURIComponent(id)}`, undefined, SIGNED_URL_TIMEOUT_MS))['signed_url']
      if (typeof url !== 'string' || !url.startsWith('wss://')) throw new UserError(L('core.calls.voiceRefused'))
      return url
    } catch (e) {
      if (!(e instanceof Gone)) throw e
      this.made = undefined
      void this.ensure().catch(() => undefined)
      throw new UserError(L('core.calls.voiceRefused'))
    }
  }
}
