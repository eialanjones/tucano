// Everything the board does. Each change shows at once where it can, is taken back with a plain message when the
// app says no, and offers "Desfazer" when there is an exact way back.
import { dropBetween, inCard, MAX_BATCH, similarCard, taskPriority, type Card, type CardColumn, type CardDoc, type DocPlace, type Priority } from '../../../../shared/cards'
import { onClock, onHold, onTrain, returnedWork } from '../../../../shared/board-work'
import { L } from '../../../../shared/lang'
import { MAX_TASK_TITLE, type Task, type TaskInput } from '../../../../shared/types'
import { call } from '../../rpc'
import { getState, loadTasks, patchBoard, personName, toast, type Agent } from '../../store'
import { confirmDialog } from '../Dialogs'
import { releaseHolds } from '../boardHold'
import { finishedWords } from './guide'
import { blockerIn, free, openTasks, standing, type Board, type CardView } from './model'

export const said = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback)

interface Opts {
  say?: string | (() => string) // a function is read after the job, when its outcome is known
  undo?: () => Promise<unknown>
  patch?: Parameters<typeof patchBoard>[0]
  fail?: string
}
export async function run(job: () => Promise<unknown>, o: Opts = {}): Promise<boolean> {
  releaseHolds()
  const back = o.patch ? patchBoard(o.patch) : undefined
  try {
    await job()
    const say = typeof o.say === 'function' ? o.say() : o.say
    if (say) {
      const undo = o.undo
      toast(say, undo ? { label: L('ui.cards.undo'), run: () => void run(undo, { say: L('ui.cards.undone') }) } : undefined)
    }
    void loadTasks()
    return true
  } catch (e) {
    back?.()
    toast(said(e, o.fail ?? L('ui.cards.couldntDoThat')))
    void loadTasks()
    return false
  }
}

const patchTask = (id: string, p: Partial<Task>): NonNullable<Opts['patch']> => (b) => ({ ...b, tasks: b.tasks.map((t) => (t.id === id ? { ...t, ...p } : t)) })
const patchCard = (id: string, p: Partial<Card>): NonNullable<Opts['patch']> => (b) => ({ ...b, cards: { ...b.cards, cards: b.cards.cards.map((c) => (c.id === id ? { ...c, ...p } : c)) } })

export const saveTask = (t: Task, change: Partial<TaskInput>): Promise<unknown> => call('saveTask', { task: { id: t.id, title: t.title, ...change } })

// A task shown as a card of one gets its real card the moment something is done to the card.
export async function ensureCard(v: CardView): Promise<string> {
  return v.card ? v.card.id : (await call('splitTask', { taskId: v.tasks[0]!.id })).id
}

// ---------- the card ----------

export const PRIORITY_DONE = (p: Priority): string => [L('ui.cards.urgentSet'), L('ui.cards.highSet'), L('ui.cards.normalSet'), L('ui.cards.lowSet')][p]!

export function setCardPriority(v: CardView, p: Priority): void {
  if (p === v.priority) return
  const was = v.card ? (v.card.priority ?? null) : (v.tasks[0]?.priority ?? null)
  let id = v.card?.id
  void run(async () => void (await call('setPriority', { kind: 'card', id: (id ??= await ensureCard(v)), priority: p })), {
    say: PRIORITY_DONE(p),
    ...(v.card ? { patch: patchCard(v.card.id, { priority: p }) } : {}),
    // null goes back to no priority of its own, as it was.
    undo: () => call('setPriority', { kind: 'card', id: id!, priority: was })
  })
}

export function setTaskPriority(v: CardView, t: Task, p: Priority): void {
  if (p === taskPriority(t)) return
  const was = t.priority ?? null
  void run(
    async () => {
      if (!v.card) await ensureCard(v)
      await call('setPriority', { kind: 'task', id: t.id, priority: p })
    },
    { say: PRIORITY_DONE(p), patch: patchTask(t.id, { priority: p }), undo: () => call('setPriority', { kind: 'task', id: t.id, priority: was }) }
  )
}

export function renameCard(v: CardView, title: string): void {
  const was = v.title
  if (!title || title === was) return
  if (v.card) {
    const id = v.card.id
    void run(() => call('saveCard', { id, title }), { say: L('ui.cards.titleChanged'), patch: patchCard(id, { title }), undo: () => call('saveCard', { id, title: was }) })
  } else {
    const t = v.tasks[0]!
    void run(() => saveTask(t, { title }), { say: L('ui.cards.titleChanged'), patch: patchTask(t.id, { title }), undo: () => saveTask(t, { title: was }) })
  }
}

