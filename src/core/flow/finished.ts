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
import { cut } from './needs'
import { personRole } from './world'

// ---------- the switch ----------

const MODE = 'attention.boardMode'
type Mode = 'flow' | 'old'

// Which board the notices were last about, and since when. Unset: the new one was never on.
export function boardMode(db: Db): { mode: Mode; at: number } | undefined {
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

// Everything the other board waits for was there before: written as told. False: not everyone's items could be read, and
// the ones missing would be told as new later, so the sweep leaves it all for the next minute.
export function noteSwitch(deps: ItemsDeps, items: Map<string, Map<string, Keyed>>, now: number): boolean {
  const { db } = deps
  const mode: Mode = flowOn(deps.settings()) ? 'flow' : 'old'
  if ((boardMode(db)?.mode ?? 'old') === mode) return true
  if (db.people().some((p) => !items.has(p.id))) return false
  db.tx(() => {
    for (const [personId, keyed] of items) for (const k of keyed.values()) db.logNotice(quietRow(personId, k, k.at || now, now))
    db.setMeta(MODE, JSON.stringify({ mode, at: now }))
  })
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

// What came to a person by itself in this sweep: with them now, or, for who runs a board, cards with no one.
export function tellFallen(deps: ItemsDeps, personId: string, all: Keyed[], now: number): void {
  for (const none of [false, true]) {
    const items = all.filter((k) => (k.card?.mine === 'no_lead') === none)
    if (items.length < TOGETHER) {
      for (const k of items) deps.notice(noticeOf(k, personId))
      continue
    }
    const list = names(items.map((k) => (k.card?.id ? (k.card.stepTitle ?? k.card.title) : k.title)))
    const who = items[0]!.fell?.who
    deps.notice({
      type: none ? 'task_waiting' : 'task_for_me', origin: 'board', to: [personId], key: `flow:many:${none ? 'nolead' : 'fell'}:${now}`,
      title: L(none ? 'core.flow.needs.manyNoLead' : 'core.flow.needs.manyFell', { n: items.length }),
      body: who && items.every((k) => k.fell?.who === who) ? L('core.flow.needs.manyFrom', { who, cards: list }) : list
    })
    deps.db.tx(() => items.forEach((k) => deps.db.logNotice(quietRow(personId, k, now, now))))
  }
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
  for (const person of db.people()) {
    const sees = seenBy(db, person.id)
    const news = cards.filter((c) => {
      if (!sees(c) || c.suggestedBy || db.noticeByKey(person.id, `card_done:${c.id}:${c.doneAt}`)) return false
      // Not what they finished themselves, nor one brought back from the archive.
      return !db.flow.events({ cardId: c.id }).some((e) => e.at === c.doneAt && (e.by === person.id || e.what === 'restored'))
    })
    const one = (c: FlowCard) => {
      const steps = db.flow.steps(c.id)
      const body = steps.length && steps.every((s) => s.doneAt) ? L('core.flow.needs.doneSteps', { n: steps.length }) : L('core.flow.needs.doneEnd')
      return { type: 'card_done' as const, origin: 'board' as const, title: L('core.attentionItems.cardDone', { title: cut(c.title) }), body, key: `card_done:${c.id}:${c.doneAt}`, meta: { cardId: c.id } }
    }
    if (news.length < TOGETHER) {
      for (const c of news) deps.notice({ ...one(c), to: [person.id] })
      continue
    }
    deps.notice({
      type: 'card_done', origin: 'board', to: [person.id], key: `card_done:many:${news.at(-1)!.doneAt}`,
      title: L('core.flow.needs.doneMany', { n: news.length }), body: names(news.map((c) => c.title))
    })
    // After it: the app closed in between tells the same notice again, which its key stops.
    const now = deps.now?.() ?? Date.now()
    db.tx(() => news.forEach((c) => db.logNotice(quietRow(person.id, one(c), c.doneAt!, now))))
  }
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
