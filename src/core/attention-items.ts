// What waits on a person ("needs you"): their inbox plus what the board, the goals and the routines
// say needs them. One list for the app and the watch, and the sweep that tells each new item once, closes the ones
// that went away, nudges the ones that wait too long, and writes the daily summary. Plain functions with their
// dependencies handed in; src/core/index.ts wires them (the tick order is in the note at sweepNeeds).
import { randomUUID } from 'node:crypto'
import { localMinutes, type AttentionItem, type AttentionPrefs, type FlowNeed, type NoticeInput, type NoticeRow, type NoticeType, type Origin } from '../shared/attention'
import { L } from '../shared/lang'
import { cameBack } from '../shared/board-work'
import { goalAlerts, tasksOfGoal, type GoalAlert } from '../shared/goals'
import { delegating, flowOn, type DispatchState, type Person, type Settings, type Task } from '../shared/types'
import type { NotifyMeta } from '../shared/watch'
import type { Db } from './db'
import type { People } from './people'
import { isAdmin } from './policy-people'
import { approvalTitle } from './watch'
import { humanize } from './watch-skill'
import { assignedWhen, assignmentWords } from './human-tasks'
import { stuckWords } from './board-wait'
import { isBlocked } from './goals'
import { MANY, boardMode, flowDigest, keepsRow, noteSwitch, noticeOf, quietRow, tellFlowFinished, tellMany, toldAnew } from './flow/finished'
import { flowNeeds } from './flow/needs'

export interface RoutineProblem {
  routineId: string
  name: string
  why: 'running' | 'missed' | 'poll_error'
  detail?: string
  owner: string // the person it is for
  day: string // the day it was seen on (YYYY-MM-DD), or for a poll error a short hash of its text: told once per day or per error
}

export interface ItemsDeps {
  db: Db
  people: People
  notice: (n: NoticeInput) => void
  prefsOf: (personId: string) => AttentionPrefs
  settings: () => Settings // which board is on (flowOn)
  dispatchState: () => DispatchState | undefined
  routineProblems: () => RoutineProblem[]
  now?: () => number
}

const HOUR = 3_600_000
const DAY = 86_400_000
const nowOf = (deps: ItemsDeps): number => deps.now?.() ?? Date.now()

// How urgent each kind is on the list: smaller first. Inside a kind, the oldest first.
export const NEED_RANK: Record<string, number> = {
  approval_risk: 0, approval: 1, question: 2, delivery_for_me: 3, review_for_me: 4, raised_hand: 5, task_waiting: 5, task_for_me: 5, failed: 6, account_limit: 7, goal_alert: 8, task_suggested: 9
}
const rankOf = (t: NoticeType): number => NEED_RANK[t] ?? 10

// The keys the sweep owns: its items come from the live state, never from the log. A task_for_me's 24 h reminder is one
// of them (its task is still the person's while it is open). The owner's 72 h row is not: the owner's list does not hold
// that task, so the sweep would close it at once; human-tasks closes it when the task closes. A board wait (`wait:`) is
// one: told by board-wait.ts when it starts, it leaves when the task no longer waits that way (accepted, moved on, extended).
// The new board's (`flow:`, flow/needs.ts) are all of this kind.
const MANAGED = /^(delivery|suggest|stuck|goal|limit|routine|wait|flow):|^task_for_me:[^:]+:\d+(:again|:cover|:knock|:24h)?$/
// What only the old board closes: with the new one on nobody does, so the sweep lets go of it.
const OLD_BOARD = /^(cant|left):|^task_for_me:[^:]+:\d+:72h(:|$)/
const managed = (deps: ItemsDeps, key: string): boolean => MANAGED.test(key) || (OLD_BOARD.test(key) && flowOn(deps.settings()))
const SUFFIX = /:(again|cover|knock|24h)$/
const DECIDED = /^(approval|question):/ // closed when the inbox no longer lists them (decided, answered)
// What opening an item from the list settles: nothing is left to do about it but look. An account limit, a goal alert, a
// routine problem, a board wait, a person who could not do a task or left it, a person's 72 h silence. A raised hand is
// settled only by its "OK" button: opening its conversation keeps it on the list.
// It leaves the list until it goes away and comes back (a log row: it is done). The others leave when their thing is
// done: decided, answered, accepted, asked again.
// A stuck wait is not one: it waits on a choice (one more day, or back to To do, on the board).
const SEEN_ON_OPEN = /^(goal|routine|raise|cant|left):|^task_for_me:[^:]+:\d+:72h$/
export const settledByOpening = (key: string): boolean => SEEN_ON_OPEN.test(key)
const BASELINE = 'baseline' // the marker row: this person's existing items were taken as already told
// Of these kinds a cover only gets the nudge row; the inbox already lists them for whoever may decide.
const INBOX_KINDS: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me']
// What a cover is ever escalated (an account limit only when the cover is an admin): the rest waits for the person who is away.
export const COVER_KINDS: readonly NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me', 'account_limit']

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const nameOf = (db: Db, id?: string): string => (id ? db.agent(id)?.name : undefined) ?? L('core.attentionItems.agent')

