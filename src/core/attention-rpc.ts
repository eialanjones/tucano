// The attention RPCs and the watch routes as plain helpers: the person's settings, their devices, mutes, "why did I
// get this", the week's numbers, "what if", and the suggestions. Each takes (deps, person, params) and only ever
// touches that person's own rows; the wiring in index.ts and the watch server calls these.
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import { cleanAttentionPrefs, decide, reasonWords, typeLabel, type AttentionPrefs, type Channel, type DeviceAttention, type Level, type NoticeRow, type NoticeType } from '../shared/attention'
import type { Person } from '../shared/types'
import type { Db } from './db'
import type { People } from './people'

export interface RpcDeps {
  db: Db
  people: Pick<People, 'canSeeFrom' | 'agentHidden'> // the list's visibility checks: a stored notice is shown only while its conversation is the person's and its agent is not hidden from them
  prefsOf: (personId: string) => AttentionPrefs
  available?: () => Record<Channel, boolean> // which channels are connected right now
  now?: () => number
}

const DAY = 86_400_000
const WEEK = 7 * DAY
const nowOf = (d: Pick<RpcDeps, 'now'>): number => d.now?.() ?? Date.now()
const ALL_ON: Record<Channel, boolean> = { desktop: true, phone: true, watch: true, telegram: true }

// ---------- settings and devices ----------

export function getPrefs(deps: RpcDeps, person: Person): { prefs: AttentionPrefs; devices: { id: string; label?: string; override?: DeviceAttention }[]; available: Record<Channel, boolean> } {
  const devices = deps.db.personKeys(person.id).map((k) => {
    const override = deps.db.deviceAttention(k.hash)
    return { id: k.hash, ...(k.label ? { label: k.label } : {}), ...(override ? { override } : {}) }
  })
  return { prefs: deps.prefsOf(person.id), devices, available: deps.available?.() ?? ALL_ON }
}

export function setPrefs(deps: RpcDeps, person: Person, patch: Partial<AttentionPrefs>): AttentionPrefs {
  const next = cleanAttentionPrefs(patch, deps.prefsOf(person.id))
  deps.db.setAttentionPrefs(person.id, next)
  return next
}

// Only the person's own key: someone else's hash looks like one that is gone.
export function setDevice(deps: RpcDeps, person: Person, p: { id: string; override: DeviceAttention | null }): void {
  if (!deps.db.personKeys(person.id).some((k) => k.hash === p.id)) throw new UserError(L('Esse aparelho não é seu.', 'That device is not yours.'))
  const o = p.override
  const clean: DeviceAttention = {
    ...(o && typeof o.phone === 'boolean' ? { phone: o.phone } : {}),
    ...(o && typeof o.watch === 'boolean' ? { watch: o.watch } : {}),
    ...(o && (o.max === 'call' || o.max === 'quiet') ? { max: o.max } : {})
  }
  deps.db.setDeviceAttention(p.id, Object.keys(clean).length ? clean : null)
}

// ---------- mutes ----------

// The wall clock of `ms` in a zone, read as if it were UTC.
function wall(tz: string, ms: number): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const n = (t: string): number => Number(p.find((x) => x.type === t)?.value)
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'))
}

// The next 07:00 on the wall of `tz` (the server's own zone when unset or unknown).
export function nextMorning(tz: string | undefined, now: number): number {
  let zone = tz
  try {
    if (zone) new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    zone = undefined
  }
  zone ??= Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = new Date(wall(zone, now))
  const at = (dayOffset: number): number => {
    const guess = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + dayOffset, 7, 0)
    const first = guess - (wall(zone!, guess) - guess)
    return guess - (wall(zone!, first) - first) // twice, for a day the clocks change
  }
  const t = at(0)
  return t > now ? t : at(1)
}

