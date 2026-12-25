// Follows the pull requests a card waits for, so its agent is called when they move instead of at the time it guessed:
// all merged, one closed without merging, one in conflict, one with a failed check. The clock stays as the fallback.
// Each sweep first reads GitHub (src/core/pr-read.ts), then decides and wakes with no await in between, on the board
// as it is then. Each fact is told once: what was told is kept in db.meta, since a card's progress is rewritten freely.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { checkersIn } from '../shared/board-now'
import { L } from '../shared/lang'
import { MAX_WAITING_ON, onTrain, prLabel } from '../shared/board-work'
import type { Settings, Task, TrainPr } from '../shared/types'
import { liveWork, openOn, queuedFor, type Live } from './board-return'
import { hoursLet } from './board-sight'
import { namesAgent } from './board-work'
import type { Db } from './db'
import { oneLine, wakeClock, type DeliveryDeps } from './delivery'
import { githubReader, type PrReading, type PrState, type ReadPr } from './pr-read'
import { citedPrs, WATCHED_REPOS } from './train-prs'

const MIN = 60_000
const READ_EVERY = 5 * MIN // each PR at most this often
const FRESH = 15 * MIN // an older reading no longer says a PR is open, in conflict or failing
const BACK_OFF = 15 * MIN // after a PR that can't be read (that one) or a refusal (all)
const READS_PER_TICK = 10
const WAKES_PER_TICK = 3
const SEEN_KEY = 'prSeen' // db.meta: task id -> the facts already told
const GITHUB_HOST = 'api.githubcopilot.com'

interface Entry {
  readAt: number
  pr?: PrState | undefined
  parkedUntil?: number
}
const cache = new Map<string, Entry>() // by PR label; a restart reads again
let running = false
let stoppedUntil = 0

// A card someone's agent parked on a wait that the app may end.
const followed = (t: Task): boolean =>
  t.state === 'doing' && !!t.progress?.waitingOn && !!t.workMessageId && !!t.agentId && !t.blockedBy && !onTrain(t) && t.progress.stuckAt === undefined && !t.personId && !t.suggestedBy && !t.routineId

// The PRs the card waits for: the ones the agent gave, else the ones its sentence cites (`inferred`).
function prsOf(db: Db, t: Task, settings: Settings): { prs: TrainPr[]; unresolved: boolean; inferred: boolean } {
  const p = t.progress!
  if (p.prs?.length) return { prs: p.prs, unresolved: false, inferred: false }
  const waitingOn = p.waitingOn!
  // Waiting on anyone who checks deliveries counts.
  const reviewer = checkersIn(settings)
    .flatMap((c) => db.agent(c.id)?.name ?? [])
    .find((name) => namesAgent(p.about ?? '', name) || namesAgent(waitingOn, name))
  return { ...citedPrs(waitingOn, reviewer, waitingOn.length >= MAX_WAITING_ON - 5), inferred: true }
}

const followedTasks = (db: Db): Task[] => db.people().flatMap((p) => db.tasks(p.id)).filter(followed)

// Reads what is due, least recently read first.
async function readDue(db: Db, read: ReadPr, settings: Settings, now: number): Promise<void> {
  if (now < stoppedUntil) return
  const due = new Map<string, TrainPr>()
  for (const t of followedTasks(db))
    for (const pr of prsOf(db, t, settings).prs) {
      const e = cache.get(prLabel(pr))
      // Merged is for good.
      if (WATCHED_REPOS[pr.repo] && !e?.pr?.merged && (!e || (now - e.readAt >= READ_EVERY && now >= (e.parkedUntil ?? 0)))) due.set(prLabel(pr), pr)
    }
  const next = [...due].sort(([a], [b]) => (cache.get(a)?.readAt ?? 0) - (cache.get(b)?.readAt ?? 0)).slice(0, READS_PER_TICK)
  for (const [key, pr] of next) {
    let r: PrReading
    try {
      r = await read(pr)
    } catch (e) {
      console.error('[pr-watch]', key, e instanceof Error ? oneLine(e.message, 200) : 'failed')
      r = 'stop'
    }
    if (r === 'stop') {
      stoppedUntil = now + BACK_OFF
      // Read last, so when reading starts again another PR goes first; parked as well, so this one is not due meanwhile.
      cache.set(key, { ...cache.get(key), readAt: now, parkedUntil: now + 2 * BACK_OFF })
      return
    }
    cache.set(key, r === 'bad' ? { readAt: now, parkedUntil: now + BACK_OFF } : { readAt: now, pr: r })
  }
}

interface News {
  facts: string[] // what gets marked as told
  words: string[]
  merged: boolean
  problem: boolean
  backend: boolean
}

