// The app channel's API on a server (docs/app-channel.md §1), for the backend only, never a browser: no cookie, no
// token, no same-origin check. Every request carries the HMAC signature (src/core/app-channel/auth.ts) over its raw
// path and body; the core decides the rest (src/core/app-channel/channel.ts). Without TUCANO_APP_SECRET it is all 404.
// The events of each conversation are kept here (AppEventLog) and streamed as SSE, with Last-Event-ID replay.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { APP_SIGNATURE_HEADER, verifyAppSignature } from '../core/app-channel/auth'
import { AppEventLog, sseFrame, type AppEvent, type AppEventName } from '../core/app-channel/events'
import { BASE_HEADERS, body } from './guard'

export const APP_PREFIX = '/app/v1/'
const MAX_BODY = 256 * 1024
const PING_MS = 25_000
const CONVERSATION = /^\/app\/v1\/conversations\/([\w-]{1,100})\/(events|stop|messages)$/
const MAX_BUFFERED = 1024 * 1024 // a client that stops reading is cut off, never kept in memory

type Ask = <T>(msg: Record<string, unknown>, timeoutMs?: number) => Promise<T | undefined>
type CoreOut = { status: number; body: string }
type StreamState = { started?: string | null; queued?: { position: number } | null }
// A stream's subscription, taken before the ownership check: what comes meanwhile is held until it passes.
type Sub = { held: AppEvent[]; live?: (e: AppEvent) => void; off: () => void }