export function mute(deps: RpcDeps, person: Person, p: { kind: 'agent' | 'conversation' | 'type'; id: string; for: '1h' | 'tomorrow' | 'forever' | null }): AttentionPrefs {
  const now = nowOf(deps)
  const prefs = deps.prefsOf(person.id)
  const rest = (prefs.mutes ?? []).filter((m) => !(m.kind === p.kind && m.id === p.id) && (m.until === null || m.until > now))
  const until = p.for === '1h' ? now + 3_600_000 : p.for === 'tomorrow' ? nextMorning(prefs.quiet?.tz, now) : null
  const mutes = p.for === null ? rest : [{ kind: p.kind, id: p.id, until }, ...rest]
  const next = cleanAttentionPrefs({ mutes }, prefs)
  deps.db.setAttentionPrefs(person.id, next)
  return next
}

// ---------- why, recent, stats ----------

const CHANNEL_WORDS: Record<Channel, () => string> = {
  desktop: () => L('no computador', 'on the computer'),
  phone: () => L('no celular', 'on the phone'),
  watch: () => L('no relógio', 'on the watch'),
  telegram: () => L('no Telegram', 'on Telegram')
}
const gone = (): UserError => new UserError(L('Esse aviso não existe mais.', 'That notice no longer exists.'))

function deliveredWords(r: NoticeRow): string {
  if (r.level === 'off') return L('Não foi enviado a lugar nenhum: ficou só no registro.', 'It was not sent anywhere: it stayed in the log only.')
  if (r.sentAt === undefined) return r.batch ? L('Está esperando para chegar junto com outros avisos quietos.', 'It is waiting to arrive together with other quiet notices.') : L('Está esperando um instante antes de ser enviado.', 'It is waiting a moment before it is sent.')
  if (r.channels.length) return L(`Foi enviado ${r.channels.map((c) => CHANNEL_WORDS[c]()).join(', ')}.`, `It was sent ${r.channels.map((c) => CHANNEL_WORDS[c]()).join(', ')}.`)
  return r.level === 'quiet' ? L('Não tocou o celular: ficou só na lista do app.', 'It did not buzz your phone: it stayed in the app list only.') : L('Não foi enviado a nenhum aparelho.', 'It was not sent to any device.')
}

export function why(deps: RpcDeps, person: Person, p: { id: string }): { notice: NoticeRow; words: string[] } {
  const notice = deps.db.notice(p.id)
  if (!notice || notice.personId !== person.id || !deps.people.canSeeFrom(person, notice.conversationId)) throw gone()
  const words = [L(`Este aviso é do tipo "${typeLabel(notice.type)}".`, `This notice is of the kind "${typeLabel(notice.type)}".`), ...notice.reasons.map(reasonWords), deliveredWords(notice)]
  return { notice, words }
}

// Only the notices whose conversation the person can still see (access that went away takes its notices with it).
export function recent(deps: RpcDeps, person: Person, p: { before?: number }): NoticeRow[] {
  return deps.db.noticesFor(person.id, { ...(p.before !== undefined ? { before: p.before } : {}), limit: 30 }).filter((r) => r.key !== 'baseline' && deps.people.canSeeFrom(person, r.conversationId))
}

// How many distinct days the rows cover (the log may be younger than a week).
const daysOf = (rows: NoticeRow[]): number => Math.min(7, new Set(rows.map((r) => Math.floor(r.at / DAY))).size)

export function stats(deps: RpcDeps, person: Person): { days: number; byType: Partial<Record<NoticeType, { call: number; quiet: number; off: number }>> } {
  const rows = deps.db.noticesSince(person.id, nowOf(deps) - WEEK).filter((r) => r.key !== 'baseline')
  const byType: Partial<Record<NoticeType, { call: number; quiet: number; off: number }>> = {}
  for (const r of rows) {
    const t = (byType[r.type] ??= { call: 0, quiet: 0, off: 0 })
    t[r.level]++
  }
  return { days: daysOf(rows), byType }
}

