// Attention: when Tucano calls a person and when it stays quiet. The rule is one sentence: automatic
// work never calls the person; it only calls when the person has something to do. Everything here is
// pure (no node imports), so the core, the app and the watch server share one decide().
import { L } from './lang'
import type { NotifyMeta } from './watch'

export type Origin = 'person' | 'board' | 'routine' | 'agent' | 'outside'
export type NoticeType =
  | 'approval_risk' | 'approval' | 'question' | 'review_for_me' | 'delivery_for_me' | 'task_suggested'
  | 'raised_hand' | 'failed' | 'goal_alert' | 'account_limit' | 'mention' | 'direct_message' | 'done_mine' | 'done_auto' | 'routine_result' | 'digest' | 'task_waiting' | 'task_for_me' | 'card_done'
export const NOTICE_TYPES: readonly NoticeType[] = [
  'approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'task_suggested',
  'raised_hand', 'failed', 'goal_alert', 'account_limit', 'mention', 'direct_message', 'done_mine', 'done_auto', 'routine_result', 'digest', 'task_waiting', 'task_for_me', 'card_done'
]
// What waits on the person until they act (a key that stays open in their list).
export const NEEDS_YOU_TYPES: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'task_suggested', 'raised_hand', 'failed', 'goal_alert', 'account_limit', 'task_waiting', 'task_for_me']
// Of those, the ones that have something for the person to do (choose, check a delivery, answer whoever called them); the
// rest only ask them to look ("Dispensar o que não é decisão").
export const DECISION_TYPES: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'task_suggested', 'review_for_me', 'delivery_for_me', 'raised_hand']
// Of those, the ones that wait on an answer only this person can give: they leave the list by being answered. Any other
// row has an "OK" that takes only the notice off.
export const NEEDS_ANSWER: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me', 'task_suggested']

export type Level = 'call' | 'quiet' | 'off'
export type Channel = 'desktop' | 'phone' | 'watch' | 'telegram'
export type Reason =
  | 'preset' | 'override' | 'agent_priority' | 'agent_quiet' | 'muted' | 'quiet_hours' | 'presence' | 'batched' | 'jev' | 'raised'
  | 'budget' | 'channel_off' | 'device_off' | 'escalated' | 'cover' | 'floor' | 'automatic'
export type Preset = 'needs_me' | 'everything' | 'focus'
export type AgentLevel = 'priority' | 'normal' | 'quiet'
export interface Mute { kind: 'agent' | 'conversation' | 'type'; id: string; until: number | null } // null = until turned back on
export interface AttentionPrefs {
  preset: Preset
  types?: Partial<Record<NoticeType, Level>>
  agents?: Record<string, AgentLevel>
  mutes?: Mute[]
  quiet?: { from: string; to: string; tz: string; allow: NoticeType[] } | null // "HH:MM", IANA tz
  presence: boolean
  batchMinutes: 0 | 30 | 60 | 120 | 240
  channels: Record<Channel, boolean>
  sounds: boolean
  digest?: { at: string; tz: string } | null
  escalateHours: 0 | 2 | 4 | 8
  dismissed?: string[] // suggestion ids the person said "not now" to
}
export interface DeviceAttention { phone?: boolean; watch?: boolean; max?: 'call' | 'quiet' }

export const DEFAULT_PREFS: AttentionPrefs = {
  preset: 'needs_me',
  presence: true,
  batchMinutes: 0,
  channels: { desktop: true, phone: true, watch: true, telegram: true },
  sounds: true,
  quiet: null,
  digest: null,
  escalateHours: 4
}

const allAs = (level: Level): Record<NoticeType, Level> => Object.fromEntries(NOTICE_TYPES.map((t) => [t, level])) as Record<NoticeType, Level>
const preset = (call: NoticeType[], quiet: NoticeType[], rest: Level): Record<NoticeType, Level> => {
  const out = allAs(rest)
  for (const t of quiet) out[t] = 'quiet'
  for (const t of call) out[t] = 'call'
  return out
}
export const PRESETS: Record<Preset, Record<NoticeType, Level>> = {
  needs_me: preset(
    ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'task_for_me', 'raised_hand', 'failed', 'account_limit', 'direct_message', 'mention', 'done_mine', 'card_done'],
    ['task_suggested', 'goal_alert', 'digest', 'task_waiting'],
    'off'
  ),
  everything: allAs('call'),
  focus: { ...allAs('quiet'), approval_risk: 'call', question: 'call', raised_hand: 'call', card_done: 'call', done_auto: 'off', routine_result: 'off' }
}

