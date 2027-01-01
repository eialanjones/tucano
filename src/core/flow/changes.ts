// The changes (pull requests) the cards depend on: read on GitHub, told once in each card's history, and ending the waits
// they are about, so the agent is called when they move and not at the time it guessed. The app never moves a card.
// What was told is kept in db.meta with the old board's (src/core/prs-live.ts): under the card's id, what its history
// has; under a step's, what whoever waited there was called for. A migrated step's id is its old task's, so what that
// board told stays told.
import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { MAX_WAITING_ON, prLabel } from '../../shared/board-work'
import { doerOf, focusOn, inPlan, isFor, isSettled, stageOf, stepsOf, stepWaits, worksIn, worksOn, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowStep, FlowWait } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { flowOn, type Settings, type TrainPr } from '../../shared/types'
import type { Db } from '../db'
import { githubReader, type PrReading, type PrState, type ReadPr } from '../pr-read'
import { livePrs, loadSeen, RELEASE_CHECK_MS, RELEASE_RECHECK_MS, saveSeen } from '../prs-live'
import { citedPrs, DIRECT_DEPLOY, WATCHED_REPOS } from '../train-prs'
import { UNDO_MS } from './ops-move'
import { one } from './words-sight'
import { loadWorld, type FlowDeps } from './world'

const MIN = 60_000
const READ_EVERY = 5 * MIN // each one at most this often
const FRESH = 15 * MIN // an older reading no longer says one is in conflict or failing
const BACK_OFF = 15 * MIN // after one that can't be read (that one) or a refusal (all)
const READS_PER_TICK = 10
const MAX_LINES = 20
const GITHUB_HOST = 'api.githubcopilot.com'

interface Entry { readAt: number; pr?: PrState | undefined; parkedUntil?: number; okAt?: number } // okAt: when it was last really read
interface Reads { cache: Map<string, Entry>; running: boolean; stoppedUntil: number }
// By label, only in memory: a restart reads again.
const memory = new WeakMap<Db, Reads>()
const readsOf = (db: Db): Reads => memory.get(db) ?? memory.set(db, { cache: new Map(), running: false, stoppedUntil: 0 }).get(db)!

// ---------- which changes ----------

export const unique = (prs: TrainPr[]): TrainPr[] => [...new Map(prs.map((p) => [prLabel(p), p])).values()]
// The card's own work: the ones its agents gave as made here, on any session: whoever checks or publishes has another than who made them.
const givenTo = (db: Db, cardId: string): TrainPr[] => unique(db.flow.works(cardId).flatMap((x) => x.prs ?? []))

type Cited = { prs: TrainPr[]; unresolved: boolean }
// What a wait says it is about, by its own words. A lone number is the backend's when it waits on who checks there.
export function citedIn(db: Db, b: FlowBoard, wait: Pick<FlowWait, 'kind' | 'about' | 'text'>): Cited {
  const none: Cited = { prs: [], unresolved: false }
  if (!['event', 'outside', 'teammate', 'train'].includes(wait.kind)) return none
  const mate = wait.kind === 'teammate' && b.stages.some((s) => s.other && worksIn(s, wait.about ?? '')) ? db.agent(wait.about ?? '')?.name : undefined
  // Only what came from the old board may have been cut, at its own limit.
  const read = (s: string): Cited => citedPrs(s, mate, s.length >= MAX_WAITING_ON - 5 && s.length <= MAX_WAITING_ON)
  const named = read(wait.about ?? '')
  return named.prs.length ? named : read(wait.text)
}

function aboutOf(db: Db, b: FlowBoard, s: FlowStep, given: TrainPr[]): Cited {
  const wait = s.wait
  if (s.doneAt || !wait || wait.kind === 'task' || wait.kind === 'person') return { prs: [], unresolved: false }
  if (wait.prs?.length) return { prs: wait.prs, unresolved: false }
  // The sentence of a wait for the release names only the first ones.
  return wait.kind === 'train' && given.length ? { prs: given, unresolved: false } : citedIn(db, b, wait)
}

// Said again as an event: the same wait for the release when it names changes of it and no other.
// Those changes, or undefined when it is another wait.
export function stillForRelease(db: Db, b: FlowBoard, s: FlowStep, named: TrainPr[]): TrainPr[] | undefined {
  if (s.wait?.kind !== 'train') return undefined
  const { prs } = aboutOf(db, b, s, givenTo(db, s.cardId))
  return named.length && named.every((p) => prs.some((q) => prLabel(p) === prLabel(q))) ? prs : undefined
}

