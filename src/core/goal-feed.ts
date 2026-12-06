// A goal fed by a source (docs/goal-feed.md): a system that knows the facts posts its numbers here, and the goal
// shows them. The door is open to a program, not a person, so it trusts nothing: the key is checked, and what comes
// in is rebuilt field by field (never stored as sent). The app never marks such a goal reached by itself, because
// the number can be 0 one day and 30 the next; it writes one reading per finished day and opens a board task
// for each new occurrence of a problem, so someone owns it the same hour.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { L } from '../shared/lang'
import type { FeedDay, FeedItem, FeedItemState, FeedMark, FeedSignal, FeedSignalState, Goal, GoalFeed, GoalFeedState, Reading } from '../shared/goals'
import type { Task } from '../shared/types'
import type { Db } from './db'
import type { GoalDeps } from './goals'
import { topPosition } from './task-tools'

// What is kept per goal: the feed as the screen reads it, plus the latest `since` handled per item (internal).
type Stored = GoalFeedState & { seen: Record<string, string> }

const MAX_DAYS = 60
const MAX_ITEMS = 50
const MAX_NOISE = 20
const MAX_SIGNALS = 20
const MAX_MARKS = 4
const MAX_TASKS_PER_FEED = 3
const DAY = /^\d{4}-\d{2}-\d{2}$/
const realDay = (d: string): boolean => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`))
// Refs are keys of plain objects (`seen`, `tasks`), so they stay to plain words and never a prototype name.
const REF = /^[\w-]{1,40}$/
const UNSAFE_REFS = ['__proto__', 'constructor', 'prototype']
const ITEM_STATES: FeedItemState[] = ['returned', 'new', 'active', 'observing', 'proven']
const SIGNAL_STATES: FeedSignalState[] = ['ok', 'quiet', 'silent', 'never']

export const feedKeyHash = (token: string): string => createHash('sha256').update(token).digest('hex')

// The key stored for a goal is the hash of its token. Same answer for "no key" and "wrong key".
function keyMatches(db: Db, goalId: string, token: string): boolean {
  const stored = db.meta(`feedkey:${goalId}`)
  if (!stored) return false
  const a = Buffer.from(feedKeyHash(token))
  const b = Buffer.from(stored.trim().toLowerCase())
  return a.length === b.length && timingSafeEqual(a, b)
}

// ---------- cleaning what was sent ----------

class Invalid extends Error {}
const bad = (): never => {
  throw new Invalid()
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// Runs of whitespace (line breaks included) become one space, so a title can never carry a line break onward.
const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const need = (v: unknown, max: number): string => clip(v, max) || bad()
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : bad())
const maybeNum = (v: unknown): number | undefined => (v === undefined || v === null ? undefined : num(v))
const moment = (v: unknown): string => {
  const s = need(v, 40)
  return Number.isNaN(Date.parse(s)) ? bad() : s
}
const list = (v: unknown, max: number): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v.slice(0, max) : bad())

function cleanDay(v: unknown): FeedDay {
  if (!isObj(v)) return bad()
  const d = need(v['d'], 10)
  if (!realDay(d)) bad()
  const events = maybeNum(v['events'])
  const noise = maybeNum(v['noise'])
  const marks: FeedMark[] = []
  for (const m of list(v['marks'], MAX_MARKS)) {
    if (!isObj(m) || (m['kind'] !== 'release' && m['kind'] !== 'peak')) continue
    const label = clip(m['label'], 80)
    if (label) marks.push({ kind: m['kind'], label })
  }
  return { d, value: num(v['value']), ...(events !== undefined ? { events } : {}), ...(noise !== undefined ? { noise } : {}), ...(marks.length ? { marks } : {}) }
}

function cleanItem(v: unknown): FeedItem | undefined {
  if (!isObj(v)) return bad()
  const ref = need(v['ref'], 40)
  if (!REF.test(ref) || UNSAFE_REFS.includes(ref)) bad()
  const state = ITEM_STATES.find((s) => s === v['state'])
  if (!state) return undefined
  const group = clip(v['group'], 40)
  const valueToday = maybeNum(v['valueToday'])
  const events7 = maybeNum(v['events7'])
  const release = clip(v['release'], 40)
  return {
    ref,
    ...(group ? { group } : {}),
    title: need(v['title'], 160),
    state,
    value7: num(v['value7']),
    ...(valueToday !== undefined ? { valueToday } : {}),
    ...(events7 !== undefined ? { events7 } : {}),
    first: moment(v['first']),
    last: moment(v['last']),
    since: moment(v['since']),
    ...(release ? { release } : {})
  }
}

function cleanSignal(v: unknown): FeedSignal | undefined {
  if (!isObj(v)) return bad()
  const state = SIGNAL_STATES.find((s) => s === v['state'])
  if (!state) return undefined
  const usual = maybeNum(v['usual'])
  return { name: need(v['name'], 80), state, ...(v['last'] !== undefined && v['last'] !== null ? { last: moment(v['last']) } : {}), ...(usual !== undefined ? { usual } : {}) }
}

function cleanFeed(raw: unknown): GoalFeed {
  if (!isObj(raw) || raw['v'] !== 1) return bad()
  const days = list(raw['days'], MAX_DAYS + 1).map(cleanDay)
  if (days.length < 1 || days.length > MAX_DAYS) bad()
  for (let i = 1; i < days.length; i++) if (days[i]!.d <= days[i - 1]!.d) bad()
  const day = need(raw['day'], 10)
  if (!realDay(day)) bad()
  const unit = clip(raw['unit'], 20)
  const sayRaw = raw['say']
  const say = isObj(sayRaw) ? { one: clip(sayRaw['one'], 40), many: clip(sayRaw['many'], 40) } : undefined
  const todayRaw = raw['today']
  const todayEvents = isObj(todayRaw) ? maybeNum(todayRaw['events']) : undefined
  const today = isObj(todayRaw) ? { value: num(todayRaw['value']), ...(todayEvents !== undefined ? { events: todayEvents } : {}) } : undefined
  const noise = list(raw['noise'], MAX_NOISE).map((n) => (isObj(n) ? { label: need(n['label'], 80), events: num(n['events']) } : bad()))
  const items = list(raw['items'], MAX_ITEMS).map(cleanItem).filter((i): i is FeedItem => !!i)
  const signals = list(raw['signals'], MAX_SIGNALS).map(cleanSignal).filter((s): s is FeedSignal => !!s)
  const link = clip(raw['link'], 200)
  return {
    v: 1,
    at: moment(raw['at']),
    ...(unit ? { unit } : {}),
    ...(say && say.one && say.many ? { say } : {}),
    value: num(raw['value']),
    day,
    ...(today ? { today } : {}),
    days,
    ...(noise.length ? { noise } : {}),
    ...(items.length ? { items } : {}),
    ...(signals.length ? { signals } : {}),
    ...(link.startsWith('https://') ? { link } : {})
  }
}

// ---------- what is kept ----------

function stored(db: Db, goalId: string): Stored | undefined {
  const raw = db.meta(`feed:${goalId}`)
  if (!raw) return undefined
  try {
    const s = JSON.parse(raw) as Stored
    return isObj(s) && isObj(s.feed) ? { ...s, tasks: s.tasks ?? {}, seen: s.seen ?? {} } : undefined
  } catch {
    return undefined // corrupt: treated as none, the next feed rebuilds it
  }
}

// The feeds the screen reads (the internal `seen` stays here).
export function feedsOf(db: Db, goals: Goal[]): Record<string, GoalFeedState> {
  const out: Record<string, GoalFeedState> = {}
  for (const g of goals) {
    if (g.measure.source !== 'feed') continue
    const s = stored(db, g.id)
    if (s) out[g.id] = { feed: s.feed, receivedAt: s.receivedAt, tasks: s.tasks }
  }
  return out
}


// One reading per finished day: every day but the last, which is still going. Writes only what is new or changed.
function writeReadings(db: Db, goal: Goal, feed: GoalFeed): boolean {
  const have = new Map(db.readingsOf(goal.id).map((r) => [r.id, r]))
  let changed = false
  for (const day of feed.days.slice(0, -1)) {
    const parts = [day.events !== undefined ? L(`${day.events} eventos`, `${day.events} events`) : '', day.noise ? L(`${day.noise} fora da conta`, `${day.noise} left out`) : ''].filter(Boolean)
    const note = parts.join(', ')
    const id = `feed:${goal.id}:${day.d}`
    const before = have.get(id)
    if (before && before.value === day.value && (before.note ?? '') === note) continue
    const reading: Reading = { id, goalId: goal.id, at: Date.parse(`${day.d}T12:00:00Z`), value: day.value, ...(note ? { note } : {}), by: goal.owner }
    db.putReading(reading)
    changed = true
  }
  return changed
}

// ---------- a task for each new occurrence ----------

const utcMoment = (iso: string): string => {
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`
}