// ---------- cleaning what comes from outside (an RPC, the watch's PUT) ----------

const MAX_MUTES = 200
const MAX_DISMISSED = 100
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isType = (v: unknown): v is NoticeType => typeof v === 'string' && (NOTICE_TYPES as readonly string[]).includes(v)
const isLevel = (v: unknown): v is Level => v === 'call' || v === 'quiet' || v === 'off'
const isAgentLevel = (v: unknown): v is AgentLevel => v === 'priority' || v === 'normal' || v === 'quiet'
const CHANNELS: readonly Channel[] = ['desktop', 'phone', 'watch', 'telegram']

const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function cleanQuiet(v: unknown): NonNullable<AttentionPrefs['quiet']> | null | undefined {
  if (v === null) return null
  if (!isObj(v)) return undefined
  if (typeof v['from'] !== 'string' || !HHMM.test(v['from']) || typeof v['to'] !== 'string' || !HHMM.test(v['to']) || !validTz(v['tz'])) return undefined
  const allow = Array.isArray(v['allow']) ? [...new Set(v['allow'].filter(isType))] : []
  return { from: v['from'], to: v['to'], tz: v['tz'], allow }
}

function cleanDigest(v: unknown): NonNullable<AttentionPrefs['digest']> | null | undefined {
  if (v === null) return null
  if (!isObj(v)) return undefined
  if (typeof v['at'] !== 'string' || !HHMM.test(v['at']) || !validTz(v['tz'])) return undefined
  return { at: v['at'], tz: v['tz'] }
}

function cleanMutes(v: unknown): Mute[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: Mute[] = []
  for (const m of v) {
    if (!isObj(m) || (m['kind'] !== 'agent' && m['kind'] !== 'conversation' && m['kind'] !== 'type')) continue
    if (typeof m['id'] !== 'string' || !m['id'] || m['id'].length > 200) continue
    if (m['kind'] === 'type' && !isType(m['id'])) continue
    const until = m['until'] === null ? null : typeof m['until'] === 'number' && Number.isFinite(m['until']) ? m['until'] : undefined
    if (until === undefined) continue
    out.push({ kind: m['kind'], id: m['id'], until })
    if (out.length >= MAX_MUTES) break
  }
  return out
}

// A patch (the keys the person changed) laid over `base`: every key checked, a wrong one ignored so the
// stored value stays, unknown keys dropped. A list too long is cut.
export function cleanAttentionPrefs(raw: unknown, base: AttentionPrefs = DEFAULT_PREFS): AttentionPrefs {
  const out: AttentionPrefs = { ...DEFAULT_PREFS, ...base, channels: { ...DEFAULT_PREFS.channels, ...base.channels } }
  if (!isObj(raw)) return out
  if (raw['preset'] === 'needs_me' || raw['preset'] === 'everything' || raw['preset'] === 'focus') out.preset = raw['preset']
  if (isObj(raw['types'])) {
    const types: Partial<Record<NoticeType, Level>> = Object.create(null) as Partial<Record<NoticeType, Level>>
    for (const [k, v] of Object.entries(raw['types'])) if (isType(k) && isLevel(v)) types[k] = v
    out.types = types
  }
  if (isObj(raw['agents'])) {
    const agents: Record<string, AgentLevel> = Object.create(null) as Record<string, AgentLevel>
    for (const [k, v] of Object.entries(raw['agents']).slice(0, 500)) if (k && k.length <= 200 && isAgentLevel(v)) agents[k] = v
    out.agents = agents
  }
  const mutes = cleanMutes(raw['mutes'])
  if (mutes) out.mutes = mutes
  if ('quiet' in raw) {
    const q = cleanQuiet(raw['quiet'])
    if (q !== undefined) out.quiet = q
  }
  if (typeof raw['presence'] === 'boolean') out.presence = raw['presence']
  if (raw['batchMinutes'] === 0 || raw['batchMinutes'] === 30 || raw['batchMinutes'] === 60 || raw['batchMinutes'] === 120 || raw['batchMinutes'] === 240) out.batchMinutes = raw['batchMinutes']
  if (isObj(raw['channels'])) for (const c of CHANNELS) if (typeof raw['channels'][c] === 'boolean') out.channels[c] = raw['channels'][c] as boolean
  if (typeof raw['sounds'] === 'boolean') out.sounds = raw['sounds']
  if ('digest' in raw) {
    const d = cleanDigest(raw['digest'])
    if (d !== undefined) out.digest = d
  }
  if (raw['escalateHours'] === 0 || raw['escalateHours'] === 2 || raw['escalateHours'] === 4 || raw['escalateHours'] === 8) out.escalateHours = raw['escalateHours']
  if (Array.isArray(raw['dismissed'])) out.dismissed = [...new Set(raw['dismissed'].filter((x): x is string => typeof x === 'string' && !!x && x.length <= 200))].slice(0, MAX_DISMISSED)
  return out
}

