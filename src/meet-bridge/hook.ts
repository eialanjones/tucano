// Attendee's webhooks, passed on to the core as they are.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AttendeeHook } from '../shared/meet-bridge'
import { guard } from './log'
import type { Hub } from './hub'

const BODY_MAX = 1 << 20
const SEEN_MAX = 1000

export function createHook(hub: Hub) {
  const seen = new Set<string>() // only what a core was given: a refused hook must get through on its retry

  const take = (body: Buffer, res: ServerResponse): void => {
    let hook: AttendeeHook
    try {
      hook = JSON.parse(body.toString())
    } catch {
      return void res.writeHead(400).end()
    }
    if (typeof hook?.idempotency_key !== 'string' || typeof hook.trigger !== 'string') return void res.writeHead(400).end()
    if (!hub.hasCore) return void res.writeHead(503).end()
    res.writeHead(200).end()
    if (seen.has(hook.idempotency_key)) return
    seen.add(hook.idempotency_key)
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string)
    hub.emit({ type: 'hook', body: hook })
  }

  return (req: IncomingMessage, res: ServerResponse): void => {
    const parts: Buffer[] = []
    let size = 0
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size <= BODY_MAX) return void parts.push(part)
      parts.length = 0
      if (!res.headersSent) res.writeHead(413, { connection: 'close' }).end()
    })
    req.on('end', () => {
      if (size <= BODY_MAX) guard('passing on a hook', () => take(Buffer.concat(parts), res), () => res.destroy())
    })
  }
}
