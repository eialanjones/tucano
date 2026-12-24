// Notifications to the Apple Watch app straight from Apple (APNs), with no relay: HTTP/2, and a
// JWT signed with the team's .p8 key (ES256). Each watch gave this Tucano its token and the
// environment it was built for, kept on its device key (person_keys.apns). Off, without a word,
// unless the environment says where the key is: TUCANO_APNS_KEY_FILE, TUCANO_APNS_KEY_ID,
// TUCANO_APNS_TEAM_ID, and TUCANO_APNS_TOPIC (the app's bundle id; default below).
// What the iPhone relay carries (src/core/push.ts) is untouched.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect, type ClientHttp2Session } from 'node:http2'
import type { Level } from '../shared/attention'
import type { NotifyMeta } from '../shared/watch'

export type { NotifyMeta }
export type ApnsEnv = 'production' | 'sandbox'
// APPROVE: Refuse and Approve on the notification (a normal approval only). RISK: a risky approval. ASK: Reply.
// DELIVERY, TASK: a delivery or a suggested task waiting. HAND: an agent raised a hand. FAIL: something went wrong
// or an account is near its limit. GOAL: a goal with a bad sign. DONE: a finished piece of work. DIGEST: a summary.
// SKILL: a skill to approve. OPEN: opens the app (a key, an account, a mention, a message).
export type ApnsCategory = 'APPROVE' | 'RISK' | 'OPEN' | 'ASK' | 'DELIVERY' | 'TASK' | 'HAND' | 'FAIL' | 'GOAL' | 'DONE' | 'DIGEST' | 'SKILL'

export interface ApnsTarget {
  hash: string // the device key's
  token: string
  env: ApnsEnv
}

export interface ApnsNote {
  title: string
  body: string
  conversationId?: string
  meta: NotifyMeta
  // The attention system's (all optional: an older caller sends none and gets what it always got).
  level?: Level // unset: a call (the sound plays)
  interruption?: 'passive' | 'active' | 'time-sensitive'
  agentId?: string // the thread groups an agent's notifications
  needsChanged?: boolean // the person's "needs you" list changed: the app refreshes it
}

const HOSTS: Record<ApnsEnv, string> = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' }
export const DEFAULT_TOPIC = 'io.mentorfy.tucano.watch'
const TOKEN_MS = 50 * 60_000 // Apple wants a new one between 20 and 60 minutes
const REQUEST_MS = 10_000
const IDLE_MS = 60_000
const BODY_MAX = 600

// The category a note's meta asks for, or none (a note the watch has nothing to do with).
export function categoryOf(meta: NotifyMeta): ApnsCategory | undefined {
  if (meta.type === 'approval' && meta.kind && meta.kind !== 'normal') return 'OPEN'
  switch (meta.type) {
    case 'approval': return 'APPROVE'
    case 'approval_risk': return 'RISK'
    case 'question': return 'ASK'
    case 'delivery_for_me': return 'DELIVERY'
    case 'task_suggested': return 'TASK'
    case 'raised_hand':
    case 'task_waiting': return 'HAND'
    case 'failed':
    case 'account_limit': return 'FAIL'
    case 'goal_alert': return 'GOAL'
    case 'card_done':
    case 'done_mine':
    case 'done_auto':
    case 'routine_result': return 'DONE'
    case 'digest': return 'DIGEST'
    case 'review_for_me': return meta.skillId ? 'SKILL' : 'OPEN'
    case 'mention':
    case 'task_for_me': // a task given to them: just opens the app (TASK's buttons are for a suggestion to accept)
    case 'direct_message': return 'OPEN'
    default: break
  }
  if (meta.skillId) return 'SKILL'
  if (meta.approvalId) return meta.kind && meta.kind !== 'normal' ? 'OPEN' : 'APPROVE'
  if (meta.messageId) return 'ASK'
  if (meta.agentId) return 'DONE'
  return undefined
}

const RELEVANCE: Record<'time-sensitive' | 'call' | 'quiet', number> = { 'time-sensitive': 1, call: 0.8, quiet: 0.3 }

// The notification as Apple gets it: the words, the category, the thread, and the ids the app reads. The sound
// plays only for a call; a quiet one arrives passive.
export function payloadOf(note: ApnsNote, category: ApnsCategory): string {
  const body = note.body.length > BODY_MAX ? `${note.body.slice(0, BODY_MAX - 1)}…` : note.body
  const level: Level = note.level ?? note.meta.level ?? 'call'
  // An answer to something asked from the watch is what the person is waiting for: when it calls, it breaks through.
  const interruption = note.interruption ?? (level === 'call' ? (note.meta.askId ? 'time-sensitive' : 'active') : 'passive')
  const agentId = note.agentId ?? note.meta.agentId
  const thread = agentId ? `agent:${agentId}` : note.conversationId
  return JSON.stringify({
    aps: {
      alert: { title: note.title, body },
      category,
      ...(level === 'call' ? { sound: 'default' } : {}),
      'interruption-level': interruption,
      'relevance-score': interruption === 'time-sensitive' ? RELEVANCE['time-sensitive'] : level === 'call' ? RELEVANCE.call : RELEVANCE.quiet,
      ...(thread ? { 'thread-id': thread } : {}),
      ...(note.needsChanged ? { 'content-available': 1 } : {})
    },
    ...note.meta
  })
}