// Mutes that still hold (an end in the past is over).
export const activeMutes = (prefs: AttentionPrefs, now: number): Mute[] => (prefs.mutes ?? []).filter((m) => m.until === null || m.until > now)

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

// The minute of the day (0–1439) at `now` in a time zone, or undefined when the zone is unknown.
export function localMinutes(tz: string, now: number): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now))
    const h = Number(parts.find((p) => p.type === 'hour')?.value)
    const m = Number(parts.find((p) => p.type === 'minute')?.value)
    return Number.isFinite(h) && Number.isFinite(m) ? (h % 24) * 60 + m : undefined
  } catch {
    return undefined
  }
}

// Is it inside the person's quiet window? A window may cross midnight (22:00 to 07:00).
export function inPersonalQuiet(q: AttentionPrefs['quiet'], now: number): boolean {
  if (!q) return false
  const at = localMinutes(q.tz, now)
  if (at === undefined) return false
  const from = minutesOf(q.from)
  const to = minutesOf(q.to)
  if (from === to) return false
  return from < to ? at >= from && at < to : at >= from || at < to
}

// ---------- the decision ----------

export interface DecideInput {
  type: NoticeType
  origin: Origin
  agentId?: string
  conversationId?: string
  prefs: AttentionPrefs
  device?: DeviceAttention
  now: number
  viewingOnDesktop: boolean
  jevNeedsPerson?: boolean
  urgent?: boolean
  overBudget?: boolean
  available: Record<Channel, boolean>
}
export interface Decision {
  level: Level
  reasons: Reason[]
  channels: Channel[]
  holdMs: number
  batch: boolean
  sound: boolean
  interruption: 'passive' | 'active' | 'time-sensitive'
}

export const PRESENCE_HOLD_MS = 30_000

const STEP_UP: Record<Level, Level> = { off: 'quiet', quiet: 'call', call: 'call' }
const AUTOMATIC: readonly NoticeType[] = ['done_mine', 'done_auto', 'routine_result']
const KEEPS_CALLING_FROM_QUIET_AGENT: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'delivery_for_me']
const NOT_SILENCED_BY_AGENT_MUTE: readonly NoticeType[] = ['approval_risk', 'question']
const FLOORED: readonly NoticeType[] = ['approval_risk', 'question']