// ---------- what the live state says needs the person ----------

// One item the live state keeps: `key` is both its dedupe key and the log row's.
export interface Keyed {
  key: string
  type: NoticeType
  origin: Origin
  title: string
  body: string
  agentId?: string
  conversationId?: string
  meta?: NotifyMeta
  ref: string
  at: number
  card?: FlowNeed // a row of the new board
  shown?: false // live, but behind another row of the same card: neither told nor listed
  newest?: number // when the last thing the row stands for came to them
  silent?: true // they know of it already: listed, logged as told
  again?: true // after their OK something else came under the same key: listed and told anew
  fell?: { who?: string } // it came by itself; `who`: who had it and left. Many at once are one notice
  from?: string // who gave it to them, by name: many of these are one notice too
}

function deliveries(db: Db, tasks: Task[]): Keyed[] {
  return tasks
    .filter((t) => t.state === 'review' && t.reviewStage === 'person' && !!t.delivery && !t.suggestedBy)
    .map((t) => {
      const d = t.delivery!
      const checked = t.reviewerAgentId ? L('core.attentionItems.nameofAlreadyCheckedItIts', { nameOf: nameOf(db, t.reviewerAgentId) }) : L('core.attentionItems.itNeedsYourOk')
      // Nothing was handed in (work that stopped): it says so, with what whoever sent it up wrote.
      const stopped = d.unfinished ? L('core.boardWait.taskStuckTitle', { title: oneLine(t.title, 80) }) : undefined
      return {
        key: `delivery:${t.id}:${d.at}`,
        type: 'delivery_for_me' as const,
        origin: 'board' as const,
        title: stopped ?? L('core.attentionItems.nameofHandedInOneline', { nameOf: nameOf(db, t.agentId), oneLine: oneLine(t.title, 80) }),
        body: stopped && t.reviewNote ? oneLine(t.reviewNote, 200) : checked,
        ...(t.agentId ? { agentId: t.agentId } : {}),
        ...(t.conversationId ? { conversationId: t.conversationId } : {}),
        meta: { taskId: t.id, ...(t.agentId ? { agentId: t.agentId } : {}) },
        ref: t.id,
        at: d.at
      }
    })
}

function suggestions(db: Db, tasks: Task[]): Keyed[] {
  return tasks
    .filter((t) => !!t.suggestedBy && t.state !== 'done')
    .map((t) => ({
      key: `suggest:${t.id}`,
      type: 'task_suggested' as const,
      origin: 'board' as const,
      title: L('core.attentionItems.suggestedTaskOneline', { oneLine: oneLine(t.title, 80) }),
      body: L('core.attentionItems.nameofSuggestsThisTaskAccept', { nameOf: nameOf(db, t.suggestedBy) }),
      agentId: t.suggestedBy!,
      ...(t.conversationId ? { conversationId: t.conversationId } : {}),
      meta: { taskId: t.id, agentId: t.suggestedBy! },
      ref: t.id,
      at: t.createdAt
    }))
}