interface Config {
  key: KeyObject
  keyId: string
  teamId: string
  topic: string
}

const b64 = (v: string | Buffer): string => Buffer.from(v).toString('base64url')

export class Apns {
  private config: Config | null | undefined // undefined: not read yet; null: off
  private jwt: { token: string; at: number } | undefined
  private sessions = new Map<ApnsEnv, ClientHttp2Session>()

  constructor(
    private deps: {
      targets: (to: string[] | undefined) => ApnsTarget[] // the watches of these people (unset: everyone's)
      gone: (hash: string) => void // Apple no longer knows that watch: forget its token
      env?: NodeJS.ProcessEnv
    }
  ) {}

  private read(): Config | null {
    if (this.config !== undefined) return this.config
    const env = this.deps.env ?? process.env
    const file = env['TUCANO_APNS_KEY_FILE']?.trim()
    const keyId = env['TUCANO_APNS_KEY_ID']?.trim()
    const teamId = env['TUCANO_APNS_TEAM_ID']?.trim()
    this.config = null
    if (!file || !keyId || !teamId) return this.config
    try {
      this.config = { key: createPrivateKey(readFileSync(file)), keyId, teamId, topic: env['TUCANO_APNS_TOPIC']?.trim() || DEFAULT_TOPIC }
    } catch (e) {
      console.error('[apns] key not usable:', e instanceof Error ? e.message : e) // never the key itself
    }
    return this.config
  }

  get on(): boolean {
    return !!this.read()
  }

  private token(c: Config, now = Date.now()): string {
    if (this.jwt && now - this.jwt.at < TOKEN_MS) return this.jwt.token
    const head = b64(JSON.stringify({ alg: 'ES256', kid: c.keyId }))
    const claims = b64(JSON.stringify({ iss: c.teamId, iat: Math.floor(now / 1000) }))
    const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: c.key, dsaEncoding: 'ieee-p1363' })
    this.jwt = { token: `${head}.${claims}.${b64(signature)}`, at: now }
    return this.jwt.token
  }

  private session(env: ApnsEnv): ClientHttp2Session {
    const open = this.sessions.get(env)
    if (open && !open.closed && !open.destroyed) return open
    const s = connect(HOSTS[env])
    const drop = (): void => void (this.sessions.get(env) === s && this.sessions.delete(env))
    s.on('error', drop)
    s.on('close', drop)
    s.setTimeout(IDLE_MS, () => s.close())
    this.sessions.set(env, s)
    return s
  }

  // One notification to one watch: the HTTP status and Apple's reason, or undefined when it couldn't be asked.
  private post(c: Config, t: ApnsTarget, payload: string): Promise<{ status: number; reason?: string } | undefined> {
    return new Promise((resolve) => {
      let done = false
      const finish = (v: { status: number; reason?: string } | undefined): void => {
        if (done) return
        done = true
        resolve(v)
      }
      try {
        const req = this.session(t.env).request({
          ':method': 'POST',
          ':path': `/3/device/${t.token}`,
          authorization: `bearer ${this.token(c)}`,
          'apns-topic': c.topic,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600),
          'content-type': 'application/json'
        })
        let status = 0
        let text = ''
        req.setEncoding('utf8')
        req.on('response', (h) => (status = Number(h[':status'] ?? 0)))
        req.on('data', (d: string) => (text += d))
        req.on('end', () => {
          let reason: string | undefined
          try {
            reason = (JSON.parse(text) as { reason?: string }).reason
          } catch {}
          finish({ status, ...(reason ? { reason } : {}) })
        })
        req.on('error', () => finish(undefined))
        req.setTimeout(REQUEST_MS, () => (req.close(), finish(undefined)))
        req.end(payload)
      } catch {
        finish(undefined)
      }
    })
  }

  // Fire and forget: Apple being down only means no notification this time.
  // `skip`: a watch of those people that this notification must not reach (its own settings turn it off).
  async send(note: ApnsNote, to: string[] | undefined, skip?: (hash: string) => boolean): Promise<void> {
    const category = categoryOf(note.meta)
    const c = category ? this.read() : null
    if (!category || !c) return
    const all = this.deps.targets(to).filter((t) => !skip?.(t.hash))
    if (!all.length) return
    const payload = payloadOf(note, category)
    await Promise.all(
      all.map(async (t) => {
        const r = await this.post(c, t, payload)
        if (!r) return console.error('[apns] no answer')
        if (r.status === 200) return
        // The token is no longer a watch's (uninstalled) or was made for the other environment.
        if (r.status === 410 || r.reason === 'BadDeviceToken' || r.reason === 'Unregistered') return this.deps.gone(t.hash)
        if (r.reason === 'ExpiredProviderToken') this.jwt = undefined
        console.error('[apns]', r.status, r.reason ?? '')
      })
    )
  }

  close(): void {
    for (const s of this.sessions.values()) s.destroy()
    this.sessions.clear()
  }
}