export function decide(i: DecideInput): Decision {
  const reasons: Reason[] = []
  const add = (r: Reason): void => {
    if (!reasons.includes(r)) reasons.push(r)
  }
  const { type, prefs } = i

  // 1. What the person (or the preset) says about this kind of notice. A choice the person made for this kind wins.
  const overridden = prefs.types && Object.hasOwn(prefs.types, type) ? prefs.types[type] : undefined
  let level: Level = overridden ?? PRESETS[prefs.preset][type]
  add(overridden ? 'override' : 'preset')

  // A mention from an agent, a routine or the board never calls: it arrives quiet (off stays off).
  if (type === 'mention' && i.origin !== 'person' && level === 'call') {
    level = 'quiet'
    add('automatic')
  }

  // 2. Upgrades: automatic work that Jev says needs the person (unless the person chose this kind); a raised hand,
  // which the preset never turns off. Over the day's budget it stops calling, but never switches off.
  if ((type === 'done_auto' || type === 'routine_result') && i.jevNeedsPerson && !overridden) {
    level = 'call'
    add('jev')
  }
  if (type === 'raised_hand') {
    if (i.overBudget) {
      if (level === 'call') {
        level = 'quiet'
        add('budget')
      }
    } else if (level === 'off' && !overridden) {
      level = 'quiet'
      add('raised')
    }
  }

  // 3. What the person said about this agent.
  const agentLevel = i.agentId && prefs.agents && Object.hasOwn(prefs.agents, i.agentId) ? prefs.agents[i.agentId] : undefined
  if (agentLevel === 'priority' && AUTOMATIC.includes(type)) {
    const lifted = STEP_UP[level]
    if (lifted !== level) {
      level = lifted
      add('agent_priority')
    }
  } else if (agentLevel === 'quiet' && !KEEPS_CALLING_FROM_QUIET_AGENT.includes(type) && level === 'call') {
    level = 'quiet'
    add('agent_quiet')
  }

  // 4. Mutes: an agent, a conversation or a kind of notice turned off. The two that cannot wait are not
  // silenced by an agent or a conversation (the floor below keeps them at quiet).
  const muted = activeMutes(prefs, i.now).some(
    (m) =>
      (m.kind === 'type' && m.id === type) ||
      (!NOT_SILENCED_BY_AGENT_MUTE.includes(type) && ((m.kind === 'agent' && !!i.agentId && m.id === i.agentId) || (m.kind === 'conversation' && !!i.conversationId && m.id === i.conversationId)))
  )
  if (muted) {
    level = 'off'
    add('muted')
  }

  // 5. The person's quiet hours: a call becomes quiet, unless this kind is allowed through.
  if (level === 'call' && prefs.quiet && !prefs.quiet.allow.includes(type) && inPersonalQuiet(prefs.quiet, i.now)) {
    level = 'quiet'
    add('quiet_hours')
  }

  // 6. Floor: a risk approval and a question are never lost.
  if (FLOORED.includes(type) && level === 'off') {
    level = 'quiet'
    add('floor')
  }

  // 7. Presence: already on the desktop, so the phone and the watch wait a moment.
  let holdMs = 0
  if (level === 'call' && prefs.presence && i.viewingOnDesktop) {
    holdMs = PRESENCE_HOLD_MS
    add('presence')
  }

  // 8. Batch: quiet notices on the phone and the watch come together.
  let batch = false
  if (level === 'quiet' && prefs.batchMinutes > 0) {
    batch = true
    add('batched')
  }

  // 9. Channels: what the person turned on, what this device allows, what is connected.
  const capped = level === 'call' && i.device?.max === 'quiet'
  const wanted: Channel[] = level === 'call' ? [...CHANNELS] : level === 'quiet' ? ['watch'] : []
  const channels: Channel[] = []
  for (const c of wanted) {
    if (!prefs.channels[c] || !i.available[c]) {
      add('channel_off')
      continue
    }
    if ((c === 'phone' && i.device?.phone === false) || (c === 'watch' && i.device?.watch === false)) {
      add('device_off')
      continue
    }
    // The device holds calls to quiet: the phone cannot be silent, so it gets nothing; the watch gets it passively.
    if (capped && c === 'phone') {
      add('device_off')
      continue
    }
    channels.push(c)
  }

  const interruption: Decision['interruption'] =
    level === 'call' && !capped ? (type === 'approval_risk' || (type === 'raised_hand' && i.urgent) ? 'time-sensitive' : 'active') : 'passive'
  return { level, reasons, channels, holdMs, batch, sound: level === 'call' && !capped && prefs.sounds, interruption }
}

// ---------- the person's list ----------

// What a card of the new board waits on the person for: `ok` the whole card, `step_ok` a subtask handed in, `steps` what
// is theirs to do, `suggested` a yes or no; the last three only ask them to look into it.
export type NeedKind = 'ok' | 'step_ok' | 'steps' | 'suggested' | 'stuck' | 'no_lead' | 'asker_out'
// Screens read this, never the key. The titles are bare names (the item's own title is a sentence), only as far as this
// person may read them. `asker_out` is about someone who lost the board: there is no card.
export type FlowNeed =
  | { mine: Exclude<NeedKind, 'asker_out'>; boardId: string; id: string; title: string; stepId?: string; stepTitle?: string }
  | { mine: 'asker_out'; boardId: string; id?: undefined }

// One thing that waits on the person (their "needs you" list: the app's inbox and the watch).
export interface AttentionItem {
  id: string
  type: NoticeType
  agentId?: string
  title: string
  why?: string
  at: number
  rank: number
  ref: string
  risk?: boolean
  detail?: string
  conversationId?: string
  noticeId?: string
  card?: FlowNeed // a row of the new board
}