const allOf = (db: Db, b: FlowBoard, cardId: string, steps: FlowStep[]): TrainPr[] => {
  const given = givenTo(db, cardId)
  return unique([...given, ...steps.flatMap((s) => aboutOf(db, b, s, given).prs)])
}

// The card's own: what it sent up and what it waits to see released. What any other wait is about may be someone else's.
export function ownOf(db: Db, b: FlowBoard, cardId: string, steps: FlowStep[]): TrainPr[] {
  const given = givenTo(db, cardId)
  return unique([...given, ...steps.filter((s) => s.wait?.kind === 'train').flatMap((s) => aboutOf(db, b, s, given).prs)])
}

// The ones that are out once this card is finished, read before its waits go: a false "live" would hide the true one from
// every card that waits for it, so what was read and isn't merged is left out.
export function releasedWith(db: Db, b: FlowBoard, cardId: string, now: number): TrainPr[] {
  const steps = db.flow.steps(cardId)
  const own = ownOf(db, b, cardId, steps).filter((p) => !DIRECT_DEPLOY.has(p.repo))
  if (!own.length) return own
  const live = livePrs(db, now)
  const told = toldOf(loadSeen(db), cardId, steps)
  return own.filter((p) => ['merged', 'live', 'unread', 'unwatched'].includes(stateOf(db, knownOf(db, p, live, now), told)))
}

// Waits only for the release: finishing the card closes it. Not one a person still has to approve.
export const endsWithRelease = (s: FlowStep): boolean => !s.doneAt && s.wait?.kind === 'train' && !s.ok

// ---------- reading ----------

// One board or card that can't be read doesn't stop the others.
function alone<T>(id: string, otherwise: T, fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    console.error('[flow] changes', id, e)
    return otherwise
  }
}

const openCards = (deps: FlowDeps, now: number): { w: FlowWorld; c: FlowCard }[] =>
  deps.db.flow.boards().flatMap((b) =>
    alone(b.id, [], () => {
      const w = loadWorld(deps.db, b, deps.settings(), now)
      return w.cards.filter((c) => !isSettled(b, c)).map((c) => ({ w, c }))
    })
  )

// Reads what is due, least recently read first.
async function readDue(deps: FlowDeps, read: ReadPr, now: number): Promise<void> {
  const reads = readsOf(deps.db)
  if (now < reads.stoppedUntil) return
  const { cache } = reads
  const due = new Map<string, TrainPr>()
  for (const { w, c } of openCards(deps, now))
    for (const pr of alone(c.id, [], () => allOf(deps.db, w.board, c.id, stepsOf(w, c.id)))) {
      const e = cache.get(prLabel(pr))
      // Merged is for good.
      if (WATCHED_REPOS[pr.repo] && !e?.pr?.merged && (!e || (now - e.readAt >= READ_EVERY && now >= (e.parkedUntil ?? 0)))) due.set(prLabel(pr), pr)
    }
  const next = [...due].sort(([a], [b]) => (cache.get(a)?.readAt ?? 0) - (cache.get(b)?.readAt ?? 0)).slice(0, READS_PER_TICK)
  for (const [label, pr] of next) {
    let r: PrReading
    try {
      r = await read(pr)
    } catch (e) {
      console.error('[flow] changes', label, e instanceof Error ? one(e.message, 200) : 'failed')
      r = 'stop'
    }
    if (r === 'stop') {
      reads.stoppedUntil = now + BACK_OFF
      // Parked for longer: when reading starts again another one goes first.
      cache.set(label, { ...cache.get(label), readAt: now, parkedUntil: now + 2 * BACK_OFF })
      return
    }
    const okAt = cache.get(label)?.okAt
    cache.set(label, r === 'bad' ? { readAt: now, parkedUntil: now + BACK_OFF, ...(okAt !== undefined ? { okAt } : {}) } : { readAt: now, pr: r, okAt: now })
  }
}

// ---------- what is known of each ----------

type Kind = 'merged' | 'live' | 'closed' | 'conflict' | 'failed'
interface Known { label: string; pr: TrainPr; kind?: Kind | undefined; facts: string[]; readAt?: number | undefined; mergedAt?: number | undefined; liveAt?: number | undefined; check?: string | undefined }

