// What the board waits on each person for: an ok, a subtask handed in, what was given to them, a suggestion, and, to look
// into, a card that stopped. Worked out from the board as it is; the engine only leaves marks, and the sweep
// (attention-items.ts) is the only one that tells. The board is read once for everyone and kept a few seconds.
import type { FlowNeed, NoticeType } from '../../shared/attention'
import { canSee, doerOf, isHalted, isSettled, leadOf, openHere, roleOn, seesBoard, stepWaits, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowEvent, FlowGiven, FlowStep, FlowWork } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { CoreEvent } from '../../shared/rpc'
import { flowOn, type Person } from '../../shared/types'
import type { NotifyMeta } from '../../shared/watch'
import type { ItemsDeps, Keyed } from '../attention-items'
import type { Db } from '../db'
import { stuckReason } from './engine-settle'
import { loadWorld } from './world'

const KEEP = 5_000 // how long one read serves everyone: the list is read often while a reply streams
const PAUSE = 300 // many changes come together: the screens hear of them once

export const cut = (s: string, max = 80): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const nameOf = (db: Db, id: string | undefined): string => (id ? (db.agent(id)?.name ?? db.person(id)?.name ?? db.formerPeople().find((p) => p.id === id)?.name) : undefined) || L('core.flow.words.someone')
// A sentence that begins with a name, or with "someone".
export const starts = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

// ---------- one read for everyone ----------

interface Read {
  at: number
  deps: ItemsDeps
  rows: Map<string, Keyed[]> // by person, in the order one of them is shown for each card
  asked: Map<string, FlowWork> // the sessions with a question or an approval open, by their start message
  bad: Set<string> | 'board' // the cards that couldn't be read, or a whole board: what they say of anyone isn't known
}
let kept: Read | undefined
let last: ItemsDeps | undefined // who read last, to look again once what was kept is gone
const given = new Map<string, Keyed[]>() // what each person was last answered: what their screens show

export const flowNeedsCache = {
  drop: (): void => void (kept = undefined),
  read(deps: ItemsDeps, now: number): Read {
    last = deps
    if (!kept || kept.deps.db !== deps.db || Math.abs(now - kept.at) > KEEP) kept = readAll(deps, now)
    return kept
  }
}

// ---------- what is told ----------

interface Row {
  to: string[]
  key: string
  type: NoticeType
  title: string
  body: string
  at: number
  agentId?: string | undefined
  card: FlowNeed
  newest?: number
  fell?: { who?: string }
  from?: string
  silent?: true
  shown?: false
}

// Who had it, by name, once they are off the board: someone who only does other work there now is no reason to give.
function leftBy(db: Db, w: FlowWorld, id: string | undefined): { who?: string } {
  const here = !!id && (w.anAgent(id) ? w.isAgent(id) && canSee(roleOn(w.board, { id, agent: true })) : w.isPerson(id) && seesBoard(w, id))
  return id && !here ? { who: nameOf(db, id) } : {}
}

const said = new Set<string>() // what is in the console already: it is read every few seconds
function readAll(deps: ItemsDeps, now: number): Read {
  const { db } = deps
  const read: Read = { at: now, deps, rows: new Map(), asked: new Map(), bad: new Set() }
  const migrated = db.flow.migratedAt()
  // One that can't be read stops only itself: the others still reach everybody.
  const reading = (id: string, fn: () => void, failed: () => void): void => {
    try {
      fn()
      said.delete(id)
    } catch (e) {
      failed()
      if (!said.has(id)) console.error('[flow] needs', id, e)
      said.add(id)
    }
  }
  for (const board of db.flow.boards()) reading(board.id, () => {
    const w = loadWorld(db, board, deps.settings(), now)
    for (const x of w.works) if (x.asked) read.asked.set(x.messageId, x)
    // Whoever lost the board hears nothing of it: its admins do, once for all the cards.
    const sees = (id: string): boolean => w.isPerson(id) && seesBoard(w, id)
    const admins = db.people().filter((p) => roleOn(board, { id: p.id, agent: false, isOwner: p.id === w.ownerId }) === 'admin').map((p) => p.id)
    const add = ({ to, agentId, ...row }: Row): void => {
      const ref = row.card.mine === 'asker_out' ? board.id : row.card.mine === 'step_ok' ? row.card.stepId! : row.card.id
      const meta: NotifyMeta = row.card.id ? { cardId: row.card.id, ...(row.card.stepId ? { stepId: row.card.stepId } : {}), taskId: ref } : {}
      for (const id of to.filter(sees)) {
        const person = db.person(id)
        // About an agent this person can't reach the notice would go nowhere: its name is said, as on the board, no more.
        const known = !!agentId && !!person && !!db.agent(agentId) && !deps.people.agentHidden(person, agentId)
        const item: Keyed = { ...row, origin: 'board', ref, meta: { ...meta, ...(known ? { agentId } : {}) }, ...(known ? { agentId } : {}) }
        const had = read.rows.get(id)
        if (had) had.push(item)
        else read.rows.set(id, [item])
      }
    }
    const works = new Map<string, FlowWork[]>()
    for (const x of w.works) if (x.stuck) works.set(x.cardId, [...(works.get(x.cardId) ?? []), x])
    const out = new Map<string, number>()
    for (const c of w.cards) {
      if (isSettled(board, c)) continue
      reading(c.id, () => {
        cardRows(db, w, c, admins, works.get(c.id) ?? [], migrated).forEach(add)
        if (c.askerOut && !seesBoard(w, c.askedBy)) out.set(c.askedBy, (out.get(c.askedBy) ?? 0) + 1)
      }, () => void (read.bad !== 'board' && read.bad.add(c.id)))
    }
    for (const [who, n] of out)
      add({
        to: admins, key: `flow:${board.id}:${who}:out`, type: 'task_waiting', at: 0, card: { mine: 'asker_out', boardId: board.id },
        title: L('core.flow.engine.askerOutTitle', { name: nameOf(db, who) }), body: L('core.flow.engine.askerOutBody', { n })
      })
  }, () => void (read.bad = 'board'))
  return read
}