export function createAppHttp(deps: { ask: Ask; secret: () => string | undefined }) {
  const log = new AppEventLog()

  const send = (res: ServerResponse, status: number, out = ''): void =>
    void res.writeHead(status, { ...BASE_HEADERS, ...(out ? { 'content-type': 'application/json; charset=utf-8' } : {}), 'cache-control': 'no-store' }).end(out)
  const core = async (res: ServerResponse, data: Record<string, unknown>, timeoutMs = 10_000): Promise<void> => {
    const out = await deps.ask<CoreOut>({ type: 'app', data }, timeoutMs)
    if (!out || typeof out.status !== 'number') return send(res, 503)
    send(res, out.status, typeof out.body === 'string' ? out.body : '')
  }
  // A message's answer plus the cursor for its events: every event of that run is pushed with an id >= t0 (AppEventLog
  // ids are max(last + 1, Date.now())), so `after=cursor` replays all of it, even one that ends before the subscription.
  const accept = async (res: ServerResponse, raw: string): Promise<void> => {
    const t0 = Date.now()
    const out = await deps.ask<CoreOut>({ type: 'app', data: { op: 'message', body: raw } }, 30_000)
    if (!out || typeof out.status !== 'number') return send(res, 503)
    let text = typeof out.body === 'string' ? out.body : ''
    if (out.status >= 200 && out.status < 300) {
      try {
        const parsed = JSON.parse(text) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const { acceptedAt } = parsed as { acceptedAt?: unknown }
          const from = typeof acceptedAt === 'number' ? Math.min(t0, acceptedAt) : t0
          text = JSON.stringify({ ...parsed, cursor: String(from - 1) })
        }
      } catch {
        // not JSON: sent as the core wrote it
      }
    }
    send(res, out.status, text)
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const secret = deps.secret()
    if (!secret) return send(res, 404)
    const method = req.method ?? 'GET'
    let raw = ''
    if (method === 'POST') {
      // Unsigned costs nothing: refused before its body is read.
      if (typeof req.headers[APP_SIGNATURE_HEADER] !== 'string') return send(res, 401)
      try {
        raw = await body(req, MAX_BODY)
      } catch {
        send(res, 413)
        req.destroy() // too big: stop the upload here instead of reading the rest of it
        return
      }
    }
    // Signed over the path exactly as it came (query and all), so nothing rebuilt here can differ from what was signed.
    if (!verifyAppSignature({ header: req.headers[APP_SIGNATURE_HEADER], secret, method, pathWithQuery: req.url ?? '', rawBody: raw })) return send(res, 401)

    if (url.pathname === '/app/v1/messages') return method === 'POST' ? accept(res, raw) : send(res, 405)
    const m = CONVERSATION.exec(url.pathname)
    if (!m) return send(res, 404)
    const [, conversationId, what] = m
    const contact = url.searchParams.get('contact') ?? ''
    if (what === 'stop') return method === 'POST' ? core(res, { op: 'stop', conversationId, body: raw }) : send(res, 405)
    if (method !== 'GET') return send(res, 405)
    if (what === 'messages') return core(res, { op: 'messages', conversationId, contact, before: url.searchParams.get('before') ?? '', limit: url.searchParams.get('limit') ?? '' })
    // Subscribed first, so an event between the check and the subscription can't be lost; released on any failure.
    const sub: Sub = { held: [], off: () => undefined }
    sub.off = log.subscribe(conversationId!, (e) => (sub.live ? sub.live(e) : sub.held.push(e)))
    let opened = false
    try {
      const owns = await deps.ask<CoreOut>({ type: 'app', data: { op: 'owns', conversationId, contact } }, 10_000)
      if (!owns) return send(res, 503)
      if (owns.status !== 200) return send(res, 404)
      if (req.destroyed || res.destroyed) return
      let state: StreamState = {}
      try {
        state = JSON.parse(owns.body || '{}') as StreamState
      } catch {
        // no state: live events only
      }
      opened = true
      stream(req, res, conversationId!, url, state, sub)
    } finally {
      if (!opened) sub.off()
    }
  }

  // The conversation's events. With Last-Event-ID (or ?after=): what came strictly after it, then each one live.
  // Without: only what happens from now on, opened by the state of a reply under way (queued or started).
  function stream(req: IncomingMessage, res: ServerResponse, conversationId: string, url: URL, state: StreamState, sub: Sub): void {
    const lastRaw = String(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? '').trim()
    const last = /^\d{1,16}$/.test(lastRaw) ? Number(lastRaw) : undefined
    res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' })
    frame(res, 'retry: 3000\n\n')
    // Each event goes out once, in id order: what the replay already sent, and what was held, is skipped.
    let high = last ?? 0
    const put = (e: AppEvent): void => {
      if (e.id <= high) return
      high = e.id
      frame(res, sseFrame(e))
    }
    // A state frame already says queued or started: the held events of those names are older than it, so they are skipped.
    let stateFrame = false
    if (last !== undefined) for (const e of log.since(conversationId, last)) put(e)
    else if (state.started) {
      stateFrame = true
      frame(res, sseFrame({ id: log.reserve(conversationId), event: 'started', data: { messageId: state.started }, at: Date.now() }))
    } else if (state.queued?.position) {
      stateFrame = true
      frame(res, sseFrame({ id: log.reserve(conversationId), event: 'queued', data: { position: state.queued.position }, at: Date.now() }))
    }
    for (const e of sub.held.splice(0)) if (!(stateFrame && (e.event === 'queued' || e.event === 'started'))) put(e)
    sub.live = put
    // A beat through the proxy (it closes a line quiet for a minute) and a sign of life for the backend.
    const beat = setInterval(() => frame(res, sseFrame({ id: log.reserve(conversationId), event: 'ping', data: {}, at: Date.now() })), PING_MS)
    const close = (): void => {
      clearInterval(beat)
      sub.off()
    }
    req.on('close', close)
    res.on('close', close)
    res.on('error', close)
  }

  // One write to a stream: a client whose buffer passes the cap is cut off, so it can't hold memory for the rest.
  function frame(res: ServerResponse, data: string): void {
    if (res.writableEnded || res.destroyed) return
    res.write(data)
    if (res.writableLength > MAX_BUFFERED) res.destroy()
  }

  // An event of the core for an app conversation (fromCore's 'app-event').
  function push(msg: { conversationId?: unknown; event?: unknown; data?: unknown }): void {
    if (typeof msg.conversationId !== 'string' || typeof msg.event !== 'string') return
    log.push(msg.conversationId, msg.event as AppEventName, msg.data ?? {})
  }

  return {
    handles: (pathname: string): boolean => pathname.startsWith(APP_PREFIX),
    handle: (req: IncomingMessage, res: ServerResponse, url: URL): void =>
      void handle(req, res, url).catch((e: unknown) => {
        console.error('[app-channel]', e instanceof Error ? e.message : e)
        if (!res.headersSent) send(res, 503)
      }),
    push
  }
}