function knownOf(db: Db, pr: TrainPr, live: Record<string, number>, now: number): Known {
  const label = prLabel(pr)
  const e = readsOf(db).cache.get(label)
  const s = e?.pr
  const at = { label, pr, readAt: e?.readAt, mergedAt: s?.mergedAt }
  // Announced live, it is merged, read or not.
  if (live[label] !== undefined) return { ...at, kind: 'live', liveAt: live[label], facts: [`${label}:merged`, `${label}:live`] }
  if (s?.merged) return { ...at, kind: 'merged', facts: [`${label}:merged`] }
  if (!s || now - e!.readAt > FRESH) return { ...at, facts: [] }
  if (s.state === 'closed') return { ...at, kind: 'closed', facts: [`${label}:closed`] }
  if (s.mergeable === 'dirty') return { ...at, kind: 'conflict', facts: [`${label}:conflict:${s.sha}`] }
  // Left out of the release's tests is told each time it happens, even for the same commit.
  if (s.failed !== undefined && s.mergeable !== 'clean') return { ...at, kind: 'failed', check: s.failed, facts: [s.outAt === undefined ? `${label}:failed:${s.sha}` : `${label}:out:${s.sha}:${s.outAt}`] }
  return { ...at, facts: [] }
}
const STATE = {
  open: 'core.flow.changes.state.open',
  merged: 'core.flow.changes.state.merged',
  live: 'core.flow.changes.state.live',
  closed: 'core.flow.changes.state.closed',
  conflict: 'core.flow.changes.state.conflict',
  unread: 'core.flow.changes.state.unread',
  unwatched: 'core.flow.changes.state.unwatched'
}
const NEWS: Record<Kind, string> = {
  merged: 'core.flow.changes.news.merged',
  live: 'core.flow.changes.news.live',
  closed: 'core.flow.changes.news.closed',
  conflict: 'core.flow.changes.news.conflict',
  failed: 'core.flow.changes.news.failed'
}
const isIn = (k: Known): boolean => k.kind === 'merged' || k.kind === 'live'

const toldOf = (seen: Record<string, string[]>, cardId: string, steps: FlowStep[]): string[] => [cardId, ...steps.map((s) => s.id)].flatMap((id) => seen[id] ?? [])
// Its last state. After a restart, what was told of it says it.
function stateOf(db: Db, k: Known, told: string[]): string {
  if (k.kind) return k.kind
  if (readsOf(db).cache.get(k.label)?.pr) return 'open'
  const had = told.filter((f) => f.startsWith(`${k.label}:`)).map((f) => f.slice(k.label.length + 1).split(':')[0]!)
  if (had.includes('live')) return 'live'
  if (had.includes('merged')) return 'merged'
  const last = had.filter((x) => x !== 'read').at(-1)
  return last === 'out' ? 'failed' : (last ?? (WATCHED_REPOS[k.pr.repo] ? 'unread' : 'unwatched'))
}

// Where each one stands, for the card's agents only.
export function changeLines(db: Db, b: FlowBoard, c: FlowCard, now: number): string[] {
  const steps = db.flow.steps(c.id)
  const prs = allOf(db, b, c.id, steps)
  if (!prs.length) return []
  const live = livePrs(db, now)
  const told = toldOf(loadSeen(db), c.id, steps)
  const lines = prs.slice(-MAX_LINES).map((pr) => {
    const k = knownOf(db, pr, live, now)
    const state = stateOf(db, k, told)
    return `- ${one(k.label, 80)}: ${state === 'failed' ? L('core.flow.changes.state.failed', { hasCheck: !!k.check, check: one(k.check ?? '', 60) }) : L(STATE[state as keyof typeof STATE])}`
  })
  return prs.length > lines.length ? [L('core.flow.words.leftOut', { n: prs.length - lines.length }), ...lines] : lines
}

// ---------- telling ----------

// Something of the agent's is going on there: told then, the end of that turn would hide it. Kept for a later round.
const busyOn = (w: FlowWorld, c: FlowCard, s: FlowStep): boolean =>
  worksOn(w, c.id).some((x) => isFor(w, c, s, x.agentId) && (x.state === 'going' || !!x.asked || (x.state === 'waiting' && !x.seen)))

interface Ended { step: FlowStep; heard: string[]; kinds: Kind[] }