// In the order that decides which one a person sees.
function cardRows(db: Db, w: FlowWorld, c: FlowCard, admins: string[], stuck: FlowWork[], migrated: number | undefined): Row[] {
  const title = cut(c.title)
  const about = (mine: Exclude<FlowNeed['mine'], 'asker_out'>, step?: FlowStep): FlowNeed => ({ mine, boardId: c.boardId, id: c.id, title: c.title, ...(step ? { stepId: step.id, stepTitle: step.title } : {}) })
  if (c.suggestedBy)
    return [{
      to: [c.askedBy], key: `flow:${c.id}:suggest`, type: 'task_suggested', at: c.createdAt, agentId: c.suggestedBy, card: about('suggested'),
      title: L('core.flow.needs.suggestTitle', { card: title }), body: starts(L('core.flow.needs.suggestBody', { agent: nameOf(db, c.suggestedBy) }))
    }]
  const rows: Row[] = []
  // What waited for who asked before, and is with who asks now.
  const passed = (to: string, at: number): Pick<Row, 'fell'> => (c.fell?.to === to && at <= c.fell.at ? { fell: leftBy(db, w, c.fell.from) } : {})
  const open = openHere(w, c)
  if (c.you?.for === 'ok') {
    const asked = db.flow.events({ cardId: c.id }).findLast((e) => e.what === 'ok_asked')?.by ?? c.lead
    rows.push({
      ...passed(c.you.who, c.you.at), to: [c.you.who], key: `flow:${c.id}:ok:${c.you.at}`, type: 'delivery_for_me', at: c.you.at, agentId: asked, card: about('ok'),
      title: L('core.flow.needs.okTitle', { card: title }), body: starts(L('core.flow.needs.okBody', { agent: nameOf(db, asked) }))
    })
  }
  // The one that waits longest first: a new one doesn't take its place.
  const handed = open.filter((s) => s.wait?.kind === 'person' && s.wait.about).sort((a, b) => a.wait!.since - b.wait!.since)
  for (const s of handed) {
    // One brought from the old board doesn't say who did it, and may be work that stopped halfway: nothing was handed in.
    const agent = [s.doneBy, s.who, c.lead, c.maker].find((id) => id && w.anAgent(id))
    const stopped = !s.doneBy && !s.result
    rows.push({
      ...passed(s.wait!.about!, s.wait!.since), to: [s.wait!.about!], key: `flow:${c.id}:step_ok:${s.id}:${s.wait!.since}`, type: 'delivery_for_me', at: s.wait!.since, agentId: agent, card: about('step_ok', s),
      title: stopped ? L('core.flow.needs.okTitle', { card: cut(s.title) }) : starts(L('core.flow.needs.stepTitle', { agent: nameOf(db, agent), step: cut(s.title) })),
      body: stopped ? L('core.flow.needs.stoppedBody', { card: title, why: cut(s.wait!.text, 160) }) : L('core.flow.needs.stepBody', { card: title })
    })
  }
  rows.push(...toDo(db, w, c, open, migrated).map(({ who, by, at, from, newest, n, step }): Row => {
    const fell = by === 'app' ? leftBy(db, w, from) : undefined
    return {
      ...(fell ? { fell } : { from: nameOf(db, by) }), newest, to: [who], key: `flow:${c.id}:do`, type: 'task_for_me', at, card: about('steps', step),
      title: L('core.flow.needs.doTitle', { what: step ? cut(step.title) : title }),
      body: n > 1 ? L('core.flow.needs.doMany', { n }) : !fell ? starts(L('core.flow.needs.doBody', { who: nameOf(db, by) })) : fell.who ? L('core.flow.needs.fellFrom', { who: fell.who }) : L('core.flow.needs.fell')
    }
  }))
  for (const x of stuck) {
    // `told` is who the engine left it to; an agent there is the area's head, who has it. A person's stop tells no one.
    if (x.stuck!.why === 'stopped' || !x.stuck!.told || w.anAgent(x.stuck!.told) || isHalted(c, x.agentId)) continue
    rows.push({
      to: seesBoard(w, c.askedBy) ? [c.askedBy] : admins, key: `flow:${c.id}:${x.agentId}:stuck:${x.stuck!.at}`, type: 'task_waiting', at: x.stuck!.at, agentId: x.agentId, card: about('stuck'),
      title: L('core.flow.engine.stuckTitle', { card: title }), body: starts(stuckReason(db, x))
    })
  }
  if (c.noLead && c.noLead !== 'new' && !c.lead)
    rows.push({ ...(c.noLead === 'back' ? { silent: true as const } : { fell: {} }), to: admins, key: `flow:${c.id}:nolead`, type: 'task_waiting', at: c.stageAt, card: about('no_lead'), title: L('core.flow.engine.noLeadTitle', { card: title }), body: L('core.flow.engine.noLeadBody') })
  // Last: anything else about the card says more. They know they took it, so it is only listed, and not while only others
  // have something to do.
  const lead = leadOf(w, c)
  if (c.took && lead) {
    const theirs = open.filter((s) => doerOf(w, c, s) === lead && !stepWaits(w, s))
    rows.push({
      silent: true, ...(open.length && !theirs.length ? { shown: false as const } : {}), to: [lead], key: `flow:${c.id}:took:${c.took.at}`, type: 'task_for_me', at: c.took.at, card: about('steps'),
      title: L('core.flow.needs.doTitle', { what: title }),
      body: theirs.length > 1 ? L('core.flow.needs.doMany', { n: theirs.length }) : theirs[0] ? L('core.flow.needs.tookOne', { step: cut(theirs[0].title) }) : L('core.flow.needs.took')
    })
  }
  return rows
}

