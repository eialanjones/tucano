// The app channel's door (docs/app-channel.md §1): every request to /app/v1 is signed by the backend with
// the shared secret, never by a browser. `X-Tucano-App-Signature: t=<unix seconds>,v1=<hex>` where
// v1 = HMAC-SHA256(secret, t + "." + METHOD + "." + PATH_WITH_QUERY + "." + RAW_BODY). Pure: the server checks it.
import { createHmac, timingSafeEqual } from 'node:crypto'

export const APP_SIGNATURE_HEADER = 'x-tucano-app-signature'
export const MAX_SKEW_S = 300

export function appSignature(secret: string, t: number | string, method: string, pathWithQuery: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${t}.${method.toUpperCase()}.${pathWithQuery}.${rawBody}`).digest('hex')
}

// Whether the header signs exactly this request, within MAX_SKEW_S of now. Compared in constant time.
export function verifyAppSignature(o: { header: unknown; secret: string; method: string; pathWithQuery: string; rawBody: string; nowMs?: number }): boolean {
  if (typeof o.header !== 'string' || o.header.length > 300 || !o.secret) return false
  const parts = new Map(
    o.header.split(',').map((p) => {
      const at = p.indexOf('=')
      return [p.slice(0, at).trim(), p.slice(at + 1).trim()] as const
    })
  )
  const t = parts.get('t') ?? ''
  const v1 = parts.get('v1') ?? ''
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/i.test(v1)) return false
  const now = Math.floor((o.nowMs ?? Date.now()) / 1000)
  if (Math.abs(now - Number(t)) > MAX_SKEW_S) return false
  const expected = Buffer.from(appSignature(o.secret, t, o.method, o.pathWithQuery, o.rawBody), 'hex')
  const given = Buffer.from(v1.toLowerCase(), 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