export function saveDescription(v: CardView, text: string): void {
  const was = v.card?.description ?? ''
  if (text === was) return
  let id = v.card?.id
  void run(async () => void (await call('saveCard', { id: (id ??= await ensureCard(v)), description: text })), {
    say: text ? L('ui.cards.descriptionSaved') : L('ui.cards.descriptionErased'),
    ...(v.card ? { patch: patchCard(v.card.id, { description: text }) } : {}),
    undo: () => call('saveCard', { id: id!, description: was })
  })
}

export function setProject(v: CardView, epicId: string, name: string): void {
  const was = v.card?.epicId ?? null
  let id = v.card?.id
  // A task filed under another project on its own would keep the card there: it moves with the card.
  const own = v.tasks.filter((t) => t.epicId && t.epicId !== epicId)
  void run(
    async () => {
      await call('saveCard', { id: (id ??= await ensureCard(v)), epicId: epicId || null })
      for (const t of own) await saveTask(t, { epicId: epicId || null })
    },
    {
      say: epicId ? L('ui.cards.nowInProject', { name }) : L('ui.cards.nowInNoProject'),
      undo: async () => {
        await call('saveCard', { id: id!, epicId: was })
        for (const t of own) await saveTask(t, { epicId: t.epicId! })
      }
    }
  )
}

export function archive(v: CardView): void {
  if (!v.card) return
  if (openTasks(v).length) return void toast(L('ui.cards.archiveOnlyWhenDone'))
  const id = v.card.id
  void run(() => call('archiveCard', { id, archived: true }), { say: L('ui.cards.archived'), undo: () => call('archiveCard', { id, archived: false }) })
}

export async function join(from: CardView, into: CardView): Promise<void> {
  // A card of one has nothing to lose on the way: its task just moves, and can move back.
  if (!from.card) {
    const id = from.tasks[0]!.id
    let cardId = ''
    await run(async () => void (await call('setTaskCard', { taskIds: [id], cardId: (cardId = await ensureCard(into)) })), { say: L('ui.cards.joined'), undo: () => call('setTaskCard', { taskIds: [id], cardId: null }) })
    return
  }
  if (!(await confirmDialog({ title: L('ui.cards.joinTitle'), body: L('ui.cards.joinBody', { from: from.title, into: into.title }), confirm: L('ui.cards.join') }))) return
  const source = from.card.id
  await run(async () => void (await call('mergeCards', { from: source, into: await ensureCard(into) })), { say: L('ui.cards.joined') })
}

// Dropped between two neighbours (their keys on screen).
export function place(b: Board, v: CardView, above: CardView | undefined, below: CardView | undefined): void {
  const id = (x: CardView): string => x.card?.id ?? x.tasks[0]!.id
  const usable = (x: CardView | undefined): x is CardView => !!x && !x.foreign && x.key !== v.key
  const up = usable(above) ? above : undefined
  const down = usable(below) ? below : undefined
  if (v.foreign || (!up && !down)) return
  const rank = dropBetween(v.priority, up, down)
  const column = b.views.filter((x) => x.column === v.column && !x.foreign)
  const at = column.findIndex((x) => x.key === v.key)
  const wasAbove = column[at - 1]
  const wasBelow = column[at + 1]
  const was = v.card ? (v.card.priority ?? null) : (v.tasks[0]!.priority ?? null)
  const changed = rank.priority !== v.priority
  let placed = v.card?.id
  void run(async () => void (placed = (await call('placeCard', { id: id(v), ...(up ? { above: id(up) } : {}), ...(down ? { below: id(down) } : {}) })).id), {
    say: changed ? PRIORITY_DONE(rank.priority) : L('ui.cards.orderChanged'),
    ...(v.card ? { patch: patchCard(v.card.id, rank) } : {}),
    undo: async () => {
      if (changed) await call('setPriority', { kind: 'card', id: placed!, priority: was })
      if (wasAbove || wasBelow) await call('placeCard', { id: placed!, ...(wasAbove ? { above: id(wasAbove) } : {}), ...(wasBelow ? { below: id(wasBelow) } : {}) })
    }
  })
}

// ---------- subtasks ----------