// What other people (or agents on their behalf) gave this person to do: told once, and closed when it is done or passed on.
// The key is the one the assignment's own notice uses (human-tasks assignTo), so the two are one row.
function assignedToMe(db: Db, person: Person): Keyed[] {
  const out: Keyed[] = []
  for (const t of db.assignedTo(person.id)) {
    if (isBlocked(db, t)) continue // a step not yet theirs
    const key = `task_for_me:${t.id}:${assignedWhen(t)}`
    const base = { key, type: 'task_for_me' as const, meta: { taskId: t.id }, ref: t.id, at: assignedWhen(t) }
    if (cameBack(t)) {
      // One row for a task that came back to its owner, in the words of who gave up; myTaskCant tells it with this same key.
      const name = t.progress!.about!
      const text = t.progress!.text
      const prefix = L('core.humanTasks.nameCouldNotWhy', { name, why: '' })
      out.push({ ...base, origin: 'person', title: L('core.humanTasks.nameCouldNotOneline', { name, oneLine: oneLine(t.title, 80) }), body: text.startsWith(prefix) ? text.slice(prefix.length) : text })
      continue
    }
    // Held by its own owner with no notice ever told (they took it back, or made it for themself): no one asked them, so no row.
    if (t.personId === t.owner && !db.noticeByKey(person.id, key)) continue
    out.push({ ...base, origin: 'board', ...assignmentWords(db, t, person) })
  }
  return out
}

// A task that stopped waiting (it waited WAIT_MAX_ROUNDS times on the same thing) with no head to take it over. The key
// and words are the ones board-wait.ts told, so the row it logged is this one; it leaves when the wait ends or changes,
// or the task is accepted or removed. A wait on someone outside the team is not the person's to act on: it stays on the
// board with the day it will be checked again.
function waits(db: Db, tasks: Task[]): Keyed[] {
  const out: Keyed[] = []
  for (const t of tasks) {
    const p = t.progress
    if (t.state !== 'doing' || p?.stuckAt === undefined || !t.agentId || !t.workMessageId) continue
    const conversationId = db.messageConversation(t.workMessageId)
    if (!conversationId) continue // the same rule board-wait.ts tells by: no thread, no notice
    const w = stuckWords(t, p.stuckAt, nameOf(db, t.agentId), p.rounds ?? 0, p.waitingOn ?? p.text)
    out.push({ key: w.key, type: 'task_waiting', origin: 'board', title: w.title, body: w.body, agentId: t.agentId, conversationId, meta: { agentId: t.agentId, taskId: t.id }, ref: t.id, at: p.stuckAt })
  }
  return out
}

// An agent the board stopped asking: it tried twice and nothing changed on the task. The task's owner, or an admin
// when it has none, is who it waits on.
function stuck(deps: ItemsDeps, person: Person): Keyed[] {
  const { db } = deps
  const out: Keyed[] = []
  for (const a of deps.dispatchState()?.agents ?? []) {
    if (a.state !== 'stuck') continue
    const task = a.nowTaskId ? db.task(a.nowTaskId) : undefined
    if (task ? task.owner !== person.id : !isAdmin(person)) continue
    if (deps.people.agentHidden(person, a.agentId)) continue
    out.push({
      key: `stuck:${a.agentId}:${a.nowTaskId ?? ''}`,
      type: 'failed',
      origin: 'board',
      title: task ? L('core.attentionItems.nameofIsStuckOnOneline', { nameOf: nameOf(db, a.agentId), oneLine: oneLine(task.title, 80) }) : L('core.attentionItems.nameofIsStuck', { nameOf: nameOf(db, a.agentId) }),
      body: L('core.attentionItems.iAskedTwiceAndNothingChanged'),
      agentId: a.agentId,
      ...(task?.conversationId ? { conversationId: task.conversationId } : {}),
      meta: { agentId: a.agentId, ...(task ? { taskId: task.id } : {}) },
      ref: task?.id ?? a.agentId,
      at: task?.startedAt ?? task?.createdAt ?? 0
    })
  }
  return out
}

function goalsOf(db: Db, person: Person, tasks: Task[]): Keyed[] {
  const goals = db.goals(person.id).filter((g) => g.state === 'active')
  if (!goals.length) return []
  const epics = db.epics(person.id)
  const readings = db.readings(person.id)
  const out: Keyed[] = []
  for (const g of goals) {
    for (const alert of goalAlerts(g, epics, tasksOfGoal(tasks, epics, g.id), readings)) {
      const title = ((): string => {
        const t = oneLine(g.title, 80)
        if (alert === 'guard-worse') return L('core.attentionItems.goalWithABadSignT', { t })
        if (alert === 'work-ending') return L('core.attentionItems.goalWithTheWorkRunningOut', { t })
        return L('core.attentionItems.goalAlreadyReachedT', { t })
      })()
      const body: Record<GoalAlert, string> = {
        'guard-worse': L('core.attentionItems.whatWasNotAllowedToGetWorse'),
        'work-ending': L('core.attentionItems.thereIsAlmostNoTaskLeftAnd'),
        'reached-early': L('core.attentionItems.goalGotThereBeforeTheWork')
      }
      out.push({ key: `goal:${g.id}:${alert}`, type: 'goal_alert', origin: 'board', title, body: body[alert], ref: g.id, at: g.createdAt })
    }
  }
  return out
}