// A row of notice_log: one notice and how it was decided.
export interface NoticeRow {
  id: string
  personId: string
  at: number
  type: NoticeType
  origin: Origin
  agentId?: string
  conversationId?: string
  threadId?: string
  title: string
  body: string
  key?: string
  level: Level
  reasons: Reason[]
  inputs: { jev?: boolean; urgent?: boolean; viewing?: boolean; overBudget?: boolean }
  channels: Channel[]
  meta?: NotifyMeta
  holdUntil?: number
  batch: boolean
  sentAt?: number
  escalated: boolean
  actedAt?: number
  readAt?: number
}

// ---------- words ----------

export function typeLabel(t: NoticeType): string {
  switch (t) {
    case 'approval_risk': return L('shared.attention.riskyApproval')
    case 'approval': return L('shared.attention.approval')
    case 'question': return L('shared.attention.question')
    case 'review_for_me': return L('shared.attention.waitingForYourApproval')
    case 'delivery_for_me': return L('shared.attention.deliveryWaitingForYou')
    case 'task_suggested': return L('shared.attention.suggestedTask')
    case 'raised_hand': return L('shared.attention.agentCalledYou')
    case 'task_waiting': return L('shared.attention.stuckTask')
    case 'task_for_me': return L('shared.attention.taskForYou')
    case 'failed': return L('shared.attention.somethingWentWrong')
    case 'goal_alert': return L('shared.attention.goalWithABadSign')
    case 'account_limit': return L('shared.attention.accountNearItsLimit')
    case 'mention': return L('shared.attention.mention')
    case 'direct_message': return L('shared.attention.directMessage')
    case 'card_done': return L('shared.attention.cardDone')
    case 'done_mine': return L('shared.attention.finishedWhatYouAsked')
    case 'done_auto': return L('shared.attention.finishedAutomaticWork')
    case 'routine_result': return L('shared.attention.routineResult')
    case 'digest': return L('shared.attention.dailySummary')
  }
}

export function reasonWords(r: Reason): string {
  switch (r) {
    case 'preset': return L('shared.attention.thatIsWhatYourNotification')
    case 'override': return L('shared.attention.youChoseHowToReceiveThis')
    case 'agent_priority': return L('shared.attention.thisAgentIsSetAsAPriority')
    case 'agent_quiet': return L('shared.attention.thisAgentIsSetAsQuietFor')
    case 'muted': return L('shared.attention.youMutedThis')
    case 'quiet_hours': return L('shared.attention.itIsDuringYourQuietHours')
    case 'presence': return L('shared.attention.youWereAtTheComputerSoThe')
    case 'batched': return L('shared.attention.quietNoticesArriveTogether')
    case 'jev': return L('shared.attention.jevSawThatThisNeedsYou')
    case 'raised': return L('shared.attention.agentRaisedAHandThisIsNever')
    case 'budget': return L('shared.attention.thisAgentHasAlreadyCalled')
    case 'channel_off': return L('shared.attention.notificationChannelIsTurned')
    case 'device_off': return L('shared.attention.thisDeviceIsSetNotToReceive')
    case 'escalated': return L('shared.attention.itWaitedForYouAndWasAnnounced')
    case 'cover': return L('shared.attention.youWereAwaySoWhoeverCovers')
    case 'floor': return L('shared.attention.riskyApprovalsAndQuestions')
    case 'automatic': return L('shared.attention.automaticMentionItArrives')
  }
}

export function levelLabel(l: Level): string {
  return l === 'call' ? L('shared.attention.call') : l === 'quiet' ? L('shared.attention.quiet') : L('shared.attention.off')
}

// What the core hands the notifier (src/core/attention.ts) for one notice; the notifier decides, per person,
// whether and where it is delivered. `key` dedupes a state that must be told once; `noNews` is a routine's
// "Sem novidade.": nothing is logged, kept or counted.
export interface NoticeInput {
  type: NoticeType
  origin: Origin
  title: string
  body: string
  fullText?: string
  conversationId?: string
  threadId?: string
  page?: 'skills' | 'needs' // where a click goes when it has no conversation or card; needs: all that waits on the person
  to?: string[]
  meta?: NotifyMeta
  agentId?: string
  key?: string
  replyId?: string
  urgent?: boolean
  noNews?: boolean
  routine?: boolean
  telegram?: { approval?: import('./types').Approval; question?: import('./types').Message }
}