export const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[ ?\])\s*/, '').trim().slice(0, MAX_TASK_TITLE))
    .filter(Boolean)

const whoFields = (who: string): Partial<TaskInput> => (!who ? {} : who.startsWith('p:') ? { personId: who.slice(2) } : { agentId: who })

// Adds the lines one at a time, each after the ones already there, into `ids` (the caller's, so it has what was saved).
// Returns the lines not saved: from the first failure on. Never throws.
async function addTo(cardId: string, titles: string[], who: string, ids: string[]): Promise<string[]> {
  for (let i = 0; i < titles.length; i++) {
    try {
      ids.push((await call('saveTask', { task: { title: titles[i]!, cardId, ...whoFields(who) } })).id)
    } catch {
      return titles.slice(i)
    }
  }
  return []
}
const removeAll = async (ids: string[]): Promise<void> => {
  for (const id of ids) await call('removeTask', { id })
}

// Returns the lines that were not saved; they stay in the box for another try.
export async function addSubtasks(v: CardView, titles: string[], who: string): Promise<string[]> {
  const ids: string[] = []
  let left = titles
  await run(
    async () => {
      left = await addTo(await ensureCard(v), titles, who, ids)
    },
    { say: () => (left.length ? '' : L('ui.cards.subtasksAdded', { n: titles.length })), undo: () => removeAll(ids) }
  )
  if (left.length) toast(L('ui.cards.someNotSaved', { n: left.length }))
  return left
}

// The card that is made (or, after a partial failure, kept) and the lines of it not saved yet.
export interface Made {
  id: string
  left: string[]
}

// `made`: the card of an earlier try that failed part way; then only the lines are added to it.
export async function createCard(p: { title: string; description: string; epicId: string; subtasks: string[]; who: string }, made?: string): Promise<Made | undefined> {
  let id = made
  let left: string[] = []
  const ids: string[] = []
  const lines = p.subtasks.length || made ? p.subtasks : [p.title.slice(0, MAX_TASK_TITLE)]
  await run(
    async () => {
      if (!id) id = (await call('saveCard', { title: p.title, ...(p.description ? { description: p.description } : {}), ...(p.epicId ? { epicId: p.epicId } : {}) })).id
      left = await addTo(id, lines, p.who, ids)
    },
    { say: () => (left.length ? '' : L('ui.cards.cardCreated')) }
  )
  return id ? { id, left } : undefined
}

export interface NewSub {
  title: string
  agentId?: string
  personId?: string
}
// A card checked on the new-card screen, whole. `start`: its agents get their subtasks now, not only on the list.
export async function makeCard(p: { title: string; description: string; epicId: string; priority: Priority; dueAt?: number; subtasks: NewSub[]; given: { name: string; data?: string; docId?: string }[]; start: boolean }): Promise<string | undefined> {
  let id: string | undefined
  await run(
    async () => {
      const cardId = (await call('saveCard', { title: p.title, ...(p.description ? { description: p.description } : {}), ...(p.epicId ? { epicId: p.epicId } : {}) })).id
      const byAgent = new Map<string, string[]>()
      for (const s of p.subtasks.length ? p.subtasks : [{ title: p.title.slice(0, MAX_TASK_TITLE) } as NewSub]) {
        const t = await call('saveTask', { task: { ...s, cardId, ...(p.dueAt ? { dueAt: p.dueAt } : {}) } })
        if (s.agentId) byAgent.set(s.agentId, [...(byAgent.get(s.agentId) ?? []), t.id])
      }
      if (p.priority !== 2) await call('setPriority', { kind: 'card', id: cardId, priority: p.priority })
      // On the card before anyone starts: whoever takes it reads them.
      for (const g of p.given) {
        try {
          await call('linkDoc', { cardId, docId: g.docId ?? (await call('docInboxAdd', { name: g.name, data: g.data! })).id })
        } catch {
          toast(L('ui.newCard.couldntAttach', { name: g.name }))
        }
      }
      if (p.start) for (const [agentId, taskIds] of byAgent) await call('claimTasks', { taskIds, agentId })
      id = cardId
    },
    { say: L('ui.cards.cardCreated') }
  )
  return id
}