function routines(deps: ItemsDeps, person: Person): Keyed[] {
  return deps
    .routineProblems()
    .filter((r) => r.owner === person.id)
    .map((r) => ({
      key: `routine:${r.routineId}:${r.why}:${r.day}`,
      type: 'failed' as const,
      origin: 'routine' as const,
      title:
        r.why === 'missed'
          ? L('core.attentionItems.routineNameDidNotRun', { name: r.name })
          : r.why === 'running'
            ? L('core.attentionItems.routineNameHasBeenRunning', { name: r.name })
            : L('core.attentionItems.routineNameCouldNotCheck', { name: r.name }),
      body: r.detail ? oneLine(r.detail, 200) : L('core.attentionItems.openTheRoutineToSeeWhatHappened'),
      ref: r.routineId,
      at: 0
    }))
}

// Everything the sweep keeps for one person (the kinds that are not in the inbox).
function keyedFor(deps: ItemsDeps, person: Person, now: number): Keyed[] {
  if (flowOn(deps.settings())) return [...flowNeeds(deps, person, now), ...routines(deps, person)]
  const tasks = deps.db.tasks(person.id)
  // The same visibility the log's rows get: the conversation is the person's and the agent is not hidden from them.
  const visible = (k: Keyed): boolean => (!k.conversationId || deps.people.canSeeFrom(person, k.conversationId)) && (!k.agentId || !deps.people.agentHidden(person, k.agentId))
  return [...deliveries(deps.db, tasks).filter(visible), ...suggestions(deps.db, tasks).filter(visible), ...waits(deps.db, tasks).filter(visible), ...assignedToMe(deps.db, person), ...stuck(deps, person), ...goalsOf(deps.db, person, tasks), ...routines(deps, person)]
}

// ---------- the list ----------

