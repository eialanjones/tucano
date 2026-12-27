// Follows the pull requests a card waits for, so its agent is called when they move instead of at the time it guessed:
// all merged, one closed without merging, one in conflict, one with a failed check. The clock stays as the fallback.
// A merged backend PR is not live until its release is announced (`trem_saiu`): the card goes to "Preparado" instead.
// Each sweep first reads GitHub (src/core/pr-read.ts), then decides and wakes with no await in between, on the board
// as it is then. Each fact is told once: what was told is kept in db.meta, since a card's progress is rewritten freely.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { L } from '../shared/lang'
import { carriedBack, prLabel, prsWords } from '../shared/board-work'
import type { Settings, Task, TrainPr } from '../shared/types'
import { liveWork, openOn, queuedFor, type Live } from './board-return'
import { hoursLet } from './board-sight'
import type { Db } from './db'
import { oneLine, wakeClock, type DeliveryDeps } from './delivery'
import { followed, pauseNote, prsOf } from './pr-cards'
import { githubReader, type PrReading, type PrState, type ReadPr } from './pr-read'
import { livePrs, loadSeen, RELEASE_CHECK_MS, saveSeen } from './prs-live'
import { DIRECT_DEPLOY, WATCHED_REPOS } from './train-prs'

const MIN = 60_000
const READ_EVERY = 5 * MIN // each PR at most this often
const FRESH = 15 * MIN // an older reading no longer says a PR is open, in conflict or failing
const BACK_OFF = 15 * MIN // after a PR that can't be read (that one) or a refusal (all)
const READS_PER_TICK = 10
const WAKES_PER_TICK = 3
const GITHUB_HOST = 'api.githubcopilot.com'

interface Entry {
  readAt: number
  pr?: PrState | undefined
  parkedUntil?: number
}
const cache = new Map<string, Entry>() // by PR label; a restart reads again
let running = false
let stoppedUntil = 0

const followedTasks = (db: Db): Task[] => db.people().flatMap((p) => db.tasks(p.id)).filter((t) => followed(db, t))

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
  merged: TrainPr[] // all the card's PRs, when every one of them is in
  fresh: TrainPr[] // of those, the ones the wait is surely about: given by the agent, or merged after it was written
  problem: boolean
}

// What is new about the card's PRs, or undefined. `told`: the facts it already heard. `since`: what was announced live.
function newsOf(t: Task, cited: ReturnType<typeof prsOf>, told: ReadonlySet<string>, since: Record<string, number>, now: number): News | undefined {
  const news: News = { facts: [], words: [], merged: [], fresh: [], problem: false }
  // Unmerged, a reading older than the wait says nothing: the agent may have fixed it since.
  const fresh = (e: Entry | undefined): PrState | undefined => (e?.pr && (e.pr.merged || (e.readAt >= t.progress!.at && now - e.readAt <= FRESH)) ? e.pr : undefined)
  const prs = cited.prs.map((pr) => ({ pr, label: prLabel(pr), s: WATCHED_REPOS[pr.repo] ? fresh(cache.get(prLabel(pr))) : undefined }))
  if (!prs.length) return undefined
  // With a backend PR in the card, one announced live counts as merged, read or not.
  const backend = cited.prs.some((p) => p.repo === 'backend')
  if (!cited.unresolved && prs.every((x) => x.s?.merged || (backend && since[x.label] !== undefined))) {
    // A merge older than a wait that only mentions it is not news: the agent knew (it may be waiting for the deploy).
    // Held by a pause, what was in before the card was linked to it was known then.
    const linked = t.blockedBy ? (t.progress!.since ?? t.progress!.at) : undefined
    const isNews = (s: PrState): boolean => s.mergedAt === undefined || (linked !== undefined ? s.mergedAt >= linked : !cited.inferred || s.mergedAt >= t.progress!.at)
    const merged = prs.some((x) => x.s && isNews(x.s) && !told.has(`${x.label}:merged`))
    // The release is news of its own: `:merged` may have been told when the card was parked to wait for it.
    const due = prs.filter((x) => !DIRECT_DEPLOY.has(x.pr.repo))
    const released = backend && due.every((x) => since[x.label] !== undefined) && due.some((x) => !told.has(`${x.label}:live`) && (linked !== undefined ? since[x.label]! >= linked : !cited.inferred || since[x.label]! >= t.progress!.at))
    if (!merged && !released) return undefined
    const labels = prs.map((x) => x.label)
    const facts = [...labels.map((l) => `${l}:merged`), ...(released ? due.map((x) => `${x.label}:live`) : [])]
    return { ...news, facts, words: [L('core.prWatch.merged', { count: labels.length, prs: labels.join(', ') })], merged: cited.prs, fresh: prs.filter((x) => !cited.inferred || (x.s && isNews(x.s))).map((x) => x.pr) }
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
      // Left out of the train is told on its own, even after another check of the same commit was, and each time it happens.
      else if (s.failed !== undefined && s.mergeable !== 'clean') tell(s.outAt === undefined ? `${label}:failed:${s.sha}` : `${label}:out:${s.sha}:${s.outAt}`, L('core.prWatch.failed', { pr: label, check: oneLine(s.failed.replace(/[<>]{3,}/g, ' '), 60) }))
      if (news.words.length > before) news.problem = true
    }
  }
  return news.facts.length ? news : undefined
}

