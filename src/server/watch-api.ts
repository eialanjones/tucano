// The Apple Watch app's door: /api/watch/*, for a person signed in (the watch's own key as the
// `tucano=` cookie, or any other way in). Each call is one short-lived line to the core, as that
// person (the same port a browser tab opens): the core answers with the same permissions the
// person has in the app (canDecide, access policy). Wire shapes: src/shared/watch.ts.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AttentionPrefs, Channel, DeviceAttention, NoticeType } from '../shared/attention'
import type { WatchAnswerResult, WatchDecideResult, WatchPrefs, WatchReply, WatchReplyPage, WatchSkillBody, WatchSkillDecideResult, WatchSkillUndoResult, WatchSpeech, WatchState, WatchUsage } from '../shared/watch'
import { BASE_HEADERS, body, sameOrigin } from './guard'
import type { Who } from './people'
import { addressee, parseTarget, type VoiceTarget } from './watch-route'
import { cachedSpeech, SPEECH_PARTS_PER_HOUR, SPEECH_PARTS_PER_MINUTE, speak } from './watch-speech'

const CORE_MS = 15_000
const MAX_AUDIO = 2 * 1024 * 1024 // a clip of up to 30 s of 16 kHz mono speech is ~1 MB
const OPENAI_MS = 6_000
const OPENAI_MODEL = 'gpt-4o-mini-transcribe'
const CLIPS_PER_MINUTE = 20
// A reply's id, or the daily summary's (`digest:<noticeId>`), read like a reply.
const REPLY_ID = '(?:digest(?::|%3[Aa]))?[\\w-]{1,100}'
const REPLY_ID_RE = new RegExp(`^${REPLY_ID}$`)
// The colon may come encoded in a path.
const replyId = (raw: string): string => raw.replace(/^digest%3a/i, 'digest:')
const MUTE_KINDS = new Set(['agent', 'conversation', 'type'])
const MUTE_FOR = new Set(['1h', 'tomorrow', 'forever'])

// A port of the core, as src/server/index.ts makes them (Electron's MessagePortMain, as far as the core uses it).
export interface CorePort {
  emit(event: string, ...args: unknown[]): boolean
  on(event: 'close', listener: () => void): unknown
  close(): void
}

export interface WatchDeps {
  makePort(onMessage: (msg: unknown) => void): CorePort
  toCore(data: unknown, port: CorePort): boolean
  openAiKey(): string | undefined
  elevenLabsKey(): string | undefined
  now?: () => number
}

// userFacing: the core's own words for the person (a UserError there), not a bug's text.
type CoreAnswer<T> = { ok: true; result: T } | { ok: false; error: string; closed?: true; userFacing?: true }

const json = (res: ServerResponse, status: number, value: unknown): void =>
  void res.writeHead(status, { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(value))

// The raw bytes of a request (a clip of speech), up to `max`; undefined past it.
function bytes(req: IncomingMessage, max: number): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (c: Buffer) => {
      if (over) return
      size += c.length
      if (size > max) {
        // Stop reading and let the caller answer 413; the connection is closed once that is sent.
        over = true
        req.unpipe?.()
        req.pause()
        resolve(undefined)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => !over && resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(undefined))
  })
}