// The last week's notices decided again with other settings, each with what it was decided on then.
export function whatIf(deps: RpcDeps, person: Person, p: { prefs: Partial<AttentionPrefs> }): { days: number; before: number; after: number } {
  const rows = deps.db.noticesSince(person.id, nowOf(deps) - WEEK).filter((r) => r.key !== 'baseline')
  const candidate = cleanAttentionPrefs(p.prefs, deps.prefsOf(person.id))
  let before = 0
  let after = 0
  for (const r of rows) {
    if (r.level === 'call') before++
    const d = decide({
      type: r.type,
      origin: r.origin,
      ...(r.agentId ? { agentId: r.agentId } : {}),
      ...(r.conversationId ? { conversationId: r.conversationId } : {}),
      prefs: candidate,
      now: r.at,
      viewingOnDesktop: r.inputs.viewing === true,
      ...(r.inputs.jev ? { jevNeedsPerson: true } : {}),
      ...(r.inputs.urgent ? { urgent: true } : {}),
      ...(r.inputs.overBudget ? { overBudget: true } : {}),
      available: ALL_ON
    })
    if (d.level === 'call') after++
  }
  return { days: daysOf(rows), before, after }
}

// ---------- suggestions ----------

const QUICK_MS = 10 * 60_000
const QUIET_AGENT_MIN_CALLS = 10
const QUIET_AGENT_MAX_SHARE = 0.1

// Rule 1: an agent that called a lot and that the person almost never opened right away. (The routine rule is
// left out: nothing logs routine runs cheaply enough.)
export function suggestions(deps: RpcDeps, person: Person): { id: string; kind: 'agent_quiet' | 'routine_mute'; targetId: string; words: string }[] {
  const prefs = deps.prefsOf(person.id)
  const dismissed = new Set(prefs.dismissed ?? [])
  const calls = new Map<string, { n: number; quick: number }>()
  for (const r of deps.db.noticesSince(person.id, nowOf(deps) - WEEK).filter((r) => r.key !== 'baseline')) {
    // Only an agent this person can see, from a conversation they can see: never named otherwise.
    if (r.level !== 'call' || !r.agentId || !deps.people.canSeeFrom(person, r.conversationId) || deps.people.agentHidden(person, r.agentId)) continue
    const c = calls.get(r.agentId) ?? { n: 0, quick: 0 }
    c.n++
    const seen = Math.min(r.readAt ?? Infinity, r.actedAt ?? Infinity)
    if (seen - r.at <= QUICK_MS) c.quick++
    calls.set(r.agentId, c)
  }
  const out: { id: string; kind: 'agent_quiet'; targetId: string; words: string; n: number }[] = []
  for (const [agentId, c] of calls) {
    const id = `agent_quiet:${agentId}`
    const set = prefs.agents && Object.hasOwn(prefs.agents, agentId) ? prefs.agents[agentId] : undefined
    if (c.n < QUIET_AGENT_MIN_CALLS || c.quick / c.n >= QUIET_AGENT_MAX_SHARE || set === 'quiet' || dismissed.has(id)) continue
    const name = deps.db.agent(agentId)?.name
    if (!name) continue
    out.push({
      id,
      kind: 'agent_quiet',
      targetId: agentId,
      words: L(`Você abriu na hora ${c.quick} dos ${c.n} avisos do ${name} nesta semana. Deixar o ${name} quieto?`, `You opened ${c.quick} of ${name}'s ${c.n} notices right away this week. Make ${name} quiet?`),
      n: c.n
    })
  }
  return out.sort((a, b) => b.n - a.n).slice(0, 3).map(({ n: _n, ...s }) => s)
}

export function dismiss(deps: RpcDeps, person: Person, p: { id: string }): void {
  const prefs = deps.prefsOf(person.id)
  const dismissed = [...(prefs.dismissed ?? []).filter((x) => x !== p.id), p.id].slice(-100)
  deps.db.setAttentionPrefs(person.id, cleanAttentionPrefs({ dismissed }, prefs))
}

// ---------- the watch ----------

// What reached the person in the last week (not the ones switched off), by kind.
export function weekCounts(deps: Pick<RpcDeps, 'db' | 'now'>, personId: string): Partial<Record<NoticeType, number>> {
  const out: Partial<Record<NoticeType, number>> = {}
  for (const s of deps.db.noticeStats(personId, nowOf(deps) - WEEK)) if ((s.level as Level) !== 'off') out[s.type] = (out[s.type] ?? 0) + s.n
  return out
}