// What is new about the card's PRs, or undefined. `told`: the facts it already heard.
function newsOf(t: Task, cited: ReturnType<typeof prsOf>, told: ReadonlySet<string>, now: number): News | undefined {
  const news: News = { facts: [], words: [], merged: false, problem: false, backend: false }
  // Unmerged, a reading older than the wait says nothing: the agent may have fixed it since.
  const fresh = (e: Entry | undefined): PrState | undefined => (e?.pr && (e.pr.merged || (e.readAt >= t.progress!.at && now - e.readAt <= FRESH)) ? e.pr : undefined)
  const prs = cited.prs.map((pr) => ({ pr, label: prLabel(pr), s: WATCHED_REPOS[pr.repo] ? fresh(cache.get(prLabel(pr))) : undefined }))
  if (!prs.length) return undefined
  if (!cited.unresolved && prs.every((x) => x.s?.merged)) {
    // A merge older than a wait that only mentions it is not news: the agent knew (it may be waiting for the deploy).
    const isNews = (s: PrState): boolean => !cited.inferred || s.mergedAt === undefined || s.mergedAt >= t.progress!.at
    if (!prs.some((x) => isNews(x.s!) && !told.has(`${x.label}:merged`))) return undefined
    const labels = prs.map((x) => x.label)
    return { ...news, facts: labels.map((l) => `${l}:merged`), words: [L('core.prWatch.merged', { count: labels.length, prs: labels.join(', ') })], merged: true, backend: prs.some((x) => x.pr.repo === 'backend') }
  }
  const tell = (fact: string, words: string): void => {
    if (told.has(fact)) return
    news.facts.push(fact)
    news.words.push(words)
  }
  for (const { label, s } of prs) {
    if (!s || s.merged) continue
    if (s.state === 'closed') tell(`${label}:closed`, L('core.prWatch.closed', { pr: label }))
    else {
      const before = news.words.length
      if (s.mergeable === 'dirty') tell(`${label}:conflict:${s.sha}`, L('core.prWatch.conflict', { pr: label }))
      else if (s.failed !== undefined && s.mergeable !== 'clean') tell(`${label}:failed:${s.sha}`, L('core.prWatch.failed', { pr: label, check: oneLine(s.failed.replace(/[<>]{3,}/g, ' '), 60) }))
      if (news.words.length > before) news.problem = true
    }
  }
  return news.facts.length ? news : undefined
}

function loadSeen(db: Db): Record<string, string[]> {
  try {
    const raw = JSON.parse(db.meta(SEEN_KEY) ?? 'null') as Record<string, string[]> | null
    if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).filter(([, v]) => Array.isArray(v)))
  } catch {
    // corrupt: start from nothing
  }
  return {}
}
const saveSeen = (db: Db, seen: Record<string, string[]>): void => {
  const next = JSON.stringify(seen)
  if (next !== (db.meta(SEEN_KEY) ?? '{}')) db.setMeta(SEEN_KEY, next)
}

function wakeForNews(deps: DeliveryDeps, settings: Settings, now: number): void {
  const { db } = deps
  const seen = loadSeen(db)
  for (const id of Object.keys(seen)) {
    const t = db.task(id)
    if (!t || t.state === 'done') delete seen[id]
  }
  let live: Live | undefined
  const woken = new Set<string>()
  let wakes = 0
  for (const t of followedTasks(db)) {
    if (wakes >= WAKES_PER_TICK) break
    try {
      const news = newsOf(t, prsOf(db, t, settings), new Set(seen[t.id]), now)
      if (!news || !hoursLet(settings, db, t, now)) continue
      live ??= liveWork(db, now)
      // Something is already going on there: told on a later round.
      if (openOn(live, t) || queuedFor(live.queued, t) !== undefined) continue
      // With no thread or no one to tell, the wake would take the wait off and say nothing.
      const holder = db.agent(t.agentId!)
      if (!holder || holder.archived || !db.messageConversation(t.workMessageId!)) continue
      const words = news.words.join('; ')
      const body = (noted: string): string => L('core.prWatch.message', { title: t.title, news: words, noted, problem: news.problem, merged: news.merged, backend: news.backend })
      wakeClock(deps, t, 'pr', now, { by: 'board', pr: { news: words, body } }, { live, woken })
      wakes++
      seen[t.id] = [...(seen[t.id] ?? []), ...news.facts]
      saveSeen(db, seen)
    } catch (e) {
      console.error('[pr-watch]', t.id, e)
    }
  }
  saveSeen(db, seen)
}

// One pass: one at a time, none while paused. `read` is injected, so it can be rehearsed with no network.
export async function sweepPrs(deps: DeliveryDeps, read: ReadPr, settings: () => Settings, clock: () => number = Date.now): Promise<void> {
  if (running || settings().paused) return
  running = true
  try {
    await readDue(deps.db, read, settings(), clock())
    if (!settings().paused) wakeForNews(deps, settings(), clock())
  } finally {
    running = false
  }
}

// The sweep over the team's GitHub connector; with none, nothing happens.
export async function watchPrs(deps: DeliveryDeps, call: (id: string, tool: string, args: Record<string, unknown>) => Promise<CallToolResult>, settings: () => Settings): Promise<void> {
  const host = (url: string | undefined): string => (url && URL.canParse(url) ? new URL(url).hostname : '')
  const github = deps.db.connectors().find((c) => c.scope !== 'person' && host(c.url) === GITHUB_HOST)
  if (github) await sweepPrs(deps, githubReader((tool, args) => call(github.id, tool, args)), settings)
}
