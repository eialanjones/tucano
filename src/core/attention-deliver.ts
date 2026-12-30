// What attention.ts hands to the outside world: its dependencies, and the delivery to the phone, the watch and
// Telegram of one decided notice (the desktop is the host's, through toMain, and is sent by attention.ts).
import { NEEDS_YOU_TYPES, reasonWords, typeLabel, type Channel, type DeviceAttention, type Level, type NoticeRow, type NoticeType, type Reason } from '../shared/attention'
import type { NotifyMeta } from '../shared/watch'
import { L } from '../shared/lang'
import type { Approval, Message } from '../shared/types'
import type { Apns } from './apns'
import type { Db } from './db'
import type { People } from './people'
import type { Push } from './push'
import type { Telegram } from './telegram'
import { watchPreview } from './watch-reply'

// What the host does for the desktop (src/core/index.ts: toMain). `to` is always set so a server can filter.
export interface ToMainNotice {
  type: 'notify'
  title: string
  body: string
  conversationId?: string
  threadId?: string
  kind?: 'approval' | 'question' | 'done'
  page?: 'skills' | 'needs'
  cardId?: string // the new board's card it is about: a click opens it
  to?: string[]
  sound: boolean
  level: Level
  noticeType: NoticeType
  noticeId?: string
}

export interface AttentionDeps {
  db: Db
  people: People
  ownerId: () => string
  viewing: Map<string, string | null> // the conversation each person has open
  toMain: (m: ToMainNotice) => void
  push: Push
  apns: Apns
  telegram: () => Telegram | undefined
  needsPerson?: (text: string) => Promise<boolean | undefined>
  // A finished reply (or a stop) that answers something asked from the watch: closes that ask and names it in the meta.
  watchAsk?: (meta: NotifyMeta, conversationId: string | undefined, to: string[]) => NotifyMeta
  legacySounds: (personId: string) => boolean // the old "sounds" setting: seeds a person's first prefs
  available: () => Record<Channel, boolean> // what is connected: { desktop, phone: push.on, watch: apns.on, telegram: !!telegram }
  agentsFor: (personId: string) => string[] // the agent ids that person may see
  emitInbox: () => void
  now?: () => number
}

// The old words the host and the phone relay know a notice by.
export function legacyKind(type: NoticeType): 'approval' | 'question' | 'done' | undefined {
  if (type === 'approval' || type === 'approval_risk') return 'approval'
  if (type === 'question') return 'question'
  // A skill or a document waiting for approval was 'approval' for the desktop click handler; so are the admin proposals.
  if (type === 'review_for_me') return 'approval'
  if (type === 'card_done' || type === 'done_mine' || type === 'done_auto') return 'done'
  return undefined
}

// Which reason says it best, first.
const WHY_ORDER: Reason[] = ['jev', 'raised', 'escalated', 'cover', 'budget', 'muted', 'floor', 'quiet_hours', 'agent_priority', 'agent_quiet', 'automatic', 'override', 'preset']

// One short line for "why did I get this": the kind, then the reason.
export function whyOf(type: NoticeType, reasons: Reason[]): string {
  const r = WHY_ORDER.find((x) => reasons.includes(x))
  return r ? `${typeLabel(type)}: ${reasonWords(r)}` : typeLabel(type)
}

// "5 avisos novos" and who they came from: "Roger 3, Léo 2".
export function batchSummary(rows: NoticeRow[], nameOf: (agentId: string) => string | undefined): { title: string; body: string } {
  const counts = new Map<string, number>()
  for (const r of rows) {
    const name = (r.agentId && nameOf(r.agentId)) || L('core.attentionDeliver.others')
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1])
  const shown = sorted.slice(0, 4).map(([name, n]) => `${name} ${n}`)
  if (sorted.length > 4) shown.push(L('core.attentionDeliver.sortedcountMore', { sortedCount: sorted.length - 4 }))
  return { title: rows.length === 1 ? L('core.attentionDeliver.n1NewNotice') : L('core.attentionDeliver.rowscountNewNotices', { rowsCount: rows.length }), body: shown.join(', ') }
}

// A person's devices as one override: a kind of device is off (or capped to quiet) only when every device of
// that kind is. Each watch is still checked on its own when the push is sent.
export function mergeDevices(phones: (DeviceAttention | undefined)[], watches: (DeviceAttention | undefined)[]): DeviceAttention | undefined {
  const p = phones.map((d) => d ?? {})
  const w = watches.map((d) => d ?? {})
  const all = [...p, ...w]
  const out: DeviceAttention = {
    ...(p.length && p.every((d) => d.phone === false) ? { phone: false } : {}),
    ...(w.length && w.every((d) => d.watch === false) ? { watch: false } : {}),
    ...(all.length && all.every((d) => d.max === 'quiet') ? { max: 'quiet' as const } : {})
  }
  return Object.keys(out).length ? out : undefined
}

export interface RemoteExtra {
  fullText?: string // the whole reply, for Telegram
  telegram?: { approval?: Approval; question?: Message }
}