export function attentionItems(deps: ItemsDeps, personId: string): AttentionItem[] {
  const { db } = deps
  const person = db.person(personId)
  if (!person) return []
  const now = nowOf(deps)
  const out = new Map<string, AttentionItem>()
  const add = (i: Omit<AttentionItem, 'rank'>): void => {
    if (!out.has(i.id)) out.set(i.id, { ...i, rank: rankOf(i.type) })
  }

  // What the inbox already lists: approvals they can decide, questions for them, skills and documents to approve.
  const inbox = deps.people.inbox(person, now)
  for (const a of inbox.approvals) {
    add({ id: `approval:${a.id}`, type: a.highRisk ? 'approval_risk' : 'approval', agentId: a.agentId, title: approvalTitle(a), ...(a.why.trim() ? { why: oneLine(a.why, 200) } : {}), at: a.createdAt, ref: a.id, ...(a.highRisk ? { risk: true } : {}), conversationId: a.conversationId })
  }
  for (const q of inbox.questions) {
    const first = q.decisions?.[0]?.question ?? q.text
    add({ id: `question:${q.id}`, type: 'question', agentId: q.agentId, title: oneLine(first, 120), at: q.createdAt, ref: q.id, ...(q.conversationId ? { conversationId: q.conversationId } : {}) })
  }
  for (const d of inbox.documents ?? []) {
    add({ id: `doc:${d.doc.id}`, type: 'review_for_me', title: L('core.attentionItems.documentToApproveOneline', { oneLine: oneLine(d.doc.name, 80) }), at: d.doc.updatedAt, ref: d.doc.id })
  }
  if (isAdmin(person)) {
    for (const s of db.skills().filter((x) => x.state === 'pending')) {
      add({ id: `skill:${s.id}`, type: 'review_for_me', ...(s.proposedBy ? { agentId: s.proposedBy } : {}), title: L('core.attentionItems.skillToApproveHumanize', { humanize: humanize(s.name) }), ...(s.reason?.trim() ? { why: oneLine(s.reason, 200) } : {}), at: s.updatedAt, ref: s.id })
    }
  }

  // What the log says is still open: the row gives the item its first-told time and its notice.
  const open = db.openNeeds(person.id)
  const row = new Map(open.map((r): [string, NoticeRow] => [r.key!, r]))
  // Opened already (noticeSeen), or dismissed with "OK" (attention-dismiss.ts): the item stays out of the list until it goes away and comes back.
  const seen = new Set(db.seenNeeds(person.id).map((r) => r.key!))
  for (const k of keyedFor(deps, person, now)) {
    if ((seen.has(k.key) && !k.again) || k.shown === false) continue
    const r = row.get(k.key)
    add({ id: k.key, type: k.type, ...(k.agentId ? { agentId: k.agentId } : {}), title: k.title, why: k.body, at: r?.at ?? (k.at || now), ref: k.ref, ...(k.card ? { card: k.card } : {}), ...(k.conversationId ? { conversationId: k.conversationId } : {}), ...(r ? { noticeId: r.id } : {}) })
  }
  for (const r of open) {
    const key = r.key!
    if (key.endsWith(':again') || key.endsWith(':knock')) continue
    const cover = key.endsWith(':cover')
    // A hand raised, a wait that got stuck or something that failed (not one the live state keeps); a nudge to the person who covers.
    const mine = !cover && !managed(deps, key) && (r.type === 'raised_hand' || r.type === 'task_waiting' || r.type === 'failed')
    const nudge = cover && !INBOX_KINDS.includes(r.type)
    if (!mine && !nudge) continue
    // A row whose conversation the person can no longer see is not listed (access that went away).
    if (r.conversationId && !deps.people.canSeeFrom(person, r.conversationId)) continue
    // A cover's nudge is listed as it was stored: the generic wording, with no reference to the covered item.
    if (cover) {
      add({ id: key, type: r.type, title: r.title, why: r.body, at: r.at, ref: r.id, noticeId: r.id })
      continue
    }
    add({ id: key, type: r.type, ...(r.agentId ? { agentId: r.agentId } : {}), title: r.title, why: r.body, at: r.at, ref: r.meta?.taskId ?? r.meta?.messageId ?? r.conversationId ?? r.id, ...(r.conversationId ? { conversationId: r.conversationId } : {}), noticeId: r.id })
  }
  return [...out.values()].sort((a, b) => a.rank - b.rank || a.at - b.at)
}

// ---------- the sweep ----------

// Keys already told in this run, so a key whose row was acted on is not offered again every minute. Only a cache:
// the unique index on (person, key) is what keeps a notice from being logged twice, across restarts too.
const told = new Set<string>()

// The first sweep after the upgrade finds items that already existed: they are recorded as already told (rows at
// level 'off', so the list still knows them and they close when they go away), and only what appears afterwards
// is told. The marker row makes this once per person, across restarts.
const baselined = new Set<string>()
// The marker goes in first: its unique key says whether this person was already baselined (logNotice is false then),
// so no history is read.
function baseline(deps: ItemsDeps, personId: string, keyed: Map<string, Keyed>, now: number): void {
  if (baselined.has(personId)) return
  const { db } = deps
  // The marker and the rows go in one transaction: a crash between them would leave a half-recorded baseline.
  let recorded: string[]
  try {
    recorded = db.tx((): string[] => {
      const marker = db.logNotice({ id: randomUUID(), personId, at: now, type: 'digest', origin: 'board', title: L('core.attentionItems.itemsThatAlreadyExistedWere'), body: '', key: BASELINE, level: 'off', reasons: [], inputs: {}, channels: [], batch: false, sentAt: now, escalated: true })
      if (!marker) return []
      for (const k of keyed.values()) db.logNotice(quietRow(personId, k, now, now))
      return [...keyed.keys()]
    })
  } catch (e) {
    console.error('[attention] baseline', personId, e)
    return // nothing was written: the next minute tries again
  }
  for (const key of recorded) told.add(`${personId}|${key}`)
  baselined.add(personId)
}