export async function putInCard(into: CardView, titles: string[], description: string, who: string): Promise<Made | undefined> {
  let id: string | undefined
  let left: string[] = titles
  const ids: string[] = []
  await run(
    async () => {
      id = await ensureCard(into)
      // The text goes first, so a retry after a failed line only adds lines.
      if (description) await call('saveCard', { id, description: [into.card?.description, description].filter(Boolean).join('\n\n') })
      left = await addTo(id, titles, who, ids)
    },
    { say: () => (left.length ? '' : L('ui.cards.keptInExisting')) }
  )
  return id ? { id, left } : undefined
}

export function likeCard(title: string, views: CardView[]): CardView | undefined {
  if (title.trim().length <= 5) return undefined
  const open = views.filter((v) => !v.foreign && v.column !== 'done')
  const found = similarCard(title, open.map((v) => ({ id: v.key, title: v.title }) as Card))
  return found && open.find((v) => v.key === found.id)
}

export const approve = (t: Task, now: number, say: string): void =>
  void run(() => call('decideDelivery', { taskId: t.id, decision: 'accepted' }), { say, patch: patchTask(t.id, { state: 'done', doneAt: now, reviewStage: undefined }) })

async function finishGuided(t: Task): Promise<string> {
  const { told } = await call('finishGuide', { taskId: t.id })
  const s = getState()
  return finishedWords(told, s.agents.find((a) => a.id === t.createdBy)?.name ?? personName(s, t.owner))
}

export async function toggleDone(b: Board, t: Task): Promise<void> {
  const mine = t.personId === b.you
  if (t.state === 'done') {
    void run(() => (mine ? call('myTaskMove', { taskId: t.id, state: 'todo' }) : saveTask(t, { state: 'todo' })), { say: L('ui.cards.reopened'), patch: patchTask(t.id, { state: undefined, doneAt: undefined }), ...(mine ? {} : { undo: () => saveTask(t, { state: 'done' }) }) })
    return
  }
  if (t.suggestedBy) return void toast(L('ui.cards.answerSuggestionFirst'))
  const blocker = blockerIn(b, t)
  if (blocker) return void toast(L('ui.cards.waitsForTitle', { title: blocker.title }))
  const say = L('ui.cards.readyTitle', { title: t.title })
  const done = patchTask(t.id, { state: 'done', doneAt: b.now })
  // A guided one also hands the browser back and tells who asked; that can't be undone.
  if (mine && t.guide) {
    let words = ''
    return void run(async () => void (words = await finishGuided(t)), { say: () => words, patch: done })
  }
  if (mine) return void run(() => call('myTaskDone', { taskId: t.id }), { say, patch: done, ...(t.owner === b.you ? { undo: () => saveTask(t, { state: t.state ?? 'todo' }) } : {}) })
  if (t.state === 'review') {
    if (!(await confirmDialog({ title: L('ui.cards.approveDeliveryTitle'), body: t.title, confirm: L('ui.cards.approve') }))) return
    return approve(t, b.now, say)
  }
  if (t.state === 'doing' && t.workMessageId) {
    if (!(await confirmDialog({ title: L('ui.cards.agentStillOnItTitle'), body: L('ui.cards.agentStillOnItBody'), confirm: L('ui.cards.markReadyAnyway') }))) return
    return void run(() => saveTask(t, { state: 'done' }), { say, patch: done })
  }
  void run(() => saveTask(t, { state: 'done' }), { say, patch: done, ...(t.routineId ? {} : { undo: () => saveTask(t, { state: t.state ?? 'todo' }) }) })
}

// Who does it: an agent's id, "p:<person>", or '' for no one.
export function setWho(t: Task, who: string, name: string, extra: Partial<TaskInput> = {}): void {
  const toPerson = who.startsWith('p:')
  const change: Partial<TaskInput> = toPerson ? { personId: who.slice(2), state: 'todo' } : { agentId: who, personId: null, ...(t.state === 'doing' ? { state: 'todo' as const } : {}), ...extra }
  const back: Partial<TaskInput> = { agentId: t.agentId ?? '', personId: null, conversationId: t.conversationId ?? '' }
  void run(() => saveTask(t, change), { say: who ? L('ui.cards.nowWithName', { name }) : L('ui.cards.nowWithNoOne'), ...(toPerson || t.personId || t.state === 'doing' ? {} : { undo: () => saveTask(t, back) }) })
}