const WATCH_PREVIEW_TYPES: readonly NoticeType[] = ['done_mine', 'done_auto', 'routine_result']
// The summary's row holds the whole text (the watch reads it from there); a push carries only its first line.
const pushBody = (row: NoticeRow): string => (row.type === 'digest' ? (row.body.split('\n')[0] ?? row.body) : row.body)

export const needsYou = (type: NoticeType): boolean => NEEDS_YOU_TYPES.includes(type)

// The phone, the watch and Telegram: one decided notice, or several (a group sent together).
export class RemoteDelivery {
  private sentToPhone = new Set<string>() // approvals and questions already told on Telegram

  constructor(private deps: AttentionDeps) {}

  sendMany(items: { row: NoticeRow; channels: Channel[]; extra?: RemoteExtra }[]): void {
    // The iPhone relay: one request for everyone this notice calls (a notice is the same for all of them). A phone
    // only takes calls: one that is off or held to quiet gets nothing.
    const byNotice = new Map<string, { row: NoticeRow; to: string[] }>()
    for (const { row, channels } of items) {
      if (row.level !== 'call' || !channels.includes('phone')) continue
      const key = `${row.title}\n${row.body}\n${row.conversationId ?? ''}\n${row.threadId ?? ''}`
      const g = byNotice.get(key) ?? { row, to: [] }
      g.to.push(row.personId)
      byNotice.set(key, g)
    }
    for (const { row, to } of byNotice.values()) {
      const kind = legacyKind(row.type)
      const onlyCalls = (hash: string): boolean => {
        const d = this.deps.db.deviceAttention(hash)
        return d?.phone === false || d?.max === 'quiet'
      }
      void this.deps.push.send({ title: row.title, body: pushBody(row), ...(row.conversationId ? { conversationId: row.conversationId } : {}), ...(row.threadId ? { threadId: row.threadId } : {}), ...(kind ? { kind } : {}) }, to, onlyCalls)
    }
    for (const { row, channels, extra } of items) {
      if (channels.includes('watch')) this.watch(row, extra)
      if (channels.includes('telegram')) this.telegram(row, extra)
    }
  }

  private watch(row: NoticeRow, extra: RemoteExtra | undefined): void {
    const why = whyOf(row.type, row.reasons)
    const meta = { ...(row.meta ?? {}), type: row.type, level: row.level, why, noticeId: row.id }
    const off = (hash: string): boolean => this.deps.db.deviceAttention(hash)?.watch === false
    const capped = (hash: string): boolean => this.deps.db.deviceAttention(hash)?.max === 'quiet'
    const note = {
      title: row.title,
      body: WATCH_PREVIEW_TYPES.includes(row.type) && extra?.fullText ? watchPreview(extra.fullText) : pushBody(row), // after a restart the full text is gone: the row's body
      ...(row.conversationId ? { conversationId: row.conversationId } : {}),
      ...(row.agentId ? { agentId: row.agentId } : {}),
      ...(needsYou(row.type) ? { needsChanged: true } : {})
    }
    if (row.level !== 'call') {
      void this.deps.apns.send({ ...note, level: row.level, meta }, [row.personId], off)
      return
    }
    // A call: a watch held to quiet gets it passively (no sound), the others get the call. apns.send cannot vary a
    // payload per device, so each group is sent on its own.
    const call = { ...note, level: 'call' as const, ...(row.type === 'approval_risk' || (row.type === 'raised_hand' && row.inputs.urgent) ? { interruption: 'time-sensitive' as const } : {}), meta }
    void this.deps.apns.send(call, [row.personId], (h) => off(h) || capped(h))
    const passive = { ...note, level: 'quiet' as const, interruption: 'passive' as const, meta: { ...meta, level: 'quiet' as const } }
    void this.deps.apns.send(passive, [row.personId], (h) => off(h) || !capped(h))
  }

  // Only the owner's phone, only a call (spec: Telegram is the owner's).
  private telegram(row: NoticeRow, extra: RemoteExtra | undefined): void {
    const tg = this.deps.telegram()
    if (!tg || row.personId !== this.deps.ownerId() || row.level !== 'call') return
    const db = this.deps.db
    const name = (id?: string): string => (id ? db.agent(id)?.name : undefined) ?? L('core.attentionDeliver.agent')
    if (row.type === 'approval' || row.type === 'approval_risk') {
      const ap = extra?.telegram?.approval ?? (row.meta?.approvalId ? db.approval(row.meta.approvalId) : undefined)
      if (ap) {
        if (ap.state !== 'pending' || this.sentToPhone.has(ap.id)) return
        this.sentToPhone.add(ap.id)
        void tg.approvalAsked(ap, name(ap.agentId))
        return
      }
    } else if (row.type === 'question') {
      const q = extra?.telegram?.question ?? (row.meta?.messageId ? db.message(row.meta.messageId) : undefined)
      if (q) {
        if (this.sentToPhone.has(q.id)) return
        this.sentToPhone.add(q.id)
        const conv = db.conversation(q.conversationId)
        void tg.questionAsked(q, name(q.author.kind === 'agent' ? q.author.id : undefined), conv?.kind === 'channel' ? `#${conv.name}` : L('core.attentionDeliver.inTheDm'))
        return
      }
    }
    void tg.notice(row.title, extra?.fullText ?? row.body)
  }
}