function taskNotes(item: FeedItem, previous: string | undefined, link: string | undefined, unit: string | undefined): string {
  const u = unit ? ` ${unit}` : ''
  const lines = [
    L(`A fonte avisa: ${item.title}${item.group ? ` (${item.group})` : ''}.`, `The source reports: ${item.title}${item.group ? ` (${item.group})` : ''}.`),
    L(`Atingiu ${item.value7}${u} nos últimos 7 dias${item.events7 !== undefined ? `, ${item.events7} vezes` : ''}.`, `It reached ${item.value7}${u} in the last 7 days${item.events7 !== undefined ? `, ${item.events7} times` : ''}.`),
    L(`Esta ocorrência começou em ${utcMoment(item.since)}.`, `This occurrence started on ${utcMoment(item.since)}.`),
    item.release ? L(`Versão: ${item.release}.`, `Release: ${item.release}.`) : '',
    item.state === 'returned' && previous ? L(`Já tinha acontecido antes: tarefa anterior ${previous}.`, `It had happened before: previous task ${previous}.`) : '',
    link ? L(`Ver na fonte: ${link}`, `See it in the source: ${link}`) : '',
    L(
      'O app acompanha isto sozinho: quando a fonte parar de ver isso por alguns dias, aparece como comprovado na página do objetivo; se voltar, uma nova tarefa é aberta.',
      'The app follows this by itself: when the source stops seeing it for some days it shows as proven on the goal’s page; if it comes back, a new task is opened.'
    )
  ]
  return lines.filter(Boolean).join('\n')
}