// What this wait makes of the news: over, only put off until the release, or nothing. `heard`: what it was called for before.
function judge(w: FlowWorld, c: FlowCard, s: FlowStep, about: Cited, known: Map<string, Known>, given: Set<string>, heard: Set<string>): Ended | undefined {
  const wait = s.wait!
  const all = about.prs.map((p) => known.get(prLabel(p))!)
  const doer = doerOf(w, c, s)
  // A reading from before its last word says nothing against it: it may have fixed that since.
  const said = Math.max(wait.since, ...worksOn(w, c.id).filter((x) => x.agentId === doer).map((x) => x.said?.at ?? 0))
  const bad = all.filter((k) => k.kind && !isIn(k) && k.readAt! >= said && k.facts.some((f) => !heard.has(f)))
  const ended = (kinds: Kind[], facts: string[], until: number): Ended => ({ kinds, heard: facts, step: { ...s, wait: { ...wait, until, prs: about.prs } } })
  const over = (kinds: Kind[], facts: string[]): Ended => {
    const e = ended([...new Set(kinds)], facts, w.at)
    // In plain words, for the screen shows it too: the agent reads which ones they are in the card.
    e.step.wait = { ...e.step.wait!, text: e.kinds.map((k) => L(NEWS[k])).join(' '), rounds: 0, ...(inPlan(w.board, c, doer ?? '') ? { news: true as const } : {}) }
    return e
  }
  if (bad.length) {
    const e = over(bad.map((k) => k.kind!), bad.flatMap((k) => k.facts))
    // There is work to do again: finishing the card no longer closes this step.
    if (wait.kind === 'train') e.step.wait = { ...e.step.wait!, kind: 'event' }
    return e
  }
  // One it knows was dropped holds nothing.
  const left = all.filter((k) => !(k.kind === 'closed' && heard.has(k.facts[0]!)))
  if (about.unresolved || !left.length || !left.every(isIn)) return undefined
  // Only mentioned, and in since before the wait: the agent knew.
  const isNews = (k: Known): boolean => given.has(k.label) || (k.kind === 'live' ? k.liveAt! >= wait.since : k.mergedAt === undefined || k.mergedAt >= wait.since)
  const fresh = left.some((k) => isNews(k) && k.facts.some((f) => !heard.has(f)))
  if (!fresh) return undefined
  const facts = left.flatMap((k) => k.facts)
  // A wait for the release takes all of them live; any other, the backend's: that one is not out when it is merged.
  const due = left.filter((k) => (wait.kind === 'train' ? !DIRECT_DEPLOY.has(k.pr.repo) : k.pr.repo === 'backend'))
  if (due.every((k) => k.kind === 'live')) return over([due.length ? 'live' : 'merged'], facts)
  // Merged, not out: it goes on waiting, and is looked at again before long in case nobody says it left.
  return ended([], facts, Math.min(wait.until ?? Infinity, w.at + RELEASE_CHECK_MS))
}

const WHAT: Record<Kind, string> = { merged: 'change_merged', live: 'change_live', closed: 'change_closed', conflict: 'change_conflict', failed: 'change_failed' }