// Per-minute tick order (from index.ts, after the held and batched flushes): sweepNeeds, escalateNeeds, runDigests.
// sweepNeeds tells each new item once (a key not yet open in the log) and closes the rows whose item went away. True when
// it did either: the open screens read their list again (an item that went away by itself would stay there otherwise).
export function sweepNeeds(deps: ItemsDeps, now: number): boolean {
  const { db } = deps
  let changed = false
  const persons = db.people()
  const byPerson = new Map<string, Map<string, Keyed>>()
  const all = new Set<string>()
  for (const p of persons) {
    let items: Keyed[]
    try {
      items = keyedFor(deps, p, now)
    } catch (e) {
      console.error('[attention] sweep', p.id, e)
      // Left alone this minute: their items still count as live, so the covers' rows of them are not closed.
      for (const r of db.openNeeds(p.id)) if (r.key) all.add(r.key.replace(SUFFIX, ''))
      continue
    }
    const keyed = new Map<string, Keyed>()
    for (const k of items) {
      keyed.set(k.key, k)
      all.add(k.key)
    }
    byPerson.set(p.id, keyed)
  }
  // The other board was turned on: what it already waited for is on the list and calls no one.
  noteSwitch(deps, byPerson, now)
  const current = new Set<string>()
  for (const p of persons) {
    const keyed = byPerson.get(p.id)
    if (!keyed) {
      // Its items could not be read: nothing is told, closed or baselined for it, and what was told stays known.
      for (const mark of told) if (mark.startsWith(`${p.id}|`)) current.add(mark)
      continue
    }
    baseline(deps, p.id, keyed, now)
    const open = db.openNeeds(p.id)
    const many: Keyed[] = []
    const openKeys = new Set(open.map((r) => r.key))
    for (const [key, k] of keyed) {
      const mark = `${p.id}|${key}`
      current.add(mark)
      // Still open in the log: told already (kept, so an acted row later is not told again while the item is live).
      if (openKeys.has(key)) {
        told.add(mark)
        if (toldAnew(db, k, open, now)) many.push(k)
        continue
      }
      if ((told.has(mark) && !k.again) || k.shown === false) continue
      told.add(mark)
      // Seen by the person while live: not told again, also after a restart (the row keeps its key while the item lives).
      if (!k.again && db.noticeByKey(p.id, key)?.actedAt) continue
      // The item came back after its old episode was acted on: that row goes, so the new episode is told.
      db.forgetActed(p.id, key)
      changed = true
      if (k.silent) db.logNotice(quietRow(p.id, k, k.at || now, now))
      else if (k.fell || k.from !== undefined) many.push(k)
      else deps.notice(noticeOf(k, p.id))
    }
    if (many.length) changed = true
    for (const key of tellMany(deps, p.id, many, now)) told.delete(`${p.id}|${key}`)
    // An approval decided or a question answered leaves the inbox: its rows (and nudges) are done.
    let waiting: Set<string> | undefined
    if (open.some((r) => DECIDED.test(r.key!))) {
      try {
        const inbox = deps.people.inbox(p, now)
        waiting = new Set([...inbox.approvals.map((a) => `approval:${a.id}`), ...inbox.questions.map((q) => `question:${q.id}`)])
      } catch (e) {
        console.error('[attention] sweep inbox', p.id, e)
      }
    }
    for (const r of open) {
      const key = r.key!
      if (DECIDED.test(key)) {
        if (waiting && !waiting.has(key.replace(SUFFIX, ''))) db.noticeActed(p.id, key, now)
        continue
      }
      if (!managed(deps, key)) continue
      const cover = key.endsWith(':cover')
      const base = key.replace(SUFFIX, '')
      // A cover's row lives while the covered person's item does.
      if ((cover ? all.has(base) : keyed.has(base)) || keepsRow(deps, r, now)) continue
      db.closeNotice(r.id, now)
      changed = true
    }
    for (const r of db.seenNeeds(p.id)) {
      const key = r.key!
      if (!managed(deps, key)) continue
      const base = key.replace(SUFFIX, '')
      if ((key.endsWith(':cover') ? all.has(base) : keyed.has(base)) || keepsRow(deps, r, now)) continue
      db.closeNotice(r.id, now)
    }
  }
  for (const mark of told) if (!current.has(mark)) told.delete(mark)
  return changed
}

// ---------- escalation ----------

