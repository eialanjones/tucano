// The door for a goal's feed (docs/goal-feed.md): a source (an error tracker, a store) posts its numbers for one goal.
// No cookie and no person's token: the goal's own key, in the Authorization header, is what counts, and the core checks
// it. A key that is missing is refused before the body is read; a wrong key and a goal that does not exist get the
// same answer, so the door says nothing about which goals exist.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BASE_HEADERS, body } from './guard'

export const FEED_PREFIX = '/feeds/v1/'
const MAX_BODY = 256 * 1024
const GOAL = /^\/feeds\/v1\/([\w-]{1,100})$/

type Ask = <T>(msg: Record<string, unknown>, timeoutMs?: number) => Promise<T | undefined>
type FeedOut = { ok: true } | { error: 'unknown' | 'invalid' }

export function createFeedHttp(deps: { ask: Ask }) {
  const send = (res: ServerResponse, status: number): void => void res.writeHead(status, { ...BASE_HEADERS, 'cache-control': 'no-store' }).end()

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const m = GOAL.exec(url.pathname)
    if (!m) return send(res, 404)
    if (req.method !== 'POST') return send(res, 405)
    const token = /^Bearer\s+(\S+)$/i.exec(String(req.headers['authorization'] ?? '').trim())?.[1]
    if (!token) return send(res, 401)
    let raw: string
    try {
      raw = await body(req, MAX_BODY)
    } catch {
      send(res, 413)
      req.destroy() // too big: stop the upload here instead of reading the rest of it
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return send(res, 400)
    }
    const out = await deps.ask<FeedOut>({ type: 'feed', goalId: m[1], token, body: parsed }, 10_000)
    if (!out) return send(res, 503)
    if ('ok' in out) return send(res, 204)
    send(res, out.error === 'unknown' ? 404 : out.error === 'invalid' ? 400 : 503)
  }

  return {
    handles: (pathname: string): boolean => pathname.startsWith(FEED_PREFIX),
    handle: (req: IncomingMessage, res: ServerResponse, url: URL): void =>
      void handle(req, res, url).catch((e: unknown) => {
        console.error('[goal-feed]', e instanceof Error ? e.message : e)
        if (!res.headersSent) send(res, 503)
      })
  }
}