export function setDue(t: Task, dueAt: number): void {
  const was = t.dueAt ?? 0
  void run(() => saveTask(t, { dueAt }), { say: L('ui.cards.dueChanged'), patch: patchTask(t.id, { dueAt: dueAt || undefined }), undo: () => saveTask(t, { dueAt: was }) })
}

// Whether it was started; 'pick': someone has to be chosen first.
export async function start(b: Board, v: CardView, t: Task, name: string): Promise<'pick' | void> {
  if (t.personId === b.you) return void run(() => call('myTaskMove', { taskId: t.id, state: 'doing' }), { say: L('ui.cards.youStarted'), patch: patchTask(t.id, { state: 'doing' }) })
  if (t.personId) return void toast(L('ui.cards.personStartsIt'))
  const blocker = blockerIn(b, t)
  if (blocker) return void toast(L('ui.cards.waitsForTitle', { title: blocker.title }))
  if (!t.agentId) return 'pick'
  await run(
    async () => {
      // Without its card a started task would leave the board.
      if (!v.card) await ensureCard(v)
      await call('startTask', { id: t.id })
    },
    { say: L('ui.cards.nameStarted', { name }) }
  )
}

// Starts each agent's tasks. The message counts what really started (claimTasks reports it), not what was asked.
export function claim(v: CardView, plan: [string, Task[]][], name: (id: string) => string): Promise<boolean> {
  let started = 0
  const asked = plan.reduce((n, [, list]) => n + list.length, 0)
  return run(
    async () => {
      if (!v.card) await ensureCard(v)
      for (const [agentId, list] of plan) started += (await call('claimTasks', { taskIds: list.map((t) => t.id), agentId })).started
    },
    {
      say: () => {
        if (!started) return L('ui.cards.noneStarted')
        const rest = started < asked ? ` ${L('ui.cards.restStayedToDo')}` : ''
        return (plan.length === 1 ? L('ui.cards.nameStartedCount', { name: name(plan[0]![0]), n: started }) : L('ui.cards.nStarted', { n: started })) + rest
      }
    }
  )
}

export async function splitOut(v: CardView, t: Task): Promise<void> {
  const was = v.card?.id ?? null
  let made = ''
  await run(async () => void (made = (await call('splitTask', { taskId: t.id })).id), {
    say: L('ui.cards.becameCard'),
    undo: async () => {
      await call('setTaskCard', { taskIds: [t.id], cardId: was })
      await call('archiveCard', { id: made, archived: true })
    }
  })
}

export async function removeTask(b: Board, t: Task): Promise<void> {
  const waiting = t.state === 'done' ? [] : b.all.filter((x) => x.blockedBy === t.id && x.state !== 'done')
  await run(() => call('removeTask', { id: t.id }), {
    say: waiting.length ? L('ui.cards.deletedOthersFreed', { n: waiting.length }) : L('ui.cards.subtaskDeleted'),
    patch: (s) => ({ ...s, tasks: s.tasks.filter((x) => x.id !== t.id) }),
    fail: L('ui.cards.couldntDelete')
  })
}

export const acceptSuggestion = (t: Task): void => void run(() => call('acceptTask', { id: t.id }), { say: L('ui.cards.addedToToDo'), patch: patchTask(t.id, { suggestedBy: undefined, acceptedFrom: t.suggestedBy }) })
export const dismissSuggestion = (t: Task): void => void run(() => call('removeTask', { id: t.id }), { say: L('ui.cards.suggestionDismissed'), patch: (s) => ({ ...s, tasks: s.tasks.filter((x) => x.id !== t.id) }) })

// ---------- sharing the free ones among agents ----------

const load = (b: Board, id: string): number => b.all.filter((t) => t.agentId === id && t.state === 'doing' && !onClock(t, b.now)).length

