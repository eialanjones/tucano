// Each agent's voice (src/shared/agent-voice.ts): kept in a small file of its own, and the voices to pick
// from, asked to the ElevenLabs connector the person already connected (never an API key).
// The voices chosen before lived in whatsapp.db (the calls' table): they are copied once, the first time.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { VOICE_PROVIDERS, type VoiceChoice, type VoiceOption } from '../shared/agent-voice'

const TIMEOUT_MS = 30_000
const VOICES_MAX = 30

export interface AgentVoicesDeps {
  dataDir: string
  // The connected ElevenLabs connector, if any, and a call to one of its tools (the MCP result as is).
  connector: () => { id: string; connected: boolean } | undefined
  call: (connectorId: string, name: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; content?: unknown }>
}

const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

// The first of these fields that holds text.
const pick = (o: unknown, ...keys: string[]): string => {
  const r = rec(o)
  for (const k of keys) {
    const v = r?.[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

// The tool's answer: the first text block, as JSON when it is.
function value(r: { isError?: boolean; content?: unknown }): unknown {
  const texts = (Array.isArray(r.content) ? (r.content as { type?: unknown; text?: unknown }[]) : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string)
  if (r.isError) throw new UserError(texts.join(' ').trim().slice(0, 160) || L('O ElevenLabs recusou o pedido.', 'ElevenLabs refused the request.'))
  try {
    return JSON.parse(texts[0] ?? '')
  } catch {
    return texts[0] ?? ''
  }
}

// "feminina · calma": what a person can use to tell the voices apart.
function describe(o: Record<string, unknown>): string {
  const labels = rec(o['labels'])
  const gender = pick(labels, 'gender')
  const parts = [gender === 'female' ? L('feminina', 'female') : gender === 'male' ? L('masculina', 'male') : gender, pick(labels, 'descriptive', 'descriptives', 'age', 'accent')].filter(Boolean)
  return parts.length ? parts.join(' · ') : pick(o, 'description').slice(0, 80)
}

export function parseVoices(v: unknown): VoiceOption[] {
  const r = rec(v)
  const list = Array.isArray(v) ? v : r ? ((['voices', 'items', 'results', 'data'].map((k) => r[k]).find(Array.isArray) ?? Object.values(r).find(Array.isArray)) as unknown[] | undefined) : undefined
  const out: VoiceOption[] = []
  for (const o of list ?? []) {
    const x = rec(o)
    if (!x) continue
    const voiceId = pick(x, 'voice_id', 'voiceId', 'id')
    const name = pick(x, 'name')
    if (!voiceId || !name) continue
    const preview = pick(x, 'preview_url', 'previewUrl', 'preview')
    const description = describe(x)
    out.push({ voiceId, name, ...(description ? { description } : {}), ...(preview.startsWith('https://') ? { preview } : {}) })
    if (out.length >= VOICES_MAX) break
  }
  return out
}

export class AgentVoices {
  private db: DatabaseSync

  constructor(private deps: AgentVoicesDeps) {
    this.db = new DatabaseSync(join(deps.dataDir, 'agent-voices.db'))
    this.db.exec('CREATE TABLE IF NOT EXISTS voices (agent_id TEXT PRIMARY KEY, provider TEXT NOT NULL, voice_id TEXT NOT NULL, name TEXT NOT NULL)')
    this.copyOld()
  }

  // Once: the voices chosen when they lived with the calls, in whatsapp.db. A file without that table is fine.
  private copyOld(): void {
    const old = join(this.deps.dataDir, 'whatsapp.db')
    const empty = (this.db.prepare('SELECT COUNT(*) AS n FROM voices').get() as { n: number }).n === 0
    if (!empty || !existsSync(old)) return
    try {
      const src = new DatabaseSync(old, { readOnly: true })
      try {
        const rows = src.prepare("SELECT agent_id, provider, voice_id, name FROM voices WHERE provider = 'elevenlabs'").all() as { agent_id: string; provider: string; voice_id: string; name: string }[]
        const put = this.db.prepare('INSERT OR IGNORE INTO voices (agent_id, provider, voice_id, name) VALUES (?, ?, ?, ?)')
        for (const r of rows) put.run(r.agent_id, r.provider, r.voice_id, r.name)
      } finally {
        src.close()
      }
    } catch {
      // no voices table there: nothing to copy
    }
  }

  voice(agentId: string): VoiceChoice | undefined {
    try {
      const r = this.db.prepare('SELECT provider, voice_id, name FROM voices WHERE agent_id = ?').get(agentId) as { provider: string; voice_id: string; name: string } | undefined
      return r && r.provider === 'elevenlabs' ? { provider: 'elevenlabs', voiceId: r.voice_id, name: r.name } : undefined
    } catch {
      return undefined
    }
  }

  setVoice(agentId: string, v: VoiceChoice | null): void {
    if (v === null) {
      this.db.prepare('DELETE FROM voices WHERE agent_id = ?').run(agentId)
      return
    }
    const ok = v && typeof v === 'object' && Object.hasOwn(VOICE_PROVIDERS, v.provider) && typeof v.voiceId === 'string' && /^[\w-]{1,100}$/.test(v.voiceId) && typeof v.name === 'string' && v.name.trim() && v.name.length <= 120
    if (!ok) throw new UserError(L('Essa voz não é válida. Escolha uma da lista.', "That voice isn't valid. Pick one from the list."))
    this.db.prepare('INSERT OR REPLACE INTO voices (agent_id, provider, voice_id, name) VALUES (?, ?, ?, ?)').run(agentId, v.provider, v.voiceId, v.name.trim())
  }

  // The voices of the connected ElevenLabs, searched by name.
  async voices(q?: string): Promise<VoiceOption[]> {
    const c = this.deps.connector()
    if (!c?.connected) throw new UserError(L('O ElevenLabs não está conectado. Conecte-o na loja de conectores.', 'ElevenLabs is not connected. Connect it in the connector store.'))
    const search = q?.trim().slice(0, 60)
    let timer: NodeJS.Timeout | undefined
    try {
      const r = await Promise.race([
        this.deps.call(c.id, 'creative_list_voices', search ? { search } : {}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new UserError(L('O ElevenLabs demorou demais para responder. Tente de novo.', 'ElevenLabs took too long to answer. Try again.'))), TIMEOUT_MS)
          timer.unref()
        })
      ])
      return parseVoices(value(r))
    } finally {
      clearTimeout(timer)
    }
  }
}
