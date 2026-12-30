// ElevenLabs as the voice of the calls, over plain HTTPS with the server's own key (ELEVENLABS_API_KEY).
// One generic "attendant" is made there for this Tucano; at each call it gets the agent's prompt, first
// sentence, language and voice as overrides, over the signed address the link program connects to.
// The key, the signed address and the service's answers are never logged or returned.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { L } from '../../shared/lang'
import { UserError } from '../../shared/errors'

const API = 'https://api.elevenlabs.io/v1/convai'
const NAME = 'Tucano · atendente'
const VERSION = 7 // bumped when the attendant's configuration below changes: it is then made again
const TIMEOUT_MS = 20_000
const SIGNED_URL_TIMEOUT_MS = 4_000
export const RETENTION_DAYS = 30
// What a person says just to show they are listening: it must not cut the agent's sentence. Said while the agent
// is quiet, it is an answer like any other. Only sounds: words like "isso", "certo" or "ok" often start a correction,
// and with them here the agent talked over it.
const LISTENING = ['aham', 'uhum', 'hum', 'hm', 'uh huh', 'mm hmm']

export const voiceKey = (): string | undefined => process.env['ELEVENLABS_API_KEY']?.trim() || undefined

export class Gone extends Error {}

export interface Said {
  seconds: number
  summary?: string
  done: boolean // the service finished with this conversation: what it has is all there will be
}

const text = (description: string): { type: 'string'; description: string } => ({ type: 'string', description })

// What the attendant can do during a call, answered by the core, which decides what each caller may (serve.ts).
const tools = (): Record<string, unknown>[] => {
  // `speak`: a short sentence comes before a lookup, so the line is never silent while it runs.
  const client = (name: string, description: string, speak: boolean, props?: Record<string, unknown>, more?: Record<string, unknown>): Record<string, unknown> => ({
    type: 'client',
    name,
    description,
    expects_response: true,
    response_timeout_secs: 15,
    tool_error_handling_mode: 'passthrough', // why it failed: the service keeps that from the voice otherwise
    pre_tool_speech: speak ? 'force' : 'auto',
    ...(props ? { parameters: { type: 'object', required: Object.keys(props), properties: props } } : {}),
    ...more
  })
  return [
    client('consultar_wiki', "Searches the team's knowledge base. Use it before answering any question about products, prices, rules or how something works. Summarise in your own words; do not read it out.", true, { pergunta: text('What to look for, in a few words.') }),
    client('ver_conversa', "Shows this person's recent WhatsApp messages. Use it when they refer to something already discussed that is not in the messages you were given. Summarise in your own words; do not read it out.", true),
    client('consultar_dados', "Looks something up in the team's systems (read only). Only with a name from the list of lookups in your instructions; with no list there, never call it. Say the answer in your own words, in one or two sentences; do not read it out. Say only what the answer itself contains: if a name, number, date or status is not written in it, you do not know it.", true, {
      consulta: text('The name of the lookup, exactly as in the list.'),
      dados: text('Its fields as a JSON object, like {"action":"listar","mes":12}. Fields marked * are required. {} for none.')
    }),
    client('pesquisar_internet', 'Searches the internet for something public or current: a rate, opening hours, the weather, news. Only when your instructions say you may. Never for products, prices, rules or accounts of the team itself. Say the answer in your own words, in one or two sentences.', true, { pergunta: text('What to search for, in a few words. Never a name, phone, e-mail, document or anything else about the person or a client.') }),
    client('preparar_mudanca', 'Prepares ONE change in the account of the person who is calling, only with a name from the list of changes in your instructions; with no list there, never call it. Nothing is changed yet: afterwards say out loud exactly what will change and ask if you may go ahead.', true, {
      mudanca: text('The name of the change, exactly as in the list.'),
      dados: text('Its fields as a JSON object. Fields marked * are required. Ids come from a lookup, never from memory.'),
      resumo: text('In one plain sentence, exactly what will change, with names and values, in the language of the call.')
    }),
    client('confirmar_mudanca', 'Runs the change you prepared. Only after the person heard what will change and clearly said yes. If they said no or changed anything, do not call it.', true),
    client('pedir_ajuda', "Asks yourself, with all your tools, to work on something the lists in your instructions can't solve, while you keep talking. It may take up to two minutes: say you are checking and go on with the conversation. Only when your instructions say you may.", true, { pedido: text('Everything needed to solve it: what the person wants, what happened, what was already tried.') }, { execution_mode: 'async', response_timeout_secs: 120 }),
    client('anotar_recado', 'Writes down, in one clear sentence, each thing you promised or the person asked for, so it is done after the call. Call it once for each.', false, { texto: text('What was agreed.') })
  ]
}