// Only among agents of the same role, the least busy first; a task with no one on it waits for a person to pick.
export function sharePlan(b: Board, v: CardView, team: Agent[]): [string, Task[]][] {
  const role = new Map(team.map((a) => [a.id, a.role ?? '']))
  const byRole = new Map<string, Task[]>()
  for (const t of v.tasks.filter((t) => free(b, t) && t.agentId && role.has(t.agentId)).sort(inCard)) {
    const r = role.get(t.agentId!)!
    byRole.set(r, [...(byRole.get(r) ?? []), t])
  }
  const plan = new Map<string, Task[]>()
  for (const [r, list] of byRole) {
    const own = [...new Set(list.map((t) => t.agentId!))]
    const more = r ? team.filter((a) => (a.role ?? '') === r && !own.includes(a.id)).map((a) => a.id) : []
    // One task has nothing to divide: it stays with its agent.
    const who = list.length === 1 ? own : [...own, ...more].sort((x, y) => load(b, x) - load(b, y)).slice(0, Math.max(1, Math.ceil(list.length / 2)))
    const each = Math.min(MAX_BATCH, Math.ceil(list.length / who.length))
    const got = new Map(who.map((id) => [id, plan.get(id) ?? []]))
    const rest = list.filter((t) => {
      const l = got.get(t.agentId!)
      return l && l.length < each ? (l.push(t), false) : true
    })
    for (const t of rest) [...got.values()].filter((x) => x.length < each).sort((x, y) => x.length - y.length)[0]?.push(t)
    for (const [id, l] of got) if (l.length) plan.set(id, l)
  }
  return [...plan]
}

// ---------- dropped on a column ----------

// Does what the column means. 'open': the person has to choose something inside the card.
export async function moveTo(b: Board, v: CardView, col: CardColumn, team: Agent[], name: (id: string) => string): Promise<'open' | void> {
  if (v.column === col) return
  if (col === 'you') return void toast(L('ui.cards.entersNeedsYouAlone'))
  if (col === 'wait') return void toast(L('ui.cards.entersWaitingAlone'))
  const open = openTasks(v)
  if (col === 'done') {
    if (!open.length) return
    const busy = open.some((t) => {
      const s = standing(b, t)
      return t.suggestedBy || b.asked.has(t.id) || s === 'check' || t.state === 'review' || (t.state === 'doing' && !!t.workMessageId)
    })
    if (busy) return void toast(L('ui.cards.cantCloseYet'))
    const outside = open.map((t) => blockerIn(b, t)).find((x) => x && !open.some((t) => t.id === x.id))
    if (outside) return void toast(L('ui.cards.waitsForTitle', { title: outside.title }))
    // What others wait for in the card goes first.
    const order = [...open].sort((a, z) => Number(!!a.blockedBy) - Number(!!z.blockedBy))
    // Each goes back to the state it had. One with progress or a clock has no exact way back, so there is no undo.
    const before = new Map(order.map((t) => [t.id, t.state === 'doing' ? ('doing' as const) : ('todo' as const)] as const))
    const undoable = order.every((t) => !t.routineId && t.owner === b.you && !t.progress && !onClock(t, b.now) && !(t.guide && t.personId === b.you))
    return void run(
      async () => {
        for (const t of order) await (t.personId === b.you ? (t.guide ? finishGuided(t) : call('myTaskDone', { taskId: t.id })) : saveTask(t, { state: 'done' }))
      },
      {
        say: L('ui.cards.closedWithReady', { n: order.length }),
        ...(undoable
          ? {
              undo: async () => {
                for (const t of order) {
                  const state = before.get(t.id) ?? 'todo'
                  await (t.personId === b.you ? call('myTaskMove', { taskId: t.id, state }) : saveTask(t, { state }))
                }
              }
            }
          : {})
      }
    )
  }
  if (v.tasks.some((t) => standing(b, t) === 'you' && (b.asked.has(t.id) || t.suggestedBy || t.state === 'review'))) return void toast(L('ui.cards.answerFirst'))
  if (col === 'doing') {
    const mine = open.filter((t) => t.personId === b.you && t.state !== 'doing')
    const back = open.filter((t) => returnedWork(t) && t.agentId)
    // Each free one starts with the agent it already has, never with another. One with nobody (or an agent not on the team) waits for someone to pick.
    const own = open.filter((t) => free(b, t) && !!t.agentId && team.some((a) => a.id === t.agentId))
    const nobody = open.some((t) => free(b, t) && !own.includes(t))
    const byAgent = new Map<string, Task[]>()
    for (const t of own) byAgent.set(t.agentId!, [...(byAgent.get(t.agentId!) ?? []), t])
    const plan = [...byAgent]
    if (!mine.length && !back.length && !plan.length) {
      if (!nobody) return void toast(L('ui.cards.nothingFreeToStart'))
      toast(L('ui.cards.pickWhoFirst'))
      return 'open'
    }
    if (plan.length) await claim(v, plan, name)
    if (mine.length || back.length)
      await run(
        async () => {
          for (const t of mine) await call('myTaskMove', { taskId: t.id, state: 'doing' })
          // As in start(): without its card a started task would leave the board (claim may have made it already).
          if (back.length && !v.card) await ensureCard(v)
          for (const t of back) await call('startTask', { id: t.id })
        },
        plan.length ? {} : { say: back.length ? L('ui.cards.movedToDoing') : L('ui.cards.youStarted') }
      )
    if (nobody) {
      toast(L('ui.cards.pickWhoFirst'))
      return 'open'
    }
    return
  }
  // Back to "A fazer": what is being worked on stops being. A finished card needs one subtask reopened first.
  if (v.column === 'done') return void toast(L('ui.cards.reopenToGoBack'))
  // On the train, on a clock or on hold they keep their place: sending them back would wipe what they wait for.
  const going = v.tasks.filter((t) => t.state === 'doing' && !t.routineId && !(t.epicId && t.workMessageId) && !onTrain(t) && !onClock(t, b.now) && !onHold(t, b.now))
  if (!going.length) return void toast(L('ui.cards.cantSendBack'))
  // Work an agent did goes back to its start, and the notes on it are lost: the person is told first.
  const stopping = going.filter((t) => t.personId !== b.you && !!t.workMessageId).length
  if (stopping && !(await confirmDialog({ title: L('ui.cards.stopWorkTitle'), body: L('ui.cards.stopWorkBody', { n: stopping }), confirm: L('ui.cards.stopWork') }))) return
  await run(
    async () => {
      for (const t of going) {
        if (t.personId === b.you) await call('myTaskMove', { taskId: t.id, state: 'todo' })
        else if (t.state === 'doing' && t.workMessageId) await call('returnTask', { taskId: t.id })
        else await saveTask(t, { state: 'todo' })
      }
    },
    // Mine stay under "needs you" whatever their state.
    { say: going.every((t) => t.personId === b.you) ? L('ui.cards.saved') : L('ui.cards.backInToDo') }
  )
}