function openTasks(db: Db, goal: Goal, feed: GoalFeed, state: Stored): Task[] {
  const { owner } = goal
  const epic = db.epics(owner).find((e) => e.goalId === goal.id && e.state === 'open')
  const made: Task[] = []
  for (const item of feed.items ?? []) {
    if (made.length >= MAX_TASKS_PER_FEED) break
    if (item.state !== 'new' && item.state !== 'returned') continue
    if (Object.prototype.hasOwnProperty.call(state.seen, item.ref) && state.seen[item.ref] === item.since) continue
    // One person hitting one error once is not worth a task yet: it stays unmarked, so a growing one is caught later.
    if (!(item.value7 >= 2 || (item.events7 ?? 0) >= 5)) continue
    const title = `${item.state === 'returned' ? L('Voltou', 'Back') : L('Erro novo', 'New')} · ${item.group ? `${item.group}: ` : ''}${item.title}`.slice(0, 120)
    const twin = db.tasks(owner).find((t) => t.state !== 'done' && t.title === title)
    if (twin) {
      state.seen[item.ref] = item.since
      state.tasks[item.ref] = twin.id
      continue
    }
    const previousId = Object.prototype.hasOwnProperty.call(state.tasks, item.ref) ? state.tasks[item.ref] : undefined
    const before = item.state === 'returned' && previousId ? db.task(previousId) : undefined
    const beforeAgent = before?.agentId && db.agent(before.agentId) && !db.agent(before.agentId)!.archived ? before.agentId : undefined
    const agentId = beforeAgent ?? epic?.agentId ?? goal.measure.agentId
    const task: Task = {
      id: randomUUID(),
      owner,
      title,
      position: topPosition(db.tasks(owner)),
      createdAt: Date.now(),
      ...(agentId ? { agentId } : {}),
      ...(epic ? { epicId: epic.id } : {}),
      notes: taskNotes(item, before?.title, feed.link, feed.unit)
    }
    db.saveTask(task)
    state.seen[item.ref] = item.since
    state.tasks[item.ref] = task.id
    made.push(task)
  }
  return made
}

// ---------- the door ----------

export function receiveFeed(deps: GoalDeps, goalId: string, token: string, raw: unknown, now = Date.now()): { ok: true } | { error: 'unknown' | 'invalid' } {
  const { db, emit } = deps
  const goal = db.goal(goalId)
  if (!goal || goal.state !== 'active' || goal.measure.how !== 'number' || goal.measure.source !== 'feed') return { error: 'unknown' }
  if (!keyMatches(db, goalId, token)) return { error: 'unknown' }
  let feed: GoalFeed
  try {
    feed = cleanFeed(raw)
  } catch (e) {
    if (e instanceof Invalid) return { error: 'invalid' }
    throw e
  }
  const prev = stored(db, goalId)
  const state: Stored = { feed, receivedAt: now, tasks: { ...(prev?.tasks ?? {}) }, seen: { ...(prev?.seen ?? {}) } }
  let made: Task[] = []
  // The first feed ever: what was already happening is already in people's hands, so it only gets marked as seen.
  if (!prev) for (const item of feed.items ?? []) state.seen[item.ref] = item.since
  else made = openTasks(db, goal, feed, state)
  writeReadings(db, goal, feed)
  db.setMeta(`feed:${goalId}`, JSON.stringify(state))
  if (made.length) emit({ type: 'tasks', for: goal.owner })
  // Every feed tells the screen, even one that says nothing new: "updated 3 minutes ago" and "the source went quiet"
  // are both read off the moment it arrived. A source sends every few minutes, so this is one small reload each time.
  emit({ type: 'goals', for: goal.owner })
  return { ok: true }
}