// The attendant itself. Portuguese is its first language with the model that speaks it, English an added one:
// each call picks one by override.
export const attendantConfig = (toolIds: string[]): Record<string, unknown> => ({
  name: NAME,
  tags: ['tucano'],
  conversation_config: {
    agent: {
      language: 'pt',
      first_message: 'Olá.',
      max_conversation_duration_message: 'O nosso tempo de ligação acabou, mas eu continuo com você por mensagem, tá? Até já!',
      prompt: {
        prompt: 'This call could not be prepared. Apologise politely and end the call.',
        tool_ids: toolIds,
        built_in_tools: { end_call: { type: 'system', name: 'end_call', description: '', params: { system_tool_type: 'end_call' } } }
      }
    },
    tts: { model_id: 'eleven_v4_turbo', expressive_mode: true, agent_output_audio_format: 'pcm_16000' },
    turn: { interruption_ignore_terms: LISTENING },
    asr: { user_input_audio_format: 'pcm_16000' },
    conversation: { max_duration_seconds: 300, client_events: ['conversation_initiation_metadata', 'ping', 'audio', 'interruption', 'user_transcript', 'agent_response', 'agent_response_correction', 'client_tool_call'] },
    language_presets: { en: { overrides: { agent: { max_conversation_duration_message: "That's all the time we have on this call, but I'll carry on by message. Talk soon!" } } } }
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

// The first message of the conversation: what this call overrides.
export const initData = (p: { prompt: string; firstMessage: string; language: 'pt' | 'en'; voiceId?: string; maxSeconds: number }): Record<string, unknown> => ({
  type: 'conversation_initiation_client_data',
  conversation_config_override: {
    agent: { prompt: { prompt: p.prompt }, first_message: p.firstMessage, language: p.language },
    ...(p.voiceId ? { tts: { voice_id: p.voiceId } } : {}),
    conversation: { max_duration_seconds: p.maxSeconds }
  }
})

// One request to the service, also for the meetings' attendant (src/core/meetings/voice.ts). Its errors never quote
// the key or what the service answered; a 404 comes as `Gone`.
export async function askElevenLabs(fetcher: typeof fetch, method: string, path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<Record<string, unknown>> {
  const key = voiceKey()
  if (!key) throw new UserError(L('core.calls.noKey'))
  let res: Response
  try {
    res = await fetcher(`${API}${path}`, { method, headers: { 'xi-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeout) })
  } catch {
    throw new UserError(L('core.calls.voiceUnreachable'))
  }
  if (res.status === 404) throw new Gone('not found')
  if (!res.ok) {
    console.error('[calls]', `ElevenLabs answered ${res.status} to ${method} ${path.split('?')[0]!.replace(/\/[^/]*_[^/]*$/, '/…')}`)
    throw new UserError(L(res.status === 401 || res.status === 403 ? 'core.calls.voiceKeyRefused' : 'core.calls.voiceRefused'))
  }
  return (await res.json().catch(() => ({}))) as Record<string, unknown>
}

export class ElevenLabs {
  private made?: { agentId: string; toolIds: string[]; version: number }
  private preparing?: Promise<string>

  constructor(
    private dir: string,
    private fetcher: typeof fetch = fetch
  ) {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as { agentId?: unknown; toolIds?: unknown; version?: unknown }
      if (typeof v.agentId === 'string') this.made = { agentId: v.agentId, toolIds: Array.isArray(v.toolIds) ? v.toolIds.filter((x): x is string => typeof x === 'string') : [], version: Number(v.version) || 0 }
    } catch {
      // none yet
    }
  }

  private get file(): string {
    return join(this.dir, 'call-attendant.json')
  }

  // An attendant of an older shape still answers calls until the new one is made: a failed update never leaves
  // the calls unanswered.
  get ready(): boolean {
    return !!this.made
  }

  get current(): boolean {
    return this.made?.version === VERSION
  }

  private request(method: string, path: string, body?: unknown, timeout = TIMEOUT_MS): Promise<Record<string, unknown>> {
    return askElevenLabs(this.fetcher, method, path, body, timeout)
  }

  // The attendant, made on first use and again when it is gone or of an older shape. One at a time.
  ensure(): Promise<string> {
    return (this.preparing ??= this.make().finally(() => (this.preparing = undefined)))
  }

  private async make(): Promise<string> {
    const known = this.made
    if (known && known.version === VERSION) {
      try {
        await this.request('GET', `/agents/${encodeURIComponent(known.agentId)}`)
        return known.agentId
      } catch (e) {
        if (!(e instanceof Gone)) throw e
      }
    }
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
      return agentId
    } catch (e) {
      if (e instanceof Gone) throw new UserError(L('core.calls.voiceRefused'))
      throw e
    }
  }

  // The one-time address a call's sound goes to. A lost attendant is made again for the next call.
  async signedUrl(): Promise<string> {
    const id = this.made?.agentId ?? (await this.ensure())
    try {
      const url = (await this.request('GET', `/conversation/get-signed-url?agent_id=${encodeURIComponent(id)}`, undefined, SIGNED_URL_TIMEOUT_MS))['signed_url']
      if (typeof url !== 'string' || !url.startsWith('wss://')) throw new UserError(L('core.calls.voiceRefused'))
      return url
    } catch (e) {
      if (!(e instanceof Gone)) throw e
      void this.ensure().catch(() => undefined)
      throw new UserError(L('core.calls.voiceRefused'))
    }
  }

  // What the service says of an ended conversation; undefined when it can't be asked now.
  async result(conversationId: string): Promise<Said | undefined> {
    let v: Record<string, unknown>
    try {
      v = await this.request('GET', `/conversations/${encodeURIComponent(conversationId)}`)
    } catch {
      return undefined
    }
    const status = v['status']
    const summary = (v['analysis'] as { transcript_summary?: unknown } | null | undefined)?.transcript_summary
    const seconds = Number((v['metadata'] as { call_duration_secs?: unknown } | undefined)?.call_duration_secs)
    return { seconds: Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0, done: status === 'done' || status === 'failed', ...(typeof summary === 'string' && summary.trim() ? { summary: summary.trim() } : {}) }
  }
}