// ---------- what someone gave them to do ----------

// The same card or subtask is "with you" on the board (view-board.ts, mineOf) whoever put it there; here only what came
// from someone else, or by itself, counts. `step`: when it is one subtask alone; `newest`: when the last of it came.
function toDo(db: Db, w: FlowWorld, c: FlowCard, open: FlowStep[], migrated: number | undefined): (FlowGiven & { who: string; newest: number; n: number; step?: FlowStep })[] {
  const lead = leadOf(w, c)
  const people = [...new Set([lead, ...open.map((s) => doerOf(w, c, s))])].filter((id): id is string => !!id && w.isPerson(id))
  return people.flatMap((who) => {
    const theirs = open.filter((s) => doerOf(w, c, s) === who && !stepWaits(w, s))
    const whole = lead === who && (!open.length || theirs.length) ? givenTo(db, c, undefined, who, migrated) : undefined
    const given = theirs.flatMap((step) => {
      const g = step.who === who ? givenTo(db, c, step, who, migrated) : step.given?.to === who ? step.given : fellTo(step, who)
      return g ? [{ step, ...g }] : []
    })
    const newest = Math.max(0, whole?.at ?? 0, ...given.map((g) => g.at))
    if (whole) return [{ who, ...whole, newest, n: 1 }]
    const first = given.sort((a, b) => a.at - b.at)[0]
    return first ? [{ who, by: first.by, at: first.at, ...(first.from ? { from: first.from } : {}), newest, n: given.length, ...(given.length === 1 ? { step: first.step } : {}) }] : []
  })
}

// Another's by name, or once: it is this person's while that one can't do it. With no mark yet, the engine hasn't passed.
function fellTo(s: FlowStep, who: string): FlowGiven | undefined {
  if (s.fell?.to === who) return { by: 'app', at: s.fell.at, from: s.fell.from }
  return s.who ? { by: 'app', at: 0, from: s.who } : undefined
}
// Whether this person put the card with themselves in this event.
const took = (e: FlowEvent, who: string): boolean =>
  e.by === who && (e.what === 'taken' || (e.what === 'given' && e.data?.['to'] === who) || (['moved', 'sent_back'].includes(e.what) && (e.data?.['was'] as { lead?: string } | undefined)?.lead !== who))
