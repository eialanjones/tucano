// The one path every notice takes (the rule: automatic work never calls the person; it only calls when the
// person has something to do). notice() works out who it is for, asks decide() (src/shared/attention.ts) per
// person, writes a row in notice_log with the reasons, and delivers: the desktop through toMain, the phone, the
// watch and Telegram through attention-deliver.ts. A call while the person is at the computer waits a moment on
// the phone and the watch; quiet ones may come together (tick()).
import { randomUUID } from 'node:crypto'
import { DEFAULT_PREFS, NEEDS_YOU_TYPES, decide, inPersonalQuiet, type AttentionPrefs, type Channel, type DeviceAttention, type Level, type NoticeInput, type NoticeRow, type NoticeType, type Reason } from '../shared/attention'
import { inChannel } from '../shared/types'
import type { NotifyMeta } from '../shared/watch'
import { RemoteDelivery, batchSummary, legacyKind, mergeDevices, whyOf, type AttentionDeps, type RemoteExtra } from './attention-deliver'
import { dmOwner } from './people'
import { isAdmin } from './policy-people'
import { raiseLimit } from './raise-hand'

export type { AttentionDeps, ToMainNotice } from './attention-deliver'

const JEV_CAP_MS = 4000
const MAX_HOLD_AGE_MS = 10 * 60_000 // a held notice older than this (the app was off) is dropped
const MESSAGE_TYPES: readonly NoticeType[] = ['question', 'mention', 'direct_message', 'done_mine', 'done_auto', 'routine_result']
const KEPT_REPLY_TYPES: readonly NoticeType[] = ['done_mine', 'done_auto', 'routine_result']

export class Attention {
  private remote: RemoteDelivery
  private timers = new Map<string, NodeJS.Timeout>() // presence holds, by notice id
  private inboxDirty = false

  // Many notices in one tick make one inbox event (the next turn of the event loop).
  private emitInbox(): void {
    if (this.inboxDirty) return
    this.inboxDirty = true
    queueMicrotask(() => {
      this.inboxDirty = false
      this.deps.emitInbox()
    })
  }