// Something that waited longer than the person's own limit is told once more ("Ainda esperando você") and, when
// someone covers for them now, to the cover as well. The notifier gives the new rows the reasons 'escalated' and
// 'cover' (their keys end in :again and :cover).
export function escalateNeeds(deps: ItemsDeps, now: number): void {
  const { db } = deps
  for (const r of db.unescalated(now - 2 * HOUR)) {
    if (!r.key) continue
    // A nudge is not nudged again, nor the notice for many, nor a raised hand they already opened (it stays on the list, they know).
    if (SUFFIX.test(r.key) || r.key.startsWith(MANY) || (r.type === 'raised_hand' && r.readAt)) {
      db.markEscalated(r.id)
      continue
    }
    const person = db.person(r.personId)
    const hours = person ? deps.prefsOf(person.id).escalateHours : 0
    if (!person || !hours) {
      if (!person) db.markEscalated(r.id)
      continue
    }
    if (r.at >= now - hours * HOUR) continue
    // Behind another row of its card, or a question of it: that one is what calls them. Said as it is now: the words of a
    // card's row change while it is the same row (one subtask of two is done).
    const live = r.key.startsWith('flow:') && flowOn(deps.settings()) ? flowNeeds(deps, person, now).find((k) => k.key === r.key) : undefined
    if (live?.shown === false) continue
    const { title, body } = live ?? r
    const base = { type: r.type, origin: r.origin, ...(r.agentId ? { agentId: r.agentId } : {}), ...(r.conversationId ? { conversationId: r.conversationId } : {}), ...(r.threadId ? { threadId: r.threadId } : {}), ...(r.meta ? { meta: r.meta } : {}) }
    deps.notice({ ...base, title, body: L('core.attentionItems.stillWaitingForYouBody', { body }), key: `${r.key}:again`, to: [person.id] })
    // A cover is escalated only what they can act on; an account limit only when they are an admin (the wiring checks what they may see).
    const cover = person.delegateTo && delegating(person, person.delegateTo, now) ? db.person(person.delegateTo) : undefined
    if (cover && COVER_KINDS.includes(r.type) && (r.type !== 'account_limit' || isAdmin(cover))) {
      deps.notice({ ...base, title, body: L('core.attentionItems.nameIsAwayAndThisIsWaiting', { name: person.name, body }), key: `${r.key}:cover`, to: [cover.id] })
    }
    db.markEscalated(r.id)
  }
}

// ---------- the daily summary ----------

// "3 tarefas" / "1 tarefa": the count with the right form, in the language in use.
const count = (n: number, pt: [string, string], en: [string, string]): string => L('core.attentionItems.nEn', { n, pt: n === 1 ? pt[0] : pt[1], en: n === 1 ? en[0] : en[1] })

export function digestText(deps: ItemsDeps, personId: string, since: number): { headline: string; lines: string[] } {
  const { db } = deps
  const person = db.person(personId)
  if (!person) return { headline: '', lines: [] }
  const flow = flowOn(deps.settings())
  const tasks = flow ? [] : db.tasks(personId)
  const done = tasks.filter((t) => t.state === 'done' && (t.doneAt ?? 0) >= since).length
  const handed = tasks.filter((t) => t.state !== 'done' && !!t.delivery && t.delivery.at >= since).length
  const started = tasks.filter((t) => t.state === 'doing' && (t.startedAt ?? 0) >= since).length
  const needs = attentionItems(deps, personId)
  // With the new board, not the rows only written as told (quietRow: no reason): nothing came in then.
  const rows = db.noticesSince(personId, since).filter((r) => r.type !== 'digest' && !(flow && r.level === 'off' && !r.reasons.length))
  const calls = rows.filter((r) => r.level === 'call').length
  const routineResults = rows.filter((r) => r.type === 'routine_result').length

  const headline = needs.length
    ? L('core.attentionItems.needscountThingsWaitForYou', { needsCount: needs.length })
    : L('core.attentionItems.nothingIsWaitingForYou')
  const lines: string[] = []
  // The same title twice (an agent that raised its hand three times) is one line.
  // A card's says what it waits for by itself ("Falta o seu ok: ...").
  const waiting = [...new Set(needs.map((n) => (n.card ? n.title : L('core.attentionItems.waitingForYouTitle', { title: n.title }))))]
  lines.push(...waiting.slice(0, 3))
  if (waiting.length > 3) lines.push(L('core.attentionItems.andWaitingcountMore', { waitingCount: waiting.length - 3 }))
  if (done) lines.push(L('core.attentionItems.countFinished', { done, count: count(done, ['task', 'tasks'], ['task', 'tasks']) }))
  if (handed) lines.push(L('core.attentionItems.countHandedIn', { handed, count: count(handed, ['delivery', 'deliveries'], ['delivery', 'deliveries']) }))
  if (started) lines.push(L('core.attentionItems.countStarted', { started, count: count(started, ['task', 'tasks'], ['task', 'tasks']) }))
  if (flow) lines.push(...flowDigest(deps, person, since))
  const ds = !flow && isAdmin(person) ? deps.dispatchState() : undefined
  if (ds?.rhythm) {
    const working = ds.agents.filter((a) => a.state === 'working').length
    if (working) lines.push(L('core.attentionItems.workingAgentsAreWorkingNow', { working }))
    if (ds.queued) lines.push(L('core.attentionItems.count2InTheQueue', { count: count(ds.queued, ['tarefa', 'tarefas'], ['task', 'tasks']), count2: count(ds.queued, ['task', 'tasks'], ['task', 'tasks']) }))
  }
  if (rows.length) lines.push(L('core.attentionItems.count2CameInCallsCalledYou', { count: count(rows.length, ['aviso', 'avisos'], ['notice', 'notices']), calls, count2: count(rows.length, ['notice', 'notices'], ['notice', 'notices']) }))
  if (routineResults) lines.push(L('core.attentionItems.count2', { count: count(routineResults, ['resultado de rotina', 'resultados de rotina'], ['routine result', 'routine results']), count2: count(routineResults, ['routine result', 'routine results'], ['routine result', 'routine results']) }))
  return { headline, lines }
}