function givenTo(db: Db, c: FlowCard, step: FlowStep | undefined, who: string, migrated: number | undefined): FlowGiven | undefined {
  const it = step ?? c
  if (it.given) return it.given.by === who ? undefined : it.given
  // The old board didn't say who gave what: theirs when someone else asked for the card, or it was written for them.
  if (migrated === undefined || it.createdAt >= migrated || (c.askedBy === who && !step?.guide)) return undefined
  // Taken since then, by themselves: anyone else would have left a name.
  const self = db.flow.events({ cardId: c.id }).some((e) => e.at >= migrated && (step ? e.by === who && e.what === 'steps_given' && !!(e.data?.['steps'] as string[] | undefined)?.includes(step.id) : took(e, who)))
  return self ? undefined : { by: c.askedBy === who ? (c.createdBy && c.createdBy !== who ? c.createdBy : '') : c.askedBy, at: it.createdAt }
}

// ---------- for one person ----------

// Whether a row is about something that couldn't be read last time: it may be live still, so it isn't let go of.
export const flowUnread = (key: string): boolean => {
  const bad = kept?.bad
  return !!bad && key.startsWith('flow:') && (bad === 'board' || bad.has(key.split(':')[1]!))
}

// Every item that is live, with `shown: false` on the ones that stay behind another: one row for each card, and none while
// a question or an approval of the card waits on this person, for the inbox has it. The sweep keeps a hidden one's row
// open, or it would be told again once it shows.
export function flowNeeds(deps: ItemsDeps, person: Person, now: number): Keyed[] {
  const { rows, asked } = flowNeedsCache.read(deps, now)
  const mine = rows.get(person.id) ?? []
  const cards = new Set(mine.map((k) => k.card?.id))
  // An answer changes nothing on the board, so this is never kept. The inbox itself says what is open and for whom.
  const taken = new Set<string>()
  if ([...asked.values()].some((x) => cards.has(x.cardId))) {
    const inbox = deps.people.inbox(person, now)
    for (const { id, agentId } of [...inbox.questions, ...inbox.approvals.map((a) => ({ id: a.messageId, agentId: a.agentId }))]) {
      const work = asked.get(deps.db.message(id)?.threadId ?? id)
      if (work?.agentId === agentId) taken.add(work.cardId)
    }
  }
  // One they said OK to is off their list already (attention-items.ts): it leaves the card's place to the next. What came
  // to them after that OK is new: the row is theirs `again`.
  const seen = new Map(mine.length ? deps.db.seenNeeds(person.id).map((r) => [r.key, r.actedAt!] as const) : [])
  const all = mine.map((k): Keyed => {
    const card = k.card?.id
    if (!card) return k
    // An OK to what they were given there is one to the card they took, too.
    const mineToo = k.silent && k.card?.mine === 'steps' && (seen.get(`flow:${card}:do`) ?? 0) > k.at
    if (k.shown === false || mineToo || taken.has(card)) return { ...k, shown: false }
    const ok = seen.get(k.key)
    const again = ok !== undefined && (k.newest ?? 0) > ok
    if (ok === undefined || again) taken.add(card)
    return again ? { ...k, again } : k
  })
  given.set(person.id, all)
  return all
}

// ---------- the screens hear of it ----------

// Wraps the core's emit: after a change on a board the kept read goes, and when someone's list is no longer what they were
// last answered, the screens read theirs again.
export function onFlowEvent(emit: (e: CoreEvent) => void): (e: CoreEvent) => void {
  let before: Map<string, Keyed[]> | undefined // as it was when the change came; set while a look is due
  const shows = (all: Keyed[]): string => JSON.stringify(all.flatMap((k) => (k.shown === false ? [] : [k.key, k.title, k.body])))
  const look = (): void => {
    const was = before!
    before = undefined
    const deps = last
    if (!deps || !flowOn(deps.settings())) return
    try {
      const now = deps.now?.() ?? Date.now()
      // Everyone is asked, not only until one differs: what they were answered is up to date after it.
      const stale = deps.db.people().filter((p) => shows(was.get(p.id) ?? []) !== shows(flowNeeds(deps, p, now)))
      if (stale.length) emit({ type: 'inbox' })
    } catch (e) {
      console.error('[flow] needs', e)
    }
  }
  return (e) => {
    emit(e)
    if (e.type !== 'flow') return
    flowNeedsCache.drop()
    if (before) return
    before = new Map(given)
    setTimeout(look, PAUSE).unref?.()
  }
}