// One card: its history, its waits and what was told, all saved together. True when something shows.
function tellCard(deps: FlowDeps, w: FlowWorld, c: FlowCard, live: Record<string, number>, owners: Map<string, Set<string>>): boolean {
  const { db } = deps
  const now = w.at
  const steps = stepsOf(w, c.id)
  const works = db.flow.works(c.id)
  const given = givenTo(db, c.id)
  const labels = new Set(given.map(prLabel))
  const waits = steps.filter((s) => s.wait && !s.doneAt && stepWaits(w, s)).map((s) => ({ s, about: aboutOf(db, w.board, s, given) })).filter((x) => x.about.prs.length)
  // Given to the card or to the very wait, not only named in its words.
  const said = new Set([...labels, ...waits.flatMap((x) => (x.s.wait!.prs ?? []).map(prLabel))])
  const mine = new Set(ownOf(db, w.board, c.id, steps).map(prLabel))
  // One another open card is at work on: its failures are that card's to mend, and are told there alone.
  const theirs = (label: string): boolean => !mine.has(label) && !!owners.get(label)?.size
  const known = new Map(
    allOf(db, w.board, c.id, steps).map((p) => {
      const k = knownOf(db, p, live, now)
      return [k.label, (k.kind === 'failed' || k.kind === 'conflict') && theirs(k.label) ? { ...k, kind: undefined, facts: [] } : k] as const
    })
  )
  if (!known.size) return false
  const seen = loadSeen(db)
  const told = new Set(toldOf(seen, c.id, steps))
  const about = new Set(waits.flatMap((x) => x.about.prs.map(prLabel)))
  const migrated = db.flow.migratedAt()

  const marks: string[] = []
  const events = new Map<Kind, string[]>()
  for (const k of known.values()) {
    if (!k.kind && k.readAt === undefined) continue
    const from = works.filter((x) => x.prs?.some((p) => prLabel(p) === k.label))
    const came = migrated !== undefined && from.length > 0 && from.every((x) => x.startedAt < migrated)
    // Came from the old board and never looked at here: what it is now is where it starts, not news.
    const first = came && ![...told].some((f) => f.startsWith(`${k.label}:`))
    if (first && readsOf(db).cache.get(k.label)?.pr) marks.push(`${k.label}:read`)
    const facts = k.facts.filter((f) => !told.has(f))
    if (!facts.length) continue
    marks.push(...facts)
    const old = !said.has(k.label) && isIn(k) && waits.filter((x) => x.about.prs.some((p) => prLabel(p) === k.label)).every(({ s }) => (k.liveAt ?? k.mergedAt ?? Infinity) < s.wait!.since)
    if (!old && (!first || about.has(k.label))) events.set(k.kind!, [...(events.get(k.kind!) ?? []), k.label])
  }
  const ended = waits.flatMap((x) => {
    const e = judge(w, c, x.s, x.about, known, said, new Set(seen[x.s.id] ?? []))
    return e && !busyOn(w, c, x.s) ? [e] : []
  })
  if (!marks.length && !ended.length) return false
  const add = (id: string, facts: string[]): void => void (facts.length && (seen[id] = [...new Set([...(seen[id] ?? []), ...facts])]))
  add(c.id, marks)
  for (const e of ended) add(e.step.id, e.heard)
  db.tx(() => {
    for (const [kind, prs] of events) db.flow.saveEvent({ id: randomUUID(), boardId: c.boardId, cardId: c.id, at: now, by: 'app', what: WHAT[kind], data: { prs } })
    for (const e of ended) db.flow.saveStep(e.step)
    saveSeen(db, seen)
  })
  return events.size > 0 || ended.length > 0
}

// What was told of a finished card goes, its steps' too, once the move there can't be undone any more. A key that is of nothing here is the old board's.
function forget(db: Db, now: number): void {
  const seen = loadSeen(db)
  const gone = Object.keys(seen).filter((id) => alone(id, false, () => {
    const card = db.flow.card(id) ?? db.flow.card(db.flow.step(id)?.cardId ?? '')
    const board = card && db.flow.board(card.boardId)
    return !!card && !!board && (!!card.archivedAt || !!stageOf(board, card.stageId)?.done) && now - Math.max(card.doneAt ?? 0, card.archivedAt ?? 0) > UNDO_MS
  }))
  if (!gone.length) return
  for (const id of gone) delete seen[id]
  saveSeen(db, seen)
}

// A wait for the release with no time would last for good if nobody said it left: it is looked at again, later each time.
function giveClock(deps: FlowDeps, w: FlowWorld, c: FlowCard): boolean {
  const open = stepsOf(w, c.id).filter((s) => !s.doneAt && s.wait?.kind === 'train' && s.wait.until === undefined && !busyOn(w, c, s))
  for (const s of open) deps.db.flow.saveStep({ ...s, wait: { ...s.wait!, until: w.at + (s.wait!.rounds ? RELEASE_RECHECK_MS : RELEASE_CHECK_MS) } })
  return open.length > 0
}

// ---------- waits the app keeps by itself (the plan on) ----------

const FRESH_OK = 60 * MIN
const UNREAD_MAX = 24 * 60 * MIN
const HELD_MAX = 72 * 60 * MIN // put off this long for the news, the agent is called once

// A wait that cites changes doesn't call its agent when its time comes: while one of them can still bring news, the time
// is put off. The agent is called for what judge() ends, for a change of its own card that is broken, when they
// couldn't be read for a day, and when the wait has been put off for three days. No network: it runs before the engine
// looks, and in the sweep.
export function holdReleases(deps: FlowDeps, now: number): void {
  const { db } = deps
  for (const board of db.flow.boards()) {
    if (!focusOn(board)) continue
    const late = db.flow.stepsOf(board.id, now).filter((s) => !s.doneAt && s.wait && !s.wait.news && s.wait.until !== undefined && s.wait.until <= now)
    if (!late.length) continue
    const w = loadWorld(db, board, deps.settings(), now)
    let put = false
    for (const s of late) put = alone(s.cardId, false, () => holdOne(db, w, s, now)) || put
    if (put) deps.emit({ type: 'flow', boardId: board.id })
  }
}