// Merged but the release not announced: the card waits in "Preparado" for `trem_saiu`, with no message to its agent.
// The clock stays as the fallback, and the wait starts anew.
function parkForRelease(deps: DeliveryDeps, t: Task, prs: TrainPr[], now: number): void {
  const p = t.progress!
  // It waits on its own from here: it never returns to a batch.
  if (t.batchId) deps.db.setTaskBatch(t.id, null)
  deps.db.saveTask({ ...t, batchId: undefined, blockedBy: undefined, progress: { ...carriedBack(p), text: p.text, waitingOn: L('core.prWatch.parked', { prs: prsWords(prs) }), prs, kind: 'train', until: now + RELEASE_CHECK_MS, rounds: 0, at: now, since: now } })
  deps.emit({ type: 'tasks', for: t.owner })
}

function wakeForNews(deps: DeliveryDeps, settings: Settings, now: number): void {
  const { db } = deps
  const seen = loadSeen(db)
  for (const id of Object.keys(seen)) {
    const t = db.task(id)
    if (!t || t.state === 'done') delete seen[id]
  }
  const since = livePrs(db, now)
  let live: Live | undefined
  const woken = new Set<string>()
  let wakes = 0
  for (const t of followedTasks(db)) {
    try {
      const news = newsOf(t, prsOf(db, t, settings), new Set(seen[t.id]), since, now)
      if (!news) continue
      const due = news.merged.filter((p) => !DIRECT_DEPLOY.has(p.repo))
      // A backend PR the wait is about and not live yet: the card waits for every such PR still to be released.
      const unreleased = news.fresh.filter((p) => !DIRECT_DEPLOY.has(p.repo) && since[prLabel(p)] === undefined)
      const waiting = unreleased.some((p) => p.repo === 'backend') ? unreleased : []
      // Parking wakes no one: neither the wakes of this tick nor the board's hours hold it.
      if (!waiting.length && (wakes >= WAKES_PER_TICK || !hoursLet(settings, db, t, now))) continue
      live ??= liveWork(db, now)
      // Something is already going on there: told on a later round.
      if (openOn(live, t) || queuedFor(live.queued, t) !== undefined) continue
      // With no thread or no one to tell, the wake would take the wait off and say nothing.
      const holder = db.agent(t.agentId!)
      if (!holder || holder.archived || !db.messageConversation(t.workMessageId!)) continue
      if (waiting.length) parkForRelease(deps, t, waiting, now)
      else {
        // Nothing left to wait for: the release was already announced.
        const out = news.merged.some((p) => p.repo === 'backend') && due.every((p) => since[prLabel(p)] !== undefined)
        const direct = news.merged.filter((p) => DIRECT_DEPLOY.has(p.repo)).map(prLabel)
        const told = (out ? [L('core.prWatch.live', { count: due.length, prs: due.map(prLabel).join(', ') }), ...(direct.length ? [L('core.prWatch.merged', { count: direct.length, prs: direct.join(', ') })] : [])] : news.words).join('; ')
        // First, so a cut never loses it: the wake takes the card off its pause, which still holds.
        const words = [pauseNote(db, t), told].filter(Boolean).join(' ')
        const body = (noted: string): string => L('core.prWatch.message', { title: t.title, news: words, noted, problem: news.problem, merged: news.merged.length > 0 && !out, live: out, confirm: direct.length > 0 || (news.merged.some((p) => p.repo === 'backend') && due.some((p) => since[prLabel(p)] === undefined)) })
        wakeClock(deps, t, 'pr', now, { by: 'board', pr: { news: words, body } }, { live, woken })
        wakes++
      }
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