const localDay = (tz: string, now: number): string | undefined => {
  try {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now))
    const get = (t: string): string => p.find((x) => x.type === t)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')}`
  } catch {
    return undefined
  }
}

const sentToday = new Set<string>() // cache of `${person}|${key}`: the log is what decides

// Each person who asked for it gets the summary once a day, from the time they chose (up to six hours late: a server
// that was off at that hour does not send a morning summary at night).
export function runDigests(deps: ItemsDeps, now: number): void {
  const { db } = deps
  for (const person of db.people()) {
    const d = deps.prefsOf(person.id).digest
    if (!d) continue
    const at = Number(d.at.slice(0, 2)) * 60 + Number(d.at.slice(3, 5))
    const minute = localMinutes(d.tz, now)
    const day = localDay(d.tz, now)
    if (minute === undefined || !day || minute < at || minute >= at + 360) continue
    const key = `digest:${day}`
    const mark = `${person.id}|${key}`
    if (sentToday.has(mark)) continue
    sentToday.add(mark)
    const recent: NoticeRow[] = db.noticesSince(person.id, now - 8 * DAY)
    if (recent.some((r) => r.key === key)) continue
    const last = recent.filter((r) => r.type === 'digest' && r.key?.startsWith('digest:')).at(-1)
    const { headline, lines } = digestText(deps, person.id, last?.at ?? now - DAY)
    deps.notice({ type: 'digest', origin: 'board', title: L('core.attentionItems.dailySummary'), body: headline, fullText: [headline, ...lines].join('\n'), key, to: [person.id] })
  }
  if (sentToday.size > 200) sentToday.clear()
}

// A card whose every step is done is told once, some minutes after the last one: agents often add the next step right
// after closing one. The steps themselves are the agents' own work, and tell no one.
const CARD_SETTLES = 5 * 60_000
export function tellFinishedCards(deps: ItemsDeps, now: number): void {
  if (flowOn(deps.settings())) return tellFlowFinished(deps, now - HOUR, now - CARD_SETTLES)
  // Back from the new board, what finished before that was told there; until the sweep notes it, nothing is news.
  if (boardMode(deps.db)?.mode === 'flow') return
  for (const c of deps.db.board.finished(Math.max(now - HOUR, boardMode(deps.db)?.at ?? 0), now - CARD_SETTLES)) {
    deps.notice({
      type: 'card_done',
      origin: 'board',
      title: L('core.attentionItems.cardDone', { title: c.title }),
      body: c.steps === 1 ? L('core.attentionItems.cardDoneOne') : L('core.attentionItems.cardDoneSteps', { n: c.steps }),
      ...(c.conversationId ? { conversationId: c.conversationId, ...(c.threadId ? { threadId: c.threadId } : {}) } : {}),
      to: [c.owner],
      key: `card_done:${c.id}:${c.doneAt}`
    })
  }
}