function holdOne(db: Db, w: FlowWorld, s: FlowStep, now: number): boolean {
  const b = w.board
  const card = db.flow.card(s.cardId)
  if (!card || isSettled(b, card)) return false
  // Only an agent of the plan who does the step is put off: the rest are called as they always were.
  const doer = doerOf(w, card, s)
  if (!doer || !w.isAgent(doer) || !inPlan(b, card, doer)) return false
  const steps = db.flow.steps(card.id)
  const about = aboutOf(db, b, s, givenTo(db, card.id))
  if (!about.prs.length && !about.unresolved) return false
  const live = livePrs(db, now)
  const told = toldOf(loadSeen(db), card.id, steps)
  const heard = new Set(toldOf(loadSeen(db), card.id, [s]))
  const all = about.prs.map((p) => {
    const k = knownOf(db, p, live, now)
    return { k, state: stateOf(db, k, told) }
  })
  // One it knows was dropped holds nothing.
  const left = all.filter((x) => !(x.state === 'closed' && heard.has(`${x.k.label}:closed`)))
  const mine = new Set(ownOf(db, b, card.id, steps).map(prLabel))
  if (left.some((x) => mine.has(x.k.label) && ['conflict', 'failed', 'closed'].includes(x.state))) return false
  const forLive = (pr: TrainPr): boolean => (s.wait!.kind === 'train' ? !DIRECT_DEPLOY.has(pr.repo) : pr.repo === 'backend')
  const pending = left.some((x) => x.state !== 'live' && (x.state !== 'merged' || forLive(x.k.pr)))
  if (!pending && !about.unresolved) return false
  const read = (x: (typeof left)[number]): boolean => x.state === 'merged' || x.state === 'live' || now - (readsOf(db).cache.get(x.k.label)?.okAt ?? -Infinity) < FRESH_OK
  const { unread, held, ...wait } = s.wait!
  const since = about.unresolved || !left.every(read) ? (unread ?? now) : undefined
  if (since !== undefined && now - since >= UNREAD_MAX) return false
  if (held !== undefined && now - held >= HELD_MAX) return false
  db.flow.saveStep({ ...s, wait: { ...wait, until: now + RELEASE_CHECK_MS, ...(since !== undefined ? { unread: since } : {}), held: held ?? now } })
  return true
}

// ---------- the sweep ----------

// The team's GitHub connector; undefined when there is none.
export function changesReader(db: Db, call: (id: string, tool: string, args: Record<string, unknown>) => Promise<CallToolResult>): ReadPr | undefined {
  const host = (url: string | undefined): string => (url && URL.canParse(url) ? new URL(url).hostname : '')
  const github = db.connectors().find((c) => c.scope !== 'person' && host(c.url) === GITHUB_HOST)
  return github && githubReader((tool, args) => call(github.id, tool, args))
}

// One pass, each minute: one at a time, none while paused or with the new board off. Reads first, then decides with no
// wait in between, on the board as it is then. `read` is given, so it can be rehearsed with no network; without it, only the missing clocks are given.
export async function sweepChanges(deps: FlowDeps, read: ReadPr | undefined, settings: () => Settings, clock: () => number = Date.now): Promise<void> {
  const { db } = deps
  const goes = (): boolean => flowOn(settings()) && !settings().paused
  const reads = readsOf(db)
  if (reads.running || !goes()) return
  reads.running = true
  try {
    if (read) await readDue(deps, read, clock())
    if (!goes()) return
    const now = clock()
    const boards = new Set<string>()
    const each = (fn: (w: FlowWorld, c: FlowCard) => boolean): void => {
      for (const { w, c } of openCards(deps, now)) if (alone(c.id, false, () => fn(w, c))) boards.add(c.boardId)
    }
    holdReleases(deps, now) // before what is told, which only looks at waits still holding
    each((w, c) => giveClock(deps, w, c))
    if (read) {
      forget(db, now)
      const live = livePrs(db, now)
      const owners = new Map<string, Set<string>>()
      for (const { w, c } of openCards(deps, now))
        for (const p of alone(c.id, [], () => ownOf(db, w.board, c.id, stepsOf(w, c.id)))) owners.set(prLabel(p), (owners.get(prLabel(p)) ?? new Set()).add(c.id))
      each((w, c) => tellCard(deps, w, c, live, owners))
    }
    for (const boardId of boards) deps.emit({ type: 'flow', boardId })
  } finally {
    reads.running = false
  }
}
