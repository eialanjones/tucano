// The app channel's view of a reply (docs/app-channel.md §1, SSE): what the core emits about a message in an app
// conversation becomes the contract's events. Its steps are diffed by id into `step` events with the raw tool
// name, its streamed text goes out as `delta`, and how it ends becomes `message` + `done`, or `failed`.
// The streamed deltas may include narration that later moves into a step's note: the final `message` is the text.
import type { CoreEvent } from '../../shared/rpc'
import type { Message } from '../../shared/types'
import type { AppEventName } from './events'
import { APP_NOT_CLAUDE, APP_NO_CONNECTOR, APP_NO_KEY } from './run-scope'

type Send = (conversationId: string, event: AppEventName, data: unknown) => void

// One reply the channel is waiting on, from the contact's message until it ends.
export interface InFlight {
  contactMessageId: string
  contactAt: number
  replyId?: string
  steps: Map<string, 'running' | 'done' | 'failed'>
  stop?: 'stopped' | 'timeout' // asked by the backend, or the channel's own time limit
  timer?: NodeJS.Timeout
}

const ENDED_WELL = new Set(['done', 'waiting_input', 'paused'])
const ENDED_BADLY = new Set(['failed', 'limit_reached', 'interrupted', 'waiting_approval'])
const APPROVAL = 'waiting approval' // a reply that waited for an approval no one can give over the API
// The only details a failed event carries: anything else (an engine's raw error, the reply's text) reads as "error".
const KNOWN = new Set(['timeout', 'stopped', APP_NO_KEY, APP_NO_CONNECTOR, APP_NOT_CLAUDE, APPROVAL])
export const safeDetail = (raw: string | undefined | null): string => (raw && KNOWN.has(raw) ? raw : 'error')

export class AppObserver {
  readonly inflight = new Map<string, InFlight>() // by conversation
  private replies = new Map<string, string>() // reply message id → its conversation, for the deltas

  constructor(
    private send: Send,
    private timeoutMs: number,
    private onTimeout: (conversationId: string) => void
  ) {}

  begin(conversationId: string, contact: Pick<Message, 'id' | 'at'>): void {
    this.inflight.set(conversationId, { contactMessageId: contact.id, contactAt: contact.at, steps: new Map() })
  }

  busy(conversationId: string): boolean {
    return this.inflight.has(conversationId)
  }

  // The reply running there now, once it started.
  started(conversationId: string): string | undefined {
    return this.inflight.get(conversationId)?.replyId
  }

  stopRequested(conversationId: string): boolean {
    return !!this.inflight.get(conversationId)?.stop
  }

  requestStop(conversationId: string, why: 'stopped' | 'timeout'): boolean {
    const run = this.inflight.get(conversationId)
    if (!run) return false
    run.stop ??= why
    return true
  }

  observe(e: CoreEvent): void {
    if (e.type === 'delta') {
      const conversationId = this.replies.get(e.id)
      if (conversationId && e.text) this.send(conversationId, 'delta', { messageId: e.id, text: e.text })
      return
    }
    if (e.type !== 'message') return
    const m = e.message
    const run = this.inflight.get(m.conversationId)
    if (!run || m.author.kind !== 'agent' || !m.run) return
    if (!run.replyId) {
      // Only the app's agent replies there and one reply at a time: the first agent message after the contact's is this one.
      if ((m.run.replyTo && m.run.replyTo !== run.contactMessageId) || m.at < run.contactAt) return
      run.replyId = m.id
      this.replies.set(m.id, m.conversationId)
      if (m.run.status === 'working') {
        this.send(m.conversationId, 'started', { messageId: m.id })
        run.timer = setTimeout(() => this.onTimeout(m.conversationId), this.timeoutMs)
        run.timer.unref()
      }
    } else if (run.replyId !== m.id) return
    for (const s of m.run.steps) {
      if (!s.tool) continue
      const status = s.status === 'error' ? 'failed' : s.status
      if (run.steps.get(s.id) === status) continue
      run.steps.set(s.id, status)
      this.send(m.conversationId, 'step', { messageId: m.id, stepId: s.id, tool: s.tool, status })
    }
    const st = m.run.status
    if (ENDED_WELL.has(st)) {
      this.send(m.conversationId, 'message', { message: { id: m.id, role: 'agent', text: m.text, at: m.at } })
      this.send(m.conversationId, 'done', { messageId: m.id, forMessageId: run.contactMessageId })
    } else if (st === 'stopped') {
      this.send(m.conversationId, 'failed', { messageId: m.id, forMessageId: run.contactMessageId, reason: run.stop === 'timeout' ? 'timeout' : 'stopped' })
    } else if (ENDED_BADLY.has(st)) {
      const detail = run.stop === 'timeout' ? 'timeout' : safeDetail(st === 'waiting_approval' ? APPROVAL : m.run.error)
      this.send(m.conversationId, 'failed', { messageId: m.id, forMessageId: run.contactMessageId, reason: run.stop === 'timeout' ? 'timeout' : 'error', detail })
    } else return
    this.end(m.conversationId)
  }

  // The runner let go of the reply (it resolved): one that ended without any of the above still ends for the backend.
  settle(conversationId: string, contactMessageId: string): void {
    const run = this.inflight.get(conversationId)
    if (!run || run.contactMessageId !== contactMessageId) return
    this.send(conversationId, 'failed', { ...(run.replyId ? { messageId: run.replyId } : {}), forMessageId: run.contactMessageId, reason: run.stop ?? 'error', detail: safeDetail(run.stop) })
    this.end(conversationId)
  }

  // A queued reply that will never run (the pool dropped it): it ends as stopped.
  dropped(conversationId: string): void {
    const run = this.inflight.get(conversationId)
    if (!run) return
    run.stop ??= 'stopped'
    this.settle(conversationId, run.contactMessageId)
  }

  private end(conversationId: string): void {
    const run = this.inflight.get(conversationId)
    if (!run) return
    clearTimeout(run.timer)
    if (run.replyId) this.replies.delete(run.replyId)
    this.inflight.delete(conversationId)
  }
}