// ---------- documents and notes ----------

// A card (or one of its tasks), or a project: `docs` are the ones already on it.
export type CardDocTarget = { view: CardView; taskId?: string }
export type DocTarget = CardDocTarget | { epicId: string; docs: CardDoc[] }

const placeFields = (p: DocPlace): { cardId: string } | { taskId: string } | { epicId: string } => ('cardId' in p ? { cardId: p.cardId } : 'taskId' in p ? { taskId: p.taskId } : { epicId: p.epicId })

export async function hang(to: DocTarget, what: ({ docId: string } | { url: string })[]): Promise<boolean> {
  const ids: string[] = []
  return run(
    async () => {
      const place = 'epicId' in to ? { epicId: to.epicId } : to.taskId ? { taskId: to.taskId } : { cardId: await ensureCard(to.view) }
      for (const w of what) ids.push((await call('linkDoc', { ...place, ...w })).id)
    },
    {
      say: L('ui.cards.documentsAdded', { n: what.length }),
      undo: async () => {
        for (const id of ids) await call('unlinkDoc', { id })
      }
    }
  )
}

export function unhang(doc: CardDoc): void {
  if (doc.kind === 'restricted') return
  const what = doc.kind === 'doc' ? { docId: doc.docId } : { url: doc.url, name: doc.name }
  void run(() => call('unlinkDoc', { id: doc.id }), {
    say: L('ui.cards.documentRemoved'),
    patch: (s) => ({ ...s, cards: { ...s.cards, docs: s.cards.docs.filter((d) => d.id !== doc.id) } }),
    undo: () => call('linkDoc', { ...placeFields(doc), ...what })
  })
}

// Asks `agentId` what was written on the card. The reason it couldn't, to be said by the field (`say`: in a toast too).
export async function addNote(v: CardView, text: string, agentId: string, say?: true): Promise<string | undefined> {
  releaseHolds()
  try {
    const note = await call('addCardNote', { cardId: await ensureCard(v), text, agentId })
    patchBoard((b) => ({ ...b, cards: { ...b.cards, notes: [...b.cards.notes.filter((n) => n.id !== note.id), note] } }))
    return undefined
  } catch (e) {
    const why = said(e, L('ui.cards.couldntDoThat'))
    if (say) toast(why)
    return why
  } finally {
    void loadTasks()
  }
}
export const removeNote = (id: string): void => void run(() => call('removeCardNote', { id }), { say: L('ui.cards.noteRemoved') })