  constructor(private deps: AttentionDeps) {
    this.remote = new RemoteDelivery(deps)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  // A person's settings: what they saved, or the defaults with the old sounds switch.
  prefsOf(personId: string): AttentionPrefs {
    return this.deps.db.attentionPrefs(personId) ?? { ...DEFAULT_PREFS, channels: { ...DEFAULT_PREFS.channels }, sounds: this.deps.legacySounds(personId) }
  }

  // ---------- who ----------

  // A DM's news is its person's; a closed channel's, its members' (never past them, whoever it was meant for).
  // Unset: it is not known who (the host's to decide), as before.
  private notifyTo(conversationId: string | undefined, to: string[] | undefined): string[] | undefined {
    const c = conversationId ? this.deps.db.conversationOwner(conversationId) : undefined
    const dm = c && dmOwner(c, this.deps.db.ownerId())
    if (dm) return to ?? [dm]
    if (c?.people) return to ? to.filter((id) => inChannel(c, id)) : c.people.map((p) => p.id)
    return to
  }

  // Who may know a notice, on any channel: an approval, who can see and decide it; a question, who can see its
  // conversation (a question with no conversation is for whoever it is addressed to); finished work, who can see
  // its conversation and its agent; a skill and an account limit, the admins (a cover's nudge is already scrubbed).
  private mayKnow(personId: string, n: NoticeInput, cover: boolean): boolean {
    const { db, people } = this.deps
    const person = db.person(personId)
    if (!person) return false
    const meta: NotifyMeta = n.meta ?? {}
    if (meta.skillId) return isAdmin(person)
    if (n.type === 'account_limit' && !cover && !isAdmin(person)) return false
    if (meta.approvalId) {
      const approval = db.approval(meta.approvalId)
      return !!approval && people.canSeeApproval(person, approval) && people.canDecide(person, approval)
    }
    if (meta.messageId) return people.canSeeFrom(person, n.conversationId)
    const agentId = meta.agentId ?? n.agentId
    if (agentId) return people.canSeeFrom(person, n.conversationId) && this.deps.agentsFor(personId).includes(agentId)
    return n.conversationId ? people.canSeeFrom(person, n.conversationId) : true
  }

  private deviceOf(personId: string): DeviceAttention | undefined {
    const { db } = this.deps
    return mergeDevices(
      db.pushTargets([personId]).map((t) => db.deviceAttention(t.hash)),
      db.apnsTargets([personId]).map((t) => db.deviceAttention(t.hash))
    )
  }

  // ---------- the entry ----------

  // `extra`: reasons the caller adds (an escalation says 'escalated', a cover 'cover').
  notice(n: NoticeInput, extra: Reason[] = []): void {
    if (n.noNews) return
    const { db } = this.deps
    const named = this.notifyTo(n.conversationId, n.to)
    // Who may know it, once: a person who may not see it gets no row and no channel at all.
    const cover = extra.includes('cover')
    const who = (named ?? db.people().map((p) => p.id)).filter((id) => this.mayKnow(id, n, cover))
    // The reply is kept for the watch's inbox whatever the level: it is what the person reads later.
    if (n.replyId && KEPT_REPLY_TYPES.includes(n.type)) {
      try {
        const targets = (named ?? n.to ?? []).filter((id) => this.mayKnow(id, n, cover))
        db.keepReply(n.replyId, targets, n.type === 'routine_result' || !!n.routine, n.conversationId ? targets.filter((p) => this.deps.viewing.get(p) === n.conversationId) : [])
      } catch (e) {
        console.error('[inbox]', e instanceof Error ? e.message : 'failed')
      }
    }
    // An answer to a watch ask is tied to it here, once, whatever its level: the watch stops showing it as working.
    if (this.deps.watchAsk && (n.type === 'done_mine' || n.type === 'done_auto' || n.type === 'failed') && (n.replyId || n.meta?.replyId || n.meta?.askId)) {
      try {
        n = { ...n, meta: this.deps.watchAsk({ ...(n.meta ?? {}), ...(n.replyId ? { replyId: n.replyId } : {}) }, n.conversationId, who) }
      } catch (e) {
        console.error('[watch-ask]', e instanceof Error ? e.message : 'failed')
      }
    }
    const text = n.fullText ?? n.body
    const askJev =
      (n.type === 'done_auto' || n.type === 'routine_result') && !!this.deps.needsPerson && !!text && who.some((id) => this.decideFor(n, id, undefined, extra).d.level !== 'call')
    if (!askJev) return this.process(n, who, undefined, extra)
    // Jev is asked before the row is written (one row per person, logged once); never blocks the caller.
    let capTimer: NodeJS.Timeout | undefined
    const cap = new Promise<undefined>((resolve) => (capTimer = setTimeout(() => resolve(undefined), JEV_CAP_MS)))
    void Promise.race([this.deps.needsPerson!(text).catch(() => undefined), cap])
      .then((j) => {
        clearTimeout(capTimer)
        this.process(n, who, j, extra)
      })
      .catch((e) => console.error('[attention]', e instanceof Error ? e.message : 'failed'))
  }

  private decideFor(n: NoticeInput, personId: string, jev: boolean | undefined, extra: Reason[]): { d: ReturnType<typeof decide>; inputs: NoticeRow['inputs'] } {
    const { db, viewing } = this.deps
    const now = this.now()
    const viewingNow = !!n.conversationId && viewing.get(personId) === n.conversationId
    let overBudget = false
    if (n.type === 'raised_hand' && n.agentId) {
      const day = new Date(now)
      day.setHours(0, 0, 0, 0)
      overBudget = db.raisesToday(n.agentId, personId, day.getTime()) >= raiseLimit(db.agents(), n.agentId)
    }
    const device = this.deviceOf(personId)
    const d = decide({
      type: n.type,
      origin: n.origin,
      ...(n.agentId ? { agentId: n.agentId } : {}),
      ...(n.conversationId ? { conversationId: n.conversationId } : {}),
      prefs: this.prefsOf(personId),
      ...(device ? { device } : {}),
      now,
      viewingOnDesktop: viewingNow,
      ...(jev !== undefined ? { jevNeedsPerson: jev } : {}),
      ...(n.urgent !== undefined ? { urgent: n.urgent } : {}),
      overBudget,
      available: this.deps.available()
    })
    for (const r of extra) if (!d.reasons.includes(r)) d.reasons.push(r)
    return { d, inputs: { jev: jev === true, urgent: !!n.urgent, viewing: viewingNow, overBudget } }
  }

  private process(n: NoticeInput, who: string[], jev: boolean | undefined, extra: Reason[]): void {
    const { db } = this.deps
    const now = this.now()
    const groups = new Map<string, { level: Level; sound: boolean; ids: string[]; noticeId?: string }>()
    const remote: { row: NoticeRow; channels: Channel[]; extra: RemoteExtra }[] = []
    let logged = false
    for (const personId of who) {
      if (!db.person(personId)) continue
      const { d, inputs } = this.decideFor(n, personId, jev, extra)
      const channels: Channel[] = d.channels
      const reasons = [...d.reasons]
      // Quiet hours: what was only quiet waits for the end of the silence, then comes in one summary.
      // A digest is never batched: it is the summary itself, and it goes when it is due.
      const batch = (d.batch || (d.level === 'quiet' && d.reasons.includes('quiet_hours') && channels.includes('watch'))) && n.type !== 'digest'
      if (batch && !reasons.includes('batched')) reasons.push('batched')
      const wide = channels.filter((c) => c !== 'desktop')
      const holdMs = d.holdMs > 0 && wide.length ? d.holdMs : 0
      const row: NoticeRow = {
        id: randomUUID(),
        personId,
        at: now,
        type: n.type,
        origin: n.origin,
        ...(n.agentId ? { agentId: n.agentId } : {}),
        ...(n.conversationId ? { conversationId: n.conversationId } : {}),
        ...(n.threadId ? { threadId: n.threadId } : {}),
        title: n.title,
        body: n.type === 'digest' && n.fullText ? n.fullText : n.body, // the watch reads the summary's whole text from the row (watch.ts digestRow)
        ...(n.key ? { key: n.key } : {}),
        level: d.level,
        reasons,
        inputs,
        channels,
        ...(n.meta ? { meta: n.meta } : {}),
        ...(holdMs ? { holdUntil: now + holdMs } : {}),
        batch,
        escalated: false
      }
      if (!db.logNotice(row)) continue // already told (the same key)
      logged = true
      const extras: RemoteExtra = { ...(n.fullText ? { fullText: n.fullText } : {}), ...(n.telegram ? { telegram: n.telegram } : {}) }
      if (d.level === 'call' && channels.includes('desktop')) {
        const g = groups.get(`${d.level}|${d.sound}`) ?? { level: d.level, sound: d.sound, ids: [] }
        g.ids.push(personId)
        g.noticeId = g.ids.length === 1 ? row.id : undefined
        groups.set(`${d.level}|${d.sound}`, g)
      }
      if (d.level === 'off') continue
      if (batch) continue // tick() sends it with the others
      if (holdMs) {
        this.hold(row, extras, holdMs)
        continue
      }
      db.noticeSent(row.id, channels, now)
      if (wide.length) remote.push({ row, channels: wide, extra: extras })
    }
    const kind = legacyKind(n.type)
    for (const g of groups.values()) {
      this.deps.toMain({
        type: 'notify',
        title: n.title,
        body: n.body,
        ...(n.conversationId ? { conversationId: n.conversationId } : {}),
        ...(n.threadId ? { threadId: n.threadId } : {}),
        ...(kind ? { kind } : {}),
        ...(n.page ? { page: n.page } : {}),
        ...(n.meta?.cardId ? { cardId: n.meta.cardId } : {}),
        to: g.ids,
        sound: g.sound,
        level: g.level,
        noticeType: n.type,
        ...(g.noticeId ? { noticeId: g.noticeId } : {})
      })
    }
    if (remote.length) this.remote.sendMany(remote)
    if (logged) this.emitInbox()
  }

  // ---------- presence hold ----------

  private hold(row: NoticeRow, extra: RemoteExtra, ms: number): void {
    const timer = setTimeout(() => this.fire(row.id, extra), ms)
    this.timers.set(row.id, timer)
  }

  // Did the person read it already on the computer?
  private readNow(row: NoticeRow): boolean {
    if (row.readAt !== undefined || row.actedAt !== undefined) return true
    if (row.conversationId && this.deps.viewing.get(row.personId) === row.conversationId) return true
    return !!row.conversationId && MESSAGE_TYPES.includes(row.type) && this.deps.db.conversation(row.conversationId, row.personId)?.unread === 0
  }

  private fire(id: string, extra: RemoteExtra = {}): void {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    const { db } = this.deps
    const row = db.notice(id)
    if (!row || row.sentAt !== undefined || row.level === 'off') return
    const now = this.now()
    if (now - row.at > MAX_HOLD_AGE_MS) return db.noticeSent(id, [], now)
    if (this.readNow(row)) return db.noticeSent(id, ['desktop'], now)
    db.noticeSent(id, row.channels, now) // first, so a second look (tick) does not send it again
    const wide = row.channels.filter((c) => c !== 'desktop')
    if (wide.length) this.remote.sendMany([{ row, channels: wide, extra }])
  }

  // ---------- every minute ----------

  tick(now: number = this.now()): void {
    const { db } = this.deps
    // Holds left over from before a restart (the ones with a timer are on their way).
    for (const row of db.pendingHeld(now)) if (!this.timers.has(row.id)) this.fire(row.id)
    // Quiet ones that came together: one passive push for the watch, once the person's interval has passed
    // and their quiet hours are over.
    for (const p of db.people()) {
      const rows = db.pendingBatch(p.id)
      if (!rows.length) continue
      const prefs = this.prefsOf(p.id)
      if (inPersonalQuiet(prefs.quiet, now)) continue
      if (rows[0]!.at > now - prefs.batchMinutes * 60_000) continue
      this.flushBatch(p.id, rows, now)
    }
  }

  private flushBatch(personId: string, rows: NoticeRow[], now: number): void {
    const { db } = this.deps
    const toWatch = rows.filter((r) => r.channels.includes('watch') && r.readAt === undefined && r.actedAt === undefined)
    for (const r of rows) db.noticeSent(r.id, toWatch.includes(r) ? ['watch'] : [], now)
    if (!toWatch.length) return
    const { title, body } = batchSummary(toWatch, (id) => db.agent(id)?.name)
    // The summary has a row of its own (no key), so "Por que recebi isto?" and the digest reply work on it.
    const noticeId = randomUUID()
    const reasons: Reason[] = ['batched']
    db.logNotice({ id: noticeId, personId, at: now, type: 'digest', origin: 'board', title, body, level: 'quiet', reasons, inputs: {}, channels: ['watch'], batch: false, sentAt: now, escalated: true })
    this.emitInbox()
    void this.deps.apns.send(
      { title, body, level: 'quiet', interruption: 'passive', needsChanged: toWatch.some((r) => NEEDS_YOU_TYPES.includes(r.type)), meta: { type: 'digest', level: 'quiet', why: whyOf('digest', reasons), noticeId } },
      [personId],
      (hash) => db.deviceAttention(hash)?.watch === false
    )
  }

  // Nothing waits in a timer after this.
  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }
}