export function createWatchApi(deps: WatchDeps): (req: IncomingMessage, res: ServerResponse, url: URL, who: Who, device: string | undefined) => void {
  let seq = 0
  const clips = new Map<string, number[]>() // who sent a clip lately, so a stuck watch can't run up the transcription bill
  const spokenMinute = new Map<string, number[]>() // who asked for speech lately, so a stuck watch can't run up the voice bill
  const spokenHour = new Map<string, number[]>()
  const now = deps.now ?? Date.now

  // One call to the core as this person: a line opened for it, closed after the answer (or the wait).
  function call<T>(who: Who, device: string | undefined, method: string, params: unknown = {}): Promise<CoreAnswer<T>> {
    const id = ++seq
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (a: CoreAnswer<T>): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        port.close()
        resolve(a)
      }
      const port = deps.makePort((msg) => {
        // Events for the person's pages come down this line too: only the answer to this call counts.
        const m = msg as { id?: unknown; result?: unknown; error?: unknown; userFacing?: unknown } | null
        if (!m || typeof m !== 'object' || m.id !== id) return
        finish(typeof m.error === 'string' ? { ok: false, error: m.error, ...(m.userFacing === true ? { userFacing: true as const } : {}) } : { ok: true, result: m.result as T })
      })
      // The core closes it when the person was removed or the key signed out: nothing to answer then.
      port.on('close', () => finish({ ok: false, error: 'closed', closed: true }))
      timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), CORE_MS)
      deps.toCore(who.owner ? null : { person: who.person, ...(device ? { device } : {}) }, port)
      if (!settled) port.emit('message', { data: { id, method, params } })
    })
  }

  // The core said no: signed out (401), too slow (504), its words for the person (400), or else a failure (500) whose text stays in the log.
  const failed = (res: ServerResponse, a: { error: string; closed?: true; userFacing?: true }): void => {
    if (a.closed) return void res.writeHead(401, BASE_HEADERS).end()
    if (a.error === 'timeout') return json(res, 504, { error: 'timeout' })
    if (a.userFacing) return json(res, 400, { error: a.error })
    console.error('[watch] core', a.error)
    json(res, 500, { error: 'failed' })
  }

  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown> | undefined> => {
    try {
      const v = JSON.parse(await body(req, 32 * 1024)) as unknown
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
    } catch {
      return undefined
    }
  }

  // Counts a call for `key` in the window; past `max` it refuses. Keys whose window has passed are dropped when the map grows past 500.
  const limited = (map: Map<string, number[]>, key: string, max: number, windowMs = 60_000): boolean => {
    const t = now()
    if (map.size > 500) for (const [k, ts] of map) if (ts.every((x) => t - x >= windowMs)) map.delete(k)
    const recent = (map.get(key) ?? []).filter((x) => t - x < windowMs)
    if (recent.length >= max) {
      map.set(key, recent)
      return true
    }
    map.set(key, [...recent, t])
    return false
  }
  const tooMany = (key: string): boolean => limited(clips, key, CLIPS_PER_MINUTE)

  // The person's notification settings as the watch reads them: theirs, this watch's own override, and how many
  // notices of each kind reached them this week (switched-off ones left out).
  async function watchPrefs(who: Who, device: string | undefined): Promise<CoreAnswer<WatchPrefs>> {
    const p = await call<{ prefs: AttentionPrefs; devices: { id: string; override?: DeviceAttention }[]; available: Record<Channel, boolean> }>(who, device, 'attentionPrefs')
    if (!p.ok) return p
    const st = await call<{ byType: Partial<Record<NoticeType, { call: number; quiet: number; off: number }>> }>(who, device, 'noticeStats')
    const weekCounts: Partial<Record<NoticeType, number>> = {}
    if (st.ok) for (const [t, c] of Object.entries(st.result.byType)) if (c && c.call + c.quiet > 0) weekCounts[t as NoticeType] = c.call + c.quiet
    const mine = device ? p.result.devices.find((d) => d.id === device)?.override : undefined
    return { ok: true, result: { prefs: p.result.prefs, ...(mine ? { device: mine } : {}), ...(st.ok ? { weekCounts } : {}) } }
  }

  // The core's answer to a read of a reply or a skill, or its error mapped: 404 gone, 403 forbidden.
  const answer = <T extends object>(res: ServerResponse, a: CoreAnswer<T | { error: 'gone' | 'forbidden' } | null>, ok: (r: T) => unknown): void => {
    if (!a.ok) return failed(res, a)
    const r = a.result
    if (r === null) return json(res, 404, { error: 'gone' })
    if (typeof r === 'object' && 'error' in r) return json(res, r.error === 'forbidden' ? 403 : 404, { error: r.error })
    json(res, 200, ok(r as T))
  }

  // The speech of a part of a reply (or of a sample line): what to say comes from the core, which checks who may hear it.
  async function speech(res: ServerResponse, who: Who, device: string | undefined, method: 'watchSpeech' | 'watchSpeechSample' | 'watchSpeechBrief', params: unknown, tag?: string): Promise<void> {
    const key = deps.elevenLabsKey()
    if (!key) return void json(res, 503, { error: 'voice' })
    const a = await call<WatchSpeech | null>(who, device, method, params)
    if (!a.ok) return failed(res, a)
    if (!a.result) return void json(res, 404, { error: 'gone' })
    const sendMp3 = (mp3: Buffer): void => void res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'audio/mpeg', 'content-length': mp3.length, 'cache-control': 'private, max-age=600' }).end(mp3)
    const cached = cachedSpeech(a.result.text, a.result.voiceId, tag) // a repeat is free: no voice bill, no rate limit
    if (cached) return sendMp3(cached)
    const k = device ?? who.person ?? 'owner'
    if (limited(spokenMinute, k, SPEECH_PARTS_PER_MINUTE) || limited(spokenHour, k, SPEECH_PARTS_PER_HOUR, 3_600_000)) return void res.writeHead(429, { ...BASE_HEADERS, 'retry-after': '20' }).end()
    const mp3 = await speak(key, a.result.text, a.result.voiceId, tag)
    if (!mp3) return void json(res, 502, { error: 'voice' })
    sendMp3(mp3)
  }

  // OpenAI's transcription of the clip, or undefined (no key, slow, refused): the caller falls back to this machine.
  async function openai(wav: Buffer): Promise<string | undefined> {
    const key = deps.openAiKey()
    if (!key) return undefined
    try {
      const form = new FormData()
      form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'clip.wav')
      form.set('model', OPENAI_MODEL)
      form.set('language', 'pt')
      form.set('response_format', 'json')
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(OPENAI_MS) })
      if (!r.ok) return void console.error('[watch] openai', r.status)
      const text = ((await r.json()) as { text?: unknown }).text
      return typeof text === 'string' ? text.trim() : undefined
    } catch (e) {
      console.error('[watch] openai', e instanceof Error ? e.name : 'failed') // never the key, never the audio
      return undefined
    }
  }

  async function hear(req: IncomingMessage, res: ServerResponse, who: Who, device: string | undefined, target: VoiceTarget): Promise<void> {
    if (tooMany(device ?? who.person ?? 'owner')) {
      req.resume()
      return void res.writeHead(429, { ...BASE_HEADERS, 'retry-after': '30' }).end()
    }
    const wav = await bytes(req, MAX_AUDIO)
    if (!wav) {
      res.writeHead(413, BASE_HEADERS).end()
      res.on('finish', () => req.destroy()) // the answer is out: now the rest of the clip can go
      return
    }
    if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF') return void json(res, 400, { error: 'not a wav' })
    let engine: 'openai' | 'local' = 'openai'
    let text = await openai(wav)
    if (text === undefined) {
      engine = 'local'
      const local = await call<{ text: string }>(who, device, 'watchHear', { audio: wav.toString('base64') })
      if (!local.ok) return failed(res, local)
      text = local.result.text.trim()
    }
    // Who it is for: the agent named at the start (always first), else what the watch's setting says, among the agents this person sees.
    const state = await call<WatchState>(who, device, 'watchState')
    const named = state.ok ? addressee(text, state.result.agents) : { agentId: null, rest: text }
    let to: { agentId: string | null; rest: string; by: 'name' | 'router' | 'choice' | 'tuca'; via?: string; missing?: true } = { ...named, by: named.agentId ? 'name' : 'tuca' }
    if (!named.agentId && target.kind === 'agent') {
      if (state.ok && state.result.agents.some((a) => a.id === target.id)) to = { agentId: target.id, rest: text, by: 'choice' }
      // Missing only when the list was read and the agent is not in it; if the state call failed, the Tuca answers.
      else to = { agentId: null, rest: text, by: 'tuca', ...(state.ok ? { missing: true as const } : {}) }
    } else if (!named.agentId && target.kind === 'auto' && state.ok) {
      const picked = await call<{ agentId: string | null; via?: string }>(who, device, 'watchRoute', { text })
      if (picked.ok && picked.result.agentId) to = { agentId: picked.result.agentId, rest: text, by: 'router', ...(picked.result.via ? { via: picked.result.via } : {}) }
    }
    json(res, 200, { text, to, engine })
  }

  return (req, res, url, who, device) => {
    const run = (p: Promise<void>): void =>
      void p.catch((e: unknown) => {
        console.error('[watch]', req.method, e instanceof Error ? e.message : 'failed')
        if (!res.headersSent) res.writeHead(500, BASE_HEADERS).end()
      })
    // A page of another site must not act with the watch's cookie (the watch itself sends no Origin).
    if (!sameOrigin(req)) return void res.writeHead(403, BASE_HEADERS).end()
    const path = url.pathname.slice('/api/watch/'.length)
    const post = req.method === 'POST'

    if (path === 'state') {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      return run(call<WatchState>(who, device, 'watchState').then((a) => (a.ok ? json(res, 200, { ...a.result, me: { ...a.result.me, voice: !!deps.elevenLabsKey() } }) : failed(res, a))))
    }
    if (path === 'usage') {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      const raw = url.searchParams.get('tz') ?? ''
      const tz = Number(raw)
      if (!/^-?\d{1,3}$/.test(raw) || tz < -840 || tz > 840) return void json(res, 400, { error: 'bad request' })
      return run(call<WatchUsage>(who, device, 'watchUsage', { tz }).then((a) => (a.ok ? json(res, 200, a.result) : failed(res, a))))
    }
    if (path === 'hear') {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(hear(req, res, who, device, parseTarget(url.searchParams.get('to'))))
    }
    if (path === 'replies') {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      const before = url.searchParams.get('before')
      const agent = url.searchParams.get('agent')
      if ((before !== null && !/^\d{1,15}$/.test(before)) || (agent !== null && !/^[\w-]{1,100}$/.test(agent))) return void json(res, 400, { error: 'bad request' })
      return run(call<WatchReplyPage>(who, device, 'watchReplies', { ...(before !== null ? { before: Number(before) } : {}), ...(agent !== null ? { agentId: agent } : {}) }).then((a) => (a.ok ? json(res, 200, a.result) : failed(res, a))))
    }
    if (path === 'replies/read') {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          // An empty body means all of them; { upTo } only the ones up to that time.
          const b = (await readJson(req)) ?? {}
          const upTo = b['upTo']
          if (upTo !== undefined && (typeof upTo !== 'number' || !Number.isFinite(upTo))) return void json(res, 400, { error: 'bad request' })
          const a = await call<{ ok: true; count: number }>(who, device, 'watchRepliesReadAll', { ...(typeof upTo === 'number' ? { upTo } : {}) })
          if (!a.ok) return failed(res, a)
          json(res, 200, a.result)
        })()
      )
    }
    const readOne = new RegExp(`^replies/(${REPLY_ID})/read$`).exec(path)
    if (readOne) {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(call<{ ok: true } | { error: 'gone' }>(who, device, 'watchReplyRead', { id: replyId(readOne[1]!) }).then((a) => answer(res, a, () => ({ ok: true }))))
    }
    const reply = new RegExp(`^replies/(${REPLY_ID})$`).exec(path)
    if (reply) {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      return run(call<WatchReply | null>(who, device, 'watchReply', { id: replyId(reply[1]!) }).then((a) => answer(res, a, (r: WatchReply) => r)))
    }
    if (path === 'speech' || path === 'speech/sample' || path === 'speech/brief') {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      const q = url.searchParams
      if (path === 'speech') {
        const id = q.get('reply') ?? ''
        const part = q.get('part') ?? ''
        const own = q.get('own')
        if (!REPLY_ID_RE.test(id) || !/^\d{1,4}$/.test(part) || (own !== '1' && own !== '0')) return void json(res, 400, { error: 'bad request' })
        return run(speech(res, who, device, 'watchSpeech', { replyId: id, part: Number(part), own: own === '1' }))
      }
      if (path === 'speech/brief') {
        const id = q.get('reply') ?? ''
        const own = q.get('own')
        const ask = q.get('ask') === '1' // the brief starts with an echo of the ask it answers
        if (!REPLY_ID_RE.test(id) || (own !== '1' && own !== '0')) return void json(res, 400, { error: 'bad request' })
        return run(speech(res, who, device, 'watchSpeechBrief', { replyId: id, own: own === '1', ...(ask ? { ask } : {}) }, `${ask ? 'brief-ask' : 'brief'}:${id}`))
      }
      const agentId = q.get('agentId') ?? ''
      if (!/^[\w-]{1,100}$/.test(agentId)) return void json(res, 400, { error: 'bad request' })
      return run(speech(res, who, device, 'watchSpeechSample', { agentId }))
    }
    const skill = /^skills\/([\w-]{1,100})(\/undo)?$/.exec(path)
    if (skill) {
      const id = skill[1]!
      if (req.method === 'GET' && !skill[2]) return run(call<WatchSkillBody>(who, device, 'watchSkill', { id }).then((a) => answer(res, a, (r: { blocks: unknown }) => ({ blocks: r.blocks }))))
      if (!post || (req.method === 'GET' && skill[2])) return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          const b = await readJson(req)
          if (!b) return void json(res, 400, { error: 'bad request' })
          if (skill[2]) {
            const v = b['versionId']
            if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isInteger(v))) return void json(res, 400, { error: 'bad request' })
            const a = await call<WatchSkillUndoResult>(who, device, 'watchSkillUndo', { id, ...(typeof v === 'number' ? { versionId: v } : {}) })
            return answer(res, a, () => ({ ok: true }))
          }
          if (b['decision'] !== 'approved' && b['decision'] !== 'refused') return void json(res, 400, { error: 'bad request' })
          const a = await call<WatchSkillDecideResult>(who, device, 'watchSkillDecide', { id, approve: b['decision'] === 'approved' })
          answer(res, a, (r: { undo?: unknown }) => ({ ok: true, ...(r.undo ? { undo: r.undo } : {}) }))
        })()
      )
    }
    const target = /^(approvals|questions)\/([\w-]{1,100})$/.exec(path)
    if (target) {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      const id = target[2]!
      return run(
        (async () => {
          const b = await readJson(req)
          if (!b) return void json(res, 400, { error: 'bad request' })
          if (target[1] === 'approvals') {
            if (b['decision'] !== 'approved' && b['decision'] !== 'refused') return void json(res, 400, { error: 'bad request' })
            const a = await call<WatchDecideResult>(who, device, 'watchDecide', { id, decision: b['decision'], ...(b['held'] === true ? { held: true } : {}) })
            if (!a.ok) return failed(res, a)
            const r = a.result
            if ('ok' in r) return json(res, 200, { ok: true })
            if (r.error === 'decided') return json(res, 409, r)
            if (r.error === 'gone') return json(res, 404, r)
            return json(res, 422, { error: r.error }) // hold · only-in-app
          }
          if (typeof b['text'] !== 'string') return void json(res, 400, { error: 'bad request' })
          const a = await call<WatchAnswerResult>(who, device, 'watchAnswer', { id, text: b['text'] })
          if (!a.ok) return failed(res, a)
          const r = a.result
          if ('ok' in r) return json(res, 200, { ok: true })
          return json(res, r.error === 'answered' ? 409 : 404, r)
        })()
      )
    }
    if (path === 'say' || path === 'push') {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          const b = await readJson(req)
          if (!b) return void json(res, 400, { error: 'bad request' })
          // push: tz (IANA, "Europe/Madrid") and locale ("pt-BR") are optional.
          const tz = b['tz']
          const locale = b['locale']
          const zoneOk = tz === undefined || (typeof tz === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(tz))
          const localeOk = locale === undefined || (typeof locale === 'string' && /^[A-Za-z0-9_-]{1,35}$/.test(locale))
          const ok = path === 'say' ? typeof b['text'] === 'string' && (b['agentId'] === undefined || b['agentId'] === null || typeof b['agentId'] === 'string') && (b['replyTo'] === undefined || b['replyTo'] === null || (typeof b['replyTo'] === 'string' && /^[\w-]{1,100}$/.test(b['replyTo']))) : typeof b['token'] === 'string' && (b['env'] === 'production' || b['env'] === 'sandbox') && zoneOk && localeOk
          if (!ok) return void json(res, 400, { error: 'bad request' })
          const params = path === 'say' ? { text: b['text'], ...(typeof b['agentId'] === 'string' ? { agentId: b['agentId'] } : {}), ...(typeof b['replyTo'] === 'string' ? { replyTo: b['replyTo'] } : {}) } : { token: b['token'], env: b['env'], ...(typeof tz === 'string' ? { tz } : {}), ...(typeof locale === 'string' ? { locale } : {}) }
          const a = await call<unknown>(who, device, path === 'say' ? 'watchSay' : 'watchPush', params)
          if (a.ok) json(res, 200, a.result)
          else failed(res, a)
        })()
      )
    }
    if (path === 'prefs') {
      if (req.method === 'GET') return run(watchPrefs(who, device).then((a) => (a.ok ? json(res, 200, a.result) : failed(res, a))))
      if (req.method !== 'PUT') return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          const b = await readJson(req)
          const prefs = b?.['prefs']
          const own = b?.['device']
          const isObject = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
          if (!b || (prefs !== undefined && !isObject(prefs)) || (own !== undefined && own !== null && !isObject(own)) || (own !== undefined && !device)) return void json(res, 400, { error: 'bad request' })
          if (prefs !== undefined) {
            const a = await call<AttentionPrefs>(who, device, 'setAttentionPrefs', prefs)
            if (!a.ok) return failed(res, a)
          }
          if (own !== undefined) {
            const a = await call<void>(who, device, 'setDeviceAttention', { id: device, override: own })
            if (!a.ok) return failed(res, a)
          }
          const a = await watchPrefs(who, device)
          if (!a.ok) return failed(res, a)
          json(res, 200, a.result)
        })()
      )
    }
    if (path === 'mute') {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          const b = await readJson(req)
          const kind = b?.['kind']
          const id = b?.['id']
          const span = b?.['for']
          if (!b || typeof kind !== 'string' || !MUTE_KINDS.has(kind) || typeof id !== 'string' || !/^[\w:-]{1,100}$/.test(id) || (span !== null && (typeof span !== 'string' || !MUTE_FOR.has(span)))) return void json(res, 400, { error: 'bad request' })
          const a = await call<unknown>(who, device, 'muteAttention', { kind, id, for: span })
          if (!a.ok) return failed(res, a)
          json(res, 200, { ok: true })
        })()
      )
    }
    const why = /^notices\/([\w-]{1,100})\/why$/.exec(path)
    if (why) {
      if (req.method !== 'GET') return void res.writeHead(405, BASE_HEADERS).end()
      // Only the person's own notice: someone else's looks the same as one that is gone.
      return run(call<{ words: string[] }>(who, device, 'noticeWhy', { id: why[1] }).then((a) => (a.ok ? json(res, 200, { words: a.result.words }) : a.userFacing ? json(res, 404, { error: 'gone' }) : failed(res, a))))
    }
    const task = /^tasks\/([\w-]{1,100})$/.exec(path)
    if (task) {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      const id = task[1]!
      return run(
        (async () => {
          const b = await readJson(req)
          if (!b || (b['decision'] !== 'accept' && b['decision'] !== 'dismiss')) return void json(res, 400, { error: 'bad request' })
          // What an agent suggested to this person, and only that: dismissing takes it off the board.
          const state = await call<WatchState>(who, device, 'watchState')
          if (!state.ok) return failed(res, state)
          if (!state.result.needs?.some((n) => n.type === 'task_suggested' && n.ref === id)) return void json(res, 404, { error: 'gone' })
          const a = await call<unknown>(who, device, 'watchBoard', { kind: 'task', id, ok: b['decision'] === 'accept' })
          if (!a.ok) return a.userFacing ? json(res, 404, { error: 'gone' }) : failed(res, a)
          json(res, 200, { ok: true })
        })()
      )
    }
    const delivery = /^deliveries\/([\w-]{1,100})$/.exec(path)
    if (delivery) {
      if (!post) return void res.writeHead(405, BASE_HEADERS).end()
      return run(
        (async () => {
          const b = await readJson(req)
          const note = b?.['note']
          if (!b || (b['decision'] !== 'accepted' && b['decision'] !== 'adjust') || (note !== undefined && (typeof note !== 'string' || note.length > 4000))) return void json(res, 400, { error: 'bad request' })
          const a = await call<unknown>(who, device, 'watchBoard', { kind: 'delivery', id: delivery[1], ok: b['decision'] === 'accepted', ...(typeof note === 'string' ? { note } : {}) })
          if (!a.ok) return failed(res, a)
          json(res, 200, { ok: true })
        })()
      )
    }
    res.writeHead(404, BASE_HEADERS).end()
  }
}
