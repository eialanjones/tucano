// What else a person hears of the board besides what waits on them (needs.ts): the cards that got to the end, the
// board's part of the daily summary, and nothing at all when the switch goes from one board to the other.
import { randomUUID } from 'node:crypto'
import type { NoticeInput, NoticeRow } from '../../shared/attention'
import { canSee } from '../../shared/flow/rules'
import type { FlowCard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { flowOn, type Person } from '../../shared/types'
import type { ItemsDeps, Keyed } from '../attention-items'
import type { Db } from '../db'
import { isAdmin } from '../policy-people'
import { assignedWhen } from '../human-tasks'
import { cut, flowUnread, starts } from './needs'
import { personRole } from './world'

// ---------- the switch ----------

const MODE = 'attention.boardMode'
type Mode = 'flow' | 'old'

// Which board the notices were last about, and since when. Unset: the new one was never on. `left`: whose items couldn't be
// read then; theirs are written as told once they can.
export function boardMode(db: Db): { mode: Mode; at: number; left?: string[] } | undefined {
  try {
    return JSON.parse(db.meta(MODE) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}

// A row that was never sent: it only says this person was told, so the item is on the list and nothing comes out.
export function quietRow(personId: string, k: Pick<Keyed, 'type' | 'origin' | 'title' | 'body' | 'key' | 'agentId' | 'conversationId' | 'meta'>, at: number, now: number): NoticeRow {
  return { id: randomUUID(), personId, at, type: k.type, origin: k.origin, ...(k.agentId ? { agentId: k.agentId } : {}), ...(k.conversationId ? { conversationId: k.conversationId } : {}), title: k.title, body: k.body, key: k.key, level: 'off', reasons: [], inputs: {}, channels: [], ...(k.meta ? { meta: k.meta } : {}), batch: false, sentAt: now, escalated: true }
}

// Everything the other board waits for was there before: written as told.
export function noteSwitch(deps: ItemsDeps, items: Map<string, Map<string, Keyed>>, now: number): void {
  const { db } = deps
  const mode: Mode = flowOn(deps.settings()) ? 'flow' : 'old'
  const was = boardMode(db)
  const same = (was?.mode ?? 'old') === mode
  const due = db.people().map((p) => p.id).filter((id) => !same || was?.left?.includes(id))
  const left = due.filter((id) => !items.has(id))
  if (same && left.length === (was?.left?.length ?? 0)) return
  db.tx(() => {
    for (const personId of due) {
      const keyed = items.get(personId)
      if (!keyed) continue
      if (mode === 'old' && was) bringBack(db, personId, keyed, was.at)
      for (const k of keyed.values()) db.logNotice(quietRow(personId, k, k.at || now, now))
    }
    db.setMeta(MODE, JSON.stringify({ mode, at: same ? was!.at : now, ...(left.length ? { left } : {}) }))
  })
}

// The old board's own reminders (human-tasks.ts) go by the keys in the log: let go of, they would all come again when it is
// back. So with the new one on their rows are only done with, and those still true wait on the person again after it.
const REMINDER = /^task_for_me:[^:]+:\d+(:|$)/
function bringBack(db: Db, personId: string, keyed: Map<string, Keyed>, since: number): void {
  for (const r of db.seenNeeds(personId)) {
    const [, id, when, more] = r.key!.split(':')
    if (!REMINDER.test(r.key!) || r.actedAt! < since || (more && more !== '72h')) continue
    const t = more ? db.task(id!) : undefined
    if (more ? !t?.personId || t.state === 'done' || String(assignedWhen(t)) !== when : !keyed.has(r.key!)) continue
    db.noticeUnacted(personId, r.key!)
    db.markEscalated(r.id) // it had its time: nothing comes out now
  }
}

// ---------- rows that stay ----------

export const MANY = 'flow:many:'

// With the new board on, a row whose item isn't live and yet isn't let go of: one about a card that couldn't be read, the
// notice for many until it is sent (it may wait for the end of the quiet hours), and the old board's reminders.
export function keepsRow(deps: ItemsDeps, r: NoticeRow, now: number): boolean {
  if (!flowOn(deps.settings())) return false
  const key = r.key!
  if (flowUnread(key)) return true
  if (key.startsWith(MANY)) return r.sentAt === undefined && r.actedAt === undefined && r.level !== 'off'
  if (!REMINDER.test(key)) return false
  if (r.actedAt === undefined) deps.db.noticeActed(r.personId, r.id, now)
  return true
}

// Something more was given to them under a row that is still open. Within the hour of its last notice only the words change;
// after it, that row and its nudge are history, and the item is told again.
const HOUR = 60 * 60_000
export function toldAnew(db: Db, k: Keyed, open: NoticeRow[], now: number): boolean {
  if (!k.newest || k.shown === false) return false
  const row = open.find((r) => r.key === k.key)!
  if (k.newest <= (row.sentAt ?? row.at) + HOUR) return false
  for (const r of open) if (r === row || r.key === `${k.key}:again`) db.closeNotice(r.id, now)
  return true
}

// ---------- many at once ----------

const TOGETHER = 3 // from this many on, one notice for all: whoever publishes closes many cards, and who leaves had many
const NAMED = 3
const names = (all: string[]): string => {
  const named = all.slice(0, NAMED).map((x) => cut(x, 60)).join(', ')
  return all.length > NAMED ? L('core.flow.needs.andMore', { cards: named, n: all.length - NAMED }) : named
}

export const noticeOf = (k: Keyed, to: string): NoticeInput => ({ type: k.type, origin: k.origin, title: k.title, body: k.body, key: k.key, to: [to], ...(k.agentId ? { agentId: k.agentId } : {}), ...(k.conversationId ? { conversationId: k.conversationId } : {}), ...(k.meta ? { meta: k.meta } : {}) })

// What came to a person in this sweep, given or by itself, and, for who runs a board, the cards with no one. Returns the keys
// that couldn't be told, for the next minute.
export function tellMany(deps: ItemsDeps, personId: string, all: Keyed[], now: number): string[] {
  const { db } = deps
  const failed: string[] = []
  const tell = (items: Keyed[], fn: () => void): void => {
    try {
      db.tx(fn)
    } catch (e) {
      console.error('[attention] tell', personId, e)
      failed.push(...items.map((k) => k.key))
    }
  }
  for (const none of [false, true]) {
    const items = all.filter((k) => (k.card?.mine === 'no_lead') === none)
    if (items.length < TOGETHER) {
      for (const k of items) tell([k], () => deps.notice(noticeOf(k, personId)))
      continue
    }
    const list = names(items.map((k) => (k.card?.id ? (k.card.stepTitle ?? k.card.title) : k.title)))
    const fell = items.every((k) => k.fell)
    const who = fell ? items[0]!.fell!.who : items[0]!.from
    const one = !!who && items.every((k) => (fell ? k.fell!.who : k.from) === who)
    // With their rows or not at all: the app closed in between would tell them again.
    tell(items, () => {
      deps.notice({
        type: none ? 'task_waiting' : 'task_for_me', origin: 'board', page: 'needs', to: [personId], key: `${MANY}${none ? 'nolead' : fell ? 'fell' : 'given'}:${now}`,
        title: L(none ? 'core.flow.needs.manyNoLead' : fell ? 'core.flow.needs.manyFell' : 'core.flow.needs.manyGiven', { n: items.length }),
        body: one ? L(fell ? 'core.flow.needs.manyFrom' : 'core.flow.needs.manyBy', { who: starts(who), cards: list }) : list
      })
      for (const k of items) db.logNotice(quietRow(personId, k, now, now))
    })
  }
  return failed
}

// ---------- finished cards ----------

const seenBy = (db: Db, personId: string): ((c: FlowCard) => boolean) => {
  const boards = new Map(db.flow.boards().map((b) => [b.id, canSee(personRole(db, b, personId))]))
  return (c) => c.askedBy === personId && !!boards.get(c.boardId)
}

export function tellFlowFinished(deps: ItemsDeps, from: number, to: number): void {
  const { db } = deps
  const mode = boardMode(db)
  if (mode?.mode !== 'flow') return // the switch isn't noted yet: what finished before it is no news
  const cards = db.flow.finishedBetween(Math.max(from, mode.at), to)
  if (!cards.length) return
  const now = deps.now?.() ?? Date.now()
  // One card or one person that fails stops no one else's.
  const guard = (id: string, fn: () => void): void => {
    try {
      fn()
    } catch (e) {
      console.error('[flow] finished', id, e)
    }
  }
  const one = (c: FlowCard) => {
    const steps = db.flow.steps(c.id)
    const body = steps.length && steps.every((s) => s.doneAt) ? L('core.flow.needs.doneSteps', { n: steps.length }) : L('core.flow.needs.doneEnd')
    return { type: 'card_done' as const, origin: 'board' as const, title: L('core.attentionItems.cardDone', { title: cut(c.title) }), body, key: `card_done:${c.id}:${c.doneAt}`, meta: { cardId: c.id } }
  }
  for (const person of db.people()) guard(person.id, () => {
    const sees = seenBy(db, person.id)
    const news: { c: FlowCard; n: ReturnType<typeof one> }[] = []
    for (const c of cards) guard(c.id, () => {
      if (!sees(c) || c.suggestedBy || db.noticeByKey(person.id, `card_done:${c.id}:${c.doneAt}`)) return
      // Not what they finished themselves, nor one brought back from the archive.
      if (!db.flow.events({ cardId: c.id }).some((e) => e.at === c.doneAt && (e.by === person.id || e.what === 'restored'))) news.push({ c, n: one(c) })
    })
    if (news.length < TOGETHER) {
      for (const { n } of news) deps.notice({ ...n, to: [person.id] })
      return
    }
    db.tx(() => {
      deps.notice({
        type: 'card_done', origin: 'board', page: 'needs', to: [person.id], key: `card_done:many:${news.at(-1)!.c.doneAt}`,
        title: L('core.flow.needs.doneMany', { n: news.length }), body: names(news.map(({ c }) => c.title))
      })
      for (const { c, n } of news) db.logNotice(quietRow(person.id, n, c.doneAt!, now))
    })
  })
}

// ---------- the daily summary ----------

export function flowDigest(deps: ItemsDeps, person: Person, since: number): string[] {
  const { db } = deps
  const theirs = seenBy(db, person.id)
  const finished = db.flow.finishedBetween(since, deps.now?.() ?? Date.now()).filter(theirs).length
  const started = db.flow.cardsWith('started', since).filter((c) => !c.archivedAt && theirs(c)).length
  const working = isAdmin(person) ? new Set(db.flow.openWorks().filter((x) => x.state === 'going').map((x) => x.agentId)).size : 0
  return [
    ...(finished ? [L('core.flow.needs.digestFinished', { n: finished })] : []),
    ...(started ? [L('core.flow.needs.digestStarted', { n: started })] : []),
    ...(working ? [L('core.attentionItems.workingAgentsAreWorkingNow', { working })] : [])
  ]
}
