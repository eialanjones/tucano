// Work an agent starts by itself (`comecar_tarefa`), seen from the board. Before, the task left the board when
// the agent started it, so the person couldn't see work in progress and "finished" looked the same as "dropped".
// Now it stays in "Fazendo", tied to the agent's reply, and closes through the same delivery flow an epic's task
// has (src/core/delivery.ts): the agent hands it in, the person says ok. `andamento_tarefa` is how it says where
// it stopped, so a task that waits on someone isn't mistaken for a forgotten one.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { activeWork, carriedBack, clockWords, isPause, MAX_PROGRESS_TEXT, MAX_WAITING_ON, namesAgent, onClock, onTrain, parseClock, prsWords, quietFor, returnedWork } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import type { Agent, Task, WaitKind, WorkProgress } from '../shared/types'
import { inOrder, MAX_BATCH } from '../shared/cards'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { batchable, batchWith, leaveBatch, newBatchId, saveWithBatch } from './board-batch'
import { backToDoing } from './board-return'
import { columnOf, fenced, findTask, notFound, taskRef } from './board-sight'
import { personStarted, whereItGoes } from './task-thread'
import { cleanTaskText, taskBody } from './task-tools'
import { blockerError, MAX_ABOUT, openPauses, normAbout, WAIT_KIND_OF, type Notify } from './board-wait'
import { handToPerson } from './human-tasks'
import { guideArgs, type GuideSource } from '../shared/person-guide'
import { RELEASE_CHECK_MS, RELEASE_RECHECK_MS } from './prs-live'
import { parsePrs, trainPrsFor } from './train-prs'

export const ANDAMENTO_TAREFA: ToolDef = {
  name: 'andamento_tarefa',
  get description() {
    return L('core.boardWork.saysWhereATaskYouStarted')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('core.boardWork.taskReferenceAsVerQuadro') },
        onde_parou: { type: 'string', maxLength: MAX_PROGRESS_TEXT, description: L('core.boardWork.whereItStoppedInOneOrTwo') },
        esperando: { type: 'string', maxLength: MAX_WAITING_ON, description: L('core.boardWork.optionalWhoOrWhatTheTask') },
        volta_em: { type: 'string', description: L('core.boardWork.optionalWhenToCheckAgain') },
        passar_para: { type: 'string', description: L('core.boardWork.optionalTheHandleOrNameOf') },
        comeca_em: { type: 'string', description: L('core.boardWork.optionalIfYouHaveDoneNothing') },
        prs: { type: 'array', items: { type: 'string' }, description: `${L('core.boardWork.withDependeDeTremThePrsItWaits')} ${L('core.boardWork.prsOnAPauseToo')}` },
        depende_de: { type: 'string', enum: ['tarefa', 'evento', 'colega', 'fora', 'pessoa', 'voce', 'decisao', 'trem'], description: L('core.boardWork.requiredWithEsperandoVolta') },
        pessoa: { type: 'string', description: L('core.boardWork.withDependeDePessoaTheName') },
        o_que: { type: 'string', description: L('core.boardWork.withDependeDePessoaWhatThey') },
        onde: { type: 'string', description: L('core.boardWork.withDependeDePessoaTheLink') },
        ...guideArgs(),
        quem: { type: 'string', maxLength: MAX_ABOUT, description: L('core.boardWork.whoOrWhatInAFewWordsEGApple') },
        tarefa_antes: { type: 'string', description: L('core.boardWork.withDependeDeTarefaTheReference') }
      },
      required: ['tarefa', 'onde_parou']
    }
  }
}

export const BOARD_WORK_TOOL_NAMES = new Set([ANDAMENTO_TAREFA.name])

// The started work an agent holds in "doing", on this board: started by itself, or passed to it after another started it.
export const startedBy = (tasks: Task[], agentId: string): Task[] => tasks.filter((t) => t.agentId === agentId && !!t.startedBy && t.state === 'doing' && !!t.workMessageId)

type Started = { reply: string; error?: boolean; task?: Task }

// `comecar_tarefa`: an agent its person allowed starts one of its own tasks, or (`tarefas`) several of one card. They
// stay on the board, in "doing", tied to the message of this reply; the agent gets what to do, to work on in this reply.
export function startWork(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, args: Record<string, unknown>, messageId: string, now = Date.now(), served = false, batching = true): Started {
  if (agent.pullsTasks !== true) return { reply: L('core.boardWork.startingTasksByYourselfWas'), error: true }
  const refs = [...new Set([args['tarefa'], ...(Array.isArray(args['tarefas']) ? args['tarefas'] : [])].filter((r): r is string => typeof r === 'string' && !!r.trim()))]
  if (refs.length > 1 && batching) return startSeveral(db, emit, agent, ownerId, refs, messageId, now, served)
  if (refs.length) args = { ...args, tarefa: refs[0] }
  const tasks = db.tasks(ownerId)
  const t = findTask(tasks, args['tarefa'])
  if (!t) return { reply: notFound(tasks, args['tarefa']), error: true }
  if (isPause(t)) return { reply: L('core.boardWork.aPauseIsNotWork', { title: t.title }), error: true }
  if (t.agentId !== agent.id) return { reply: L('core.boardWork.titleIsNotYoursItBelongs', { title: t.title, hasAgentId: !!t.agentId, name: t.agentId ? db.agent(t.agentId)?.name : undefined, hasName: t.agentId ? (db.agent(t.agentId)?.name != null) : undefined }), error: true }
  // Whether this reply is in the task's own thread: there its root stays, or later messages would lose the task.
  const root = t.workMessageId
  const reply = root ? db.message(messageId) : undefined
  const inThread = !!root && (messageId === root || reply?.threadId === root || reply?.run?.replyTo === root)
  // Already going again: this very run resumed it (backToDoing).
  const resumed = inThread && t.state === 'doing' && t.startedBy === agent.id && t.progress?.back !== undefined
  if (!resumed && columnOf(t) !== 'todo') return { reply: L('core.boardWork.titleIsNotInToDo', { title: t.title }), error: true }
  if (onClock(t, now)) return { reply: L('core.boardWork.titleIsOnTheClockUntilClockwords', { title: t.title, clockWords: clockWords(t.progress!.until!) }), error: true }
  const again = resumed || returnedWork(t)
  const why = t.epicId && !again ? L('core.boardWork.itBelongsToAnEpicThePerson') : t.routineId ? L('core.boardWork.routineAlreadyWorksOnIt') : t.blockedBy && tasks.some((x) => x.id === t.blockedBy) ? L('core.boardWork.itWaitsOnAnotherTask') : t.autoStart === false && !again ? L('core.boardWork.onlyThePersonStartsIt') : undefined
  if (why) return { reply: L('core.boardWork.cantStartTitleWhy', { title: t.title, why }), error: true }
  const own = new Set(batchWith(db, t).map((x) => x.id)) // its batch is the same work, not another
  const held = startedBy(tasks, agent.id)
  // One start per reply: the work is tied to this reply's message, and two tasks can't share it.
  const here = held.find((x) => x.workMessageId === messageId && !own.has(x.id))
  if (here) return { reply: L('core.boardWork.youAlreadyStartedTitleIn', { title: here.title }), error: true }
  // Fed by the dispatcher (src/core/dispatch.ts): one task at a time, the app gives the next when this one is handed in or waits.
  const active = served ? held.find((x) => !own.has(x.id) && activeWork(x, now)) : undefined
  if (active) return { reply: L('core.boardWork.youAlreadyHaveATaskInProgress', { taskRef: taskRef(active), title: active.title }), error: true }
  const quiet = held.find((x) => quietFor(x, now) !== undefined)
  if (quiet) return { reply: L('core.boardWork.beforeStartingAnotherHand', { title: quiet.title }), error: true }
  // personOk: what it hands in waits for the person's ok in "Precisa de você": an agent never closes work by itself.
  // Work that came back to "A fazer" is resumed with its history (delivery, review, reviewer), not started over.
  // Started outside its thread (or anew), it moves to another message: alone, and its batch stays where it is.
  const mine = t.batchId && !(again && inThread) ? { ...t, batchId: undefined } : t
  if (mine !== t) db.setTaskBatch(t.id, null)
  if (again) db.saveTask({ ...backToDoing(db, emit, mine, agent.id, now), workMessageId: inThread ? root : messageId, ...(t.reviewerAgentId ? {} : { personOk: true }) })
  else db.saveTask({ ...mine, state: 'doing', startedAt: now, workMessageId: messageId, startedBy: agent.id, personOk: true, progress: undefined })
  emit({ type: 'tasks', for: ownerId })
  return {
    task: t,
    reply: `${refs.length > 1 ? `${L('core.batch.onlyTheFirstStarted')}\n` : ''}${L('core.boardWork.startedTitleItStaysInFazendo', { title: t.title, taskRef: taskRef(t), fenced: fenced(taskBody(t)) })}`
  }
}

// Several at once: the same rules as one, for each, and all of one card. One batch, on this reply's message.
function startSeveral(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, refs: string[], messageId: string, now: number, served: boolean): Started {
  const tasks = db.tasks(ownerId)
  if (refs.length > MAX_BATCH) return { reply: L('core.batch.atMostAtOnce', { max: MAX_BATCH }), error: true }
  const found: Task[] = []
  for (const ref of refs) {
    const t = findTask(tasks, ref)
    if (!t) return { reply: notFound(tasks, ref), error: true }
    if (isPause(t)) return { reply: L('core.boardWork.aPauseIsNotWork', { title: t.title }), error: true }
    if (t.agentId !== agent.id || columnOf(t) !== 'todo' || onClock(t, now) || returnedWork(t) || t.epicId || t.routineId || t.autoStart === false || (t.blockedBy && tasks.some((x) => x.id === t.blockedBy && x.state !== 'done')))
      return { reply: L('core.batch.titleCantStartWithTheOthers', { title: t.title }), error: true }
    if (!found.some((x) => x.id === t.id)) found.push(t)
  }
  const ordered = inOrder(found, tasks, db.board.cards(ownerId))
  const lead = ordered[0]!
  const apart = ordered.length > 1 ? ordered.find((t) => !batchable(t, lead, now)) : undefined
  if (apart) return { reply: L('core.batch.titleCantStartWithTheOthers', { title: apart.title }), error: true }
  const held = startedBy(tasks, agent.id)
  const here = held.find((x) => x.workMessageId === messageId)
  if (here) return { reply: L('core.boardWork.youAlreadyStartedTitleIn', { title: here.title }), error: true }
  const active = served ? held.find((x) => activeWork(x, now)) : undefined
  if (active) return { reply: L('core.boardWork.youAlreadyHaveATaskInProgress', { taskRef: taskRef(active), title: active.title }), error: true }
  const quiet = held.find((x) => quietFor(x, now) !== undefined)
  if (quiet) return { reply: L('core.boardWork.beforeStartingAnotherHand', { title: quiet.title }), error: true }
  const batchId = ordered.length > 1 ? newBatchId() : undefined
  saveWithBatch(db, ordered.map((t): Task => ({ ...t, state: 'doing', startedAt: now, workMessageId: messageId, startedBy: agent.id, personOk: true, progress: undefined, batchId })))
  emit({ type: 'tasks', for: ownerId })
  return { task: lead, reply: L('core.batch.startedTheyStayInFazendo', { fenced: fenced(ordered.map((t) => `[${taskRef(t)}] ${taskBody(t)}`).join('\n\n')) }) }
}

// `criar_tarefa` with `comecar_agora`: the agent made a task for itself for work it is already doing in this reply, so
// it is born in "doing", tied to this reply's message, the way the dispatcher would have started it later (an epic's
// task too: the dispatcher starts those). `reviewerId`: the dispatcher's reviewer, who checks the delivery first.
// Refused, with the task left in To do for the app to start, when it would break a rule of starting.
export function startNow(db: Db, emit: (e: CoreEvent) => void, agent: Agent, t: Task, messageId: string, opts: { allowed: boolean; served: boolean; reviewerId?: string }, now = Date.now()): { reply: string; started: boolean } {
  const left = (why: string): { reply: string; started: boolean } => ({ started: false, reply: L('core.boardWork.itStayedInToDoNotStarted', { why }) })
  if (!opts.allowed) return left(L('core.boardWork.youDoNotStartBoardTasksThe'))
  if (isPause(t)) return left(L('core.boardWork.aPauseIsNotWork', { title: t.title }))
  if (t.agentId !== agent.id) return left(L('core.boardWork.comecarAgoraOnlyWorksFor'))
  if (onClock(t, now)) return left(L('core.boardWork.itHasComecaEmSoItWaitsFor'))
  if (t.blockedBy) return left(L('core.boardWork.itWaitsOnAnotherTask2'))
  // Only the dispatcher starts an epic's task for an agent (as startWork): the person does it from the board otherwise.
  if (t.epicId && !opts.served) return left(L('core.boardWork.itBelongsToAnEpicThePerson2'))
  const held = startedBy(db.tasks(t.owner), agent.id)
  const here = held.find((x) => x.workMessageId === messageId)
  if (here) return left(L('core.boardWork.youAlreadyStartedTitleIn2', { title: here.title }))
  const active = opts.served ? held.find((x) => activeWork(x, now)) : undefined
  if (active) return left(L('core.boardWork.youAlreadyHaveTaskrefTitle', { taskRef: taskRef(active), title: active.title }))
  const quiet = opts.served ? undefined : held.find((x) => quietFor(x, now) !== undefined)
  if (quiet) return left(L('core.boardWork.firstHandInTitleWithEntregar', { title: quiet.title }))
  const review: Partial<Task> = opts.reviewerId ? { reviewerAgentId: opts.reviewerId } : { personOk: true }
  db.saveTask({ ...t, state: 'doing', startedAt: now, startedBy: agent.id, workMessageId: messageId, progress: undefined, ...review })
  emit({ type: 'tasks', for: t.owner })
  return { started: true, reply: L('core.boardWork.itIsAlreadyInFazendoDoing', { taskRef: taskRef(t) }) }
}

// Whether `waitingOn` names the person (their first name or full name, as a whole word, ignoring case and accents).
const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
function namesPerson(waitingOn: string, fullName: string): boolean {
  const text = ` ${plain(waitingOn).replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  const full = plain(fullName).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const first = full.split(' ')[0] ?? ''
  // Also how agents say "the person" without the name.
  return [full, first, 'voce', 'a pessoa', 'o dono', 'usuario', 'o usuario', 'you', 'the user', 'the owner'].some((n) => n.length > 1 && text.includes(` ${n} `))
}

export { namesAgent }

// Words of a freeze, matched on the plain text (no accents, lower case).
const FREEZE_WORDS = /\b(pausa|congelamento|congelado|freeze|fim da parada|(parada|trava) d[aeo]s?)\b|\bparada ?:/

// `andamento_tarefa`: the agent says where its task stopped, and who or what it waits on.
// `team`: the team agents of the board's owner a task may pass to (passar_para): the ones that take board work (the
// dispatcher feeds them, or they start tasks themselves), so the one it passes to has the tools to hand it in.
// `fed`: the ones the dispatcher feeds, which it nudges on work they hold; the others only hear of it on its clock.
export function reportProgress(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, args: Record<string, unknown>, now = Date.now(), served?: { ownerName: string }, team: Agent[] = [], fed: ReadonlySet<string> = new Set(), notice?: Notify, from?: GuideSource): { reply: string; error?: boolean; task?: Task } {
  const out = report(db, emit, agent, ownerId, args, now, served, team, fed, notice, from)
  // What now waits on something, or went to someone else, is on its own.
  const t = out.task ? db.task(out.task.id) : findTask(db.tasks(ownerId), args['tarefa'])
  if (t?.batchId && !out.error) {
    if (t.agentId !== agent.id) db.setTaskBatch(t.id, null)
    else leaveBatch(db, t.id)
    emit({ type: 'tasks', for: ownerId })
  }
  return out
}
function report(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, args: Record<string, unknown>, now: number, served: { ownerName: string } | undefined, team: Agent[], fed: ReadonlySet<string>, notice: Notify | undefined, from: GuideSource | undefined): { reply: string; error?: boolean; task?: Task } {
  const tasks = db.tasks(ownerId)
  const found = findTask(tasks, args['tarefa'])
  if (!found) return { reply: notFound(tasks, args['tarefa']), error: true }
  // A link to a task that is gone or done holds nothing: any report drops it.
  const holds = found.blockedBy ? db.task(found.blockedBy) : undefined
  const t: Task = found.blockedBy && (!holds || holds.state === 'done') ? { ...found, blockedBy: undefined } : found
  if (t.state !== 'doing' || t.agentId !== agent.id || !t.startedBy || !t.workMessageId) return { reply: L('core.boardWork.titleIsNotATaskOfYoursIn', { title: t.title }) + (t.agentId === agent.id && personStarted(t) ? ` ${whereItGoes(db, t)}` : ''), error: true }
  const text = cleanTaskText(args['onde_parou'], MAX_PROGRESS_TEXT).replace(/\s+/g, ' ')
  if (!text) return { reply: L('core.boardWork.sayWhereItStoppedOndeParou'), error: true }
  // Something only a person of the team does: handed to them as a task of theirs (before the guard on naming the person below).
  if (typeof args['depende_de'] === 'string' && args['depende_de'].trim().toLowerCase() === 'pessoa') return handToPerson({ db, emit, notice }, agent, ownerId, t, args, now, from)
  const others = team.filter((a) => a.id !== agent.id && !a.archived && (fed.has(a.id) || a.pullsTasks === true))
  const para = typeof args['passar_para'] === 'string' ? args['passar_para'].trim().replace(/^@/, '').toLowerCase() : ''
  const to = para ? others.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : undefined
  if (para && !to) return { reply: L('core.boardWork.iCouldntFindParaOnTheTeam', { para, others: others.map((a) => `@${a.handle} (${a.name})`).join(', '), hasOthers: !!others.map((a) => `@${a.handle} (${a.name})`).join(', ') }), error: true }
  const given = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  const startGiven = given(args['comeca_em'])
  const waitingOn = cleanTaskText(args['esperando'], MAX_WAITING_ON).replace(/\s+/g, ' ')
  // What the wait depends on (depende_de): see src/core/board-wait.ts. Without one, a wait is only free text that changes every round.
  const rawKind = typeof args['depende_de'] === 'string' ? args['depende_de'].trim().toLowerCase() : ''
  const picked = WAIT_KIND_OF[rawKind]
  if (picked === 'person') return { reply: L('core.boardWork.oneYouWaitOnIsThePersonThat', { ownerName: served?.ownerName, hasOwnerName: served?.ownerName != null }), error: true }
  const kind: WaitKind | undefined = picked
  const waits = !!waitingOn || given(args['volta_em']) || startGiven
  // A freeze is one card (isPause): waiting on it in free words would copy its date, and ending it early would wake no one.
  if (kind !== 'train' && kind !== 'task' && waits && FREEZE_WORDS.test(plain(`${waitingOn} ${cleanTaskText(args['quem'], MAX_ABOUT)}`))) {
    const pauses = openPauses(db).filter((x) => x.id !== t.id)
    if (pauses.length) return { reply: L('core.boardWork.thatWaitIsForAPause', { list: pauses.map((x) => `[${taskRef(x)}] ${x.title.replace(/[<>]{3,}/g, ' ')}`).join('\n') }), error: true }
  }
  // Waiting for the release train belongs in "Preparado" (depende_de trem): parked on the clock it would sit in "Aguardando" and never be called when the train leaves.
  if (kind !== 'train' && kind !== 'task' && waits && /\b(trem|train)\b/.test(plain(`${waitingOn} ${cleanTaskText(args['quem'], MAX_ABOUT)}`))) return { reply: L('core.boardWork.thatWaitIsForTheReleaseTrain'), error: true }
  if ((!to || startGiven) && waits && !kind) return { reply: L('core.boardWork.sayWhatThisWaitDependsOn'), error: true }
  if (startGiven && kind !== 'task' && kind !== 'event' && kind !== 'decision') return { reply: L('core.boardWork.orderOfYourTasksIsTheApps'), error: true }
  if (kind && kind !== 'task' && kind !== 'train' && !waitingOn && !startGiven) return { reply: L('core.boardWork.sayInEsperandoWhatIsStill'), error: true }
  const quem = cleanTaskText(args['quem'], MAX_ABOUT).replace(/\s+/g, ' ')
  if ((kind === 'event' || kind === 'teammate' || kind === 'outside' || kind === 'decision') && !quem) return { reply: L('core.boardWork.sayInQuemWhatTheWaitDepends'), error: true }
  // The colleague by name when it can be found on the team; the words as given otherwise.
  const named = kind === 'teammate' ? team.find((a) => a.id !== agent.id && !a.archived && (a.handle.toLowerCase() === quem.replace(/^@/, '').toLowerCase() || plain(a.name) === plain(quem) || namesAgent(quem, a.name))) : undefined
  if (kind === 'task' && to) return { reply: L('core.boardWork.pickOnePassarParaTheWork'), error: true }
  let blocker: Task | undefined
  if (kind === 'task') {
    // A pause on another person's board holds this one too: only pauses are ever looked up there.
    blocker = findTask(tasks, args['tarefa_antes']) ?? findTask(openPauses(db), args['tarefa_antes'])
    if (!blocker) return { reply: given(args['tarefa_antes']) ? L('core.boardWork.iDidNotFindTheTaskInTarefa', { notFound: notFound(tasks, args['tarefa_antes']) }) : L('core.boardWork.withDependeDeTarefaSayWhich'), error: true }
    const bad = blockerError(db, t, blocker)
    if (bad) return { reply: bad, error: true }
  }
  const about = kind === 'task' ? blocker!.title.slice(0, MAX_ABOUT) : kind === 'teammate' ? (named?.name ?? quem) : quem
  // The rounds the clock already counted on this very wait carry on; another wait starts from zero.
  const prev = t.progress
  const sameWait = (k: WaitKind | undefined, a: string): boolean => !!k && prev?.kind === k && normAbout(prev.about) === normAbout(a)
  // When this wait began: the same one renewed keeps its start, so it can't stay "short" for ever.
  const sinceOf = (k: WaitKind | undefined, a: string): number => (sameWait(k, a) ? (prev?.since ?? prev?.at ?? now) : now)
  // The PRs a wait on a colleague or an event is about: the app follows them (src/core/pr-watch.ts).
  // So is a wait on a pause: the PRs go on moving while it lasts.
  const { prs: read, bad } = kind === 'teammate' || kind === 'event' || (kind === 'task' && isPause(blocker!)) ? parsePrs(args['prs']) : { prs: [], bad: [] }
  // Linking to a pause keeps the PRs the card had, when none are given.
  const watched = read.length || !(kind === 'task' && isPause(blocker!)) ? read : (prev?.prs ?? [])
  // A PR that can't be read is left out, not a reason to refuse the report: the valid ones are kept and the reply names the rest.
  const badNote = bad.length ? ` ${L('core.boardWork.prsNotUnderstood', { bad: bad.join(', ') })}` : ''
  const progressFor = (w: string, until: number | undefined, k: WaitKind | undefined = kind, a: string = about): WorkProgress => ({ ...carriedBack(prev), ...(w || until !== undefined || k ? { since: sinceOf(k, a) } : {}), text, ...(w ? { waitingOn: w } : {}), ...(w && watched.length ? { prs: watched } : {}), ...(until !== undefined ? { until } : {}), at: now, ...(k ? { kind: k, ...(a ? { about: a } : {}), rounds: sameWait(k, a) ? (prev?.rounds ?? 0) : 0 } : {}) })
  // Waiting on another task takes no clock: the app calls the agent when that one is accepted (volta_em would be a second clock).
  if (kind === 'task' && given(args['volta_em'])) return { reply: L('core.boardWork.waitingOnAnotherTaskTakes'), error: true }
  if (startGiven && kind === 'task') {
    // Not started and it waits on another task: back to "A fazer" with no clock; the dispatcher starts it once that one is accepted.
    if (t.delivery || t.reviewRound) return { reply: L('core.boardWork.titleWasAlreadyHandedInOnce', { title: t.title }), error: true }
    // "A fazer" reads blockers on its own board only: there, a pause from another one would not hold the task.
    if (blocker!.owner !== ownerId) return { reply: L('core.boardWork.thatPauseIsFromAnotherBoard', { title: t.title }), error: true }
    db.saveTask({ ...t, state: undefined, startedAt: undefined, startedBy: undefined, workMessageId: undefined, askedAt: undefined, blockedBy: blocker!.id, progress: progressFor('', undefined) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L('core.boardWork.titleWentBackToToDoAndWaits', { title: t.title, title2: blocker!.title }) }
  }
  if (startGiven) {
    // Not started after all: back to "A fazer", on the clock until it may start, as if no one had taken it. A task that
    // was already handed in once keeps its history in "doing": what is left there is a wait (volta_em).
    if (t.delivery || t.reviewRound) return { reply: L('core.boardWork.titleWasAlreadyHandedInOnce2', { title: t.title }), error: true }
    const start = parseClock(args['comeca_em'], now)
    if (start.error) return { reply: start.error, error: true }
    // Its reviewer stays, unless it is the one who will do it now: no one reviews their own work.
    const holder = to?.id ?? t.agentId
    db.saveTask({ ...t, ...(to ? { agentId: to.id } : {}), state: undefined, startedAt: undefined, startedBy: undefined, workMessageId: undefined, askedAt: undefined, ...(t.reviewerAgentId === holder ? { reviewerAgentId: undefined } : {}), progress: progressFor('', start.until!) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L('core.boardWork.titleWentBackToToDoOnThe', { title: t.title, hasTo: !!to, name: to ? to.name : undefined, clockWords: clockWords(start.until!) }) }
  }
  if (kind === 'task') {
    // Waiting on another task: no clock. It stays in Fazendo, off the agent's active work (it has a "waiting on"), and the
    // holder is woken when the other is accepted (src/core/delivery.ts releaseDependents).
    // A pause from another board is not on this one's screens: the card says its title, whatever the agent wrote.
    const w = (blocker!.owner === ownerId && waitingOn) || L('core.boardWork.taskTitle', { title: blocker!.title }).slice(0, MAX_WAITING_ON)
    db.saveTask({ ...t, blockedBy: blocker!.id, progress: progressFor(w, undefined) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L('core.boardWork.notedTitleWaitsForTitle2', { title: t.title, title2: blocker!.title }) + badNote }
  }
  if (kind === 'train') {
    // Merged and waiting for the release train: shown in "Preparado" until the train leaves (trem_saiu) or its optional clock runs out.
    if (to) return { reply: L('core.boardWork.pickOnePassarParaTheWork'), error: true }
    const at = parseClock(args['volta_em'], now)
    if (at.error) return { reply: at.error, error: true }
    // Which PR it waits for is required: Preparado is for a PR already merged whose site is not live yet (src/core/train-prs.ts).
    const train = trainPrsFor(db, t, args['prs'], now)
    if (train.error) return { reply: train.error, error: true }
    // A backend release is announced by hand: with no time given, the card is checked again anyway.
    const until = at.until ?? (train.again || train.wait.some((p) => p.repo === 'backend') ? now + (sameWait(kind, about) && prev?.rounds ? RELEASE_RECHECK_MS : RELEASE_CHECK_MS) : undefined)
    db.saveTask({ ...t, ...(t.blockedBy ? { blockedBy: undefined } : {}), progress: { ...progressFor(waitingOn || L('core.boardWork.trainWaitingOn'), until), prs: train.wait } })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L('core.boardWork.trainNoted', { title: t.title, hasUntil: until !== undefined, clockWords: until !== undefined ? clockWords(until) : undefined, hasPrs: train.wait.length > 0, prs: prsWords(train.wait) }) + train.notes }
  }
  const clock = parseClock(args['volta_em'], now)
  if (clock.error) return { reply: clock.error, error: true }
  // Left out, volta_em keeps the clock the task has; given empty, it takes the clock off.
  const kept = args['volta_em'] === undefined && t.progress?.until !== undefined && t.progress.until > now ? t.progress.until : undefined
  const until = clock.until ?? kept
  if (to) {
    // Only the dispatcher nudges held work: one it does not feed hears of the task only when its clock runs out.
    if (!fed.has(to.id) && until === undefined) return { reply: L('core.boardWork.nameIsNotFedTasksByTheApp', { name: to.name, clockWords: clockWords(now) }), error: true }
    // The work is another agent's: the task passes to them as it is. Its thread stays where it was, so the next word
    // the board sends on it (a clock, a nudge) goes to their DM with what this agent last said there.
    db.saveTask({ ...t, agentId: to.id, startedBy: to.id, askedAt: undefined, ...(t.reviewerAgentId === to.id ? { reviewerAgentId: undefined } : {}), progress: waitingOn || until !== undefined ? { ...progressFor(waitingOn, until, 'teammate', to.name), rounds: 0 } : { ...carriedBack(prev), text, at: now } })
    emit({ type: 'tasks', for: ownerId })
    // Its PRs are saved only with a wait, so the note about the unread ones goes here only then.
    return { task: t, reply: L('core.boardWork.titlePassedToNameOnlyName', { title: t.title, name: to.name, until: until !== undefined, clockWords: (until !== undefined) ? clockWords(until) : undefined }) + (waitingOn ? badNote : '') }
  }
  if (waitingOn && served && namesPerson(waitingOn, served.ownerName)) return { reply: L('core.boardWork.oneYouWaitOnIsOwnernameThat', { ownerName: served.ownerName }), error: true }
  // A served agent's wait never stays open-ended: the dispatcher only wakes a task that has a time. So does any wait on an
  // event, a colleague or someone outside: nothing else would bring it back.
  if (waitingOn && until === undefined && (!!served || kind === 'event' || kind === 'teammate' || kind === 'outside')) return { reply: L('core.boardWork.alsoSayWhenToCheckAgainVolta') + L('core.boardWork.itIsNowClockwords', { clockWords: clockWords(now) }), error: true }
  const dropped = args['volta_em'] !== undefined && clock.until === undefined && onClock(t, now)
  // A plain note keeps the wait it is in: one still blocked by another task, or one on the clock with a kind (so a note
  // never resets the rounds the clock counted). A wait of another kind lets go of the old blocker. A prepared card stays prepared
  // too: it leaves only when its PRs go up, with another wait, or handed in.
  const blockedStill = !!t.blockedBy && db.task(t.blockedBy) !== undefined && db.task(t.blockedBy)!.state !== 'done'
  const keepsWait = !kind && !waits && !!prev && (blockedStill || (until !== undefined && !!prev.kind) || onTrain(t))
  db.saveTask({ ...t, ...(kind && t.blockedBy ? { blockedBy: undefined } : {}), progress: keepsWait ? { ...carriedBack(prev), since: prev!.since ?? prev!.at, ...(prev!.auto ? { auto: prev!.auto } : {}), text, at: now, ...(until !== undefined ? { until } : {}), ...(prev!.waitingOn ? { waitingOn: prev!.waitingOn } : {}), ...(prev!.kind ? { kind: prev!.kind } : {}), ...(prev!.about ? { about: prev!.about } : {}), ...(prev!.prs?.length ? { prs: prev!.prs } : {}), ...(prev!.rounds !== undefined ? { rounds: prev!.rounds } : {}) } : progressFor(waitingOn, until) })
  emit({ type: 'tasks', for: ownerId })
  if (dropped) return { task: t, reply: L('core.boardWork.notedAndTitleCameOffTheClock', { title: t.title }) + badNote }
  // Waiting on a teammate: if the work itself is theirs, this card is only a watcher's copy of it.
  const mate = waitingOn ? others.find((a) => namesAgent(waitingOn, a.name)) : undefined
  const hint = mate ? L('core.boardWork.ifNameIsTheOneDoingTheWork', { name: mate.name, handle: mate.handle }) : ''
  if (until !== undefined)
    return { task: t, reply: L('core.boardWork.titleIsOnTheClockUntilClockwords2', { title: t.title, clockWords: clockWords(until) }) + hint + badNote }
  return { task: t, reply: (waitingOn ? L('core.boardWork.notedTitleWaitsOnWaitingon', { title: t.title, waitingOn }) + hint : L('core.boardWork.notedOnTitleThePersonSees', { title: t.title })) + badNote }
}

// The task `entregar_tarefa` hands in: the epic task this thread works on if there is one; else one of this agent's
// started tasks, by `tarefa`, or the only one it holds. Several and no `tarefa`: an error that lists them.
export function resolveHandIn(db: Db, ownerId: string, agent: Agent, args: Record<string, unknown>, epicTask: Task | undefined): { task?: Task; error?: string } {
  const typed = args['tarefa']
  if (epicTask) {
    const now = db.task(epicTask.id) ?? epicTask
    const on = now.workMessageId ? db.tasksByWorkMessage(now.workMessageId).filter((t) => t.owner === ownerId) : []
    // One task on this message: it, as ever. Several (a batch, or one that left it): by code, or the only one in progress.
    if (on.length < 2) return { task: now }
    const open = on.filter((t) => t.state === 'doing' && t.agentId === agent.id)
    if (typeof typed === 'string' && typed.trim()) {
      const t = findTask(open, typed) ?? findTask(startedBy(db.tasks(ownerId), agent.id), typed)
      return t ? { task: t } : { error: L('core.boardWork.iDidNotFindThatTaskAmong') + (open.length ? ` ${list(open)}` : '') }
    }
    if (open.length > 1) return { error: L('core.boardWork.youHaveMoreThanOneTaskIn', { list: list(open) }) }
    return { task: open[0] ?? now }
  }
  const mine = startedBy(db.tasks(ownerId), agent.id)
  if (typeof typed === 'string' && typed.trim()) {
    const t = findTask(mine, typed)
    if (t) return { task: t }
    // A task a person started in a thread is handed in from that thread only: say where, not just "not found".
    const theirs = findTask(db.tasks(ownerId), typed)
    const hint = theirs?.agentId === agent.id && personStarted(theirs) ? ` ${whereItGoes(db, theirs)}` : ''
    return { error: L('core.boardWork.iDidNotFindThatTaskAmong') + (mine.length ? ` ${list(mine)}` : '') + hint }
  }
  if (mine.length === 1) return { task: mine[0]! }
  if (!mine.length) {
    const theirs = db.tasks(ownerId).filter((t) => t.agentId === agent.id && personStarted(t))
    return { error: L('core.boardWork.youHaveNoTaskInProgressOn') + (theirs.length === 1 ? ` ${whereItGoes(db, theirs[0]!)}` : '') }
  }
  return { error: L('core.boardWork.youHaveMoreThanOneTaskIn', { list: list(mine) }) }
}
const list = (ts: Task[]): string => ts.map((t) => `[${taskRef(t)}] ${t.title}`).join('; ')

// `setTrainWait` (the person drags a card into or out of "Preparado"): marks a task in "doing" as merged and waiting
// for the release train, or takes that mark off so it is the agent's work in "Fazendo" again. Only the board's owner.
export function setTrainWait(db: Db, emit: (e: CoreEvent) => void, taskId: string, owner: string, on: boolean, now = Date.now()): void {
  const t = db.task(taskId)
  if (t?.owner !== owner) throw new UserError(L('core.boardWork.thatTaskNoLongerExists'))
  if (t.state !== 'doing' || !t.workMessageId) throw new UserError(L('core.boardWork.onlyWorkInProgressCanBeMarkedPrepared'))
  const p = t.progress
  if (on) {
    if (onTrain(t)) return
    if (t.batchId) db.setTaskBatch(t.id, null)
    db.saveTask({ ...t, ...(t.blockedBy ? { blockedBy: undefined } : {}), progress: { text: p?.text ?? '', waitingOn: L('core.boardWork.trainWaitingOn'), kind: 'train', rounds: 0, at: now, since: now, ...carriedBack(p), ...(p?.until !== undefined && p.until > now ? { until: p.until } : {}) } })
  } else {
    if (!onTrain(t)) return
    db.saveTask({ ...t, progress: { ...carriedBack(p), text: p?.text ?? '', at: now } })
  }
  emit({ type: 'tasks', for: owner })
}

// `returnTask` (the person): work an agent started goes back to "A fazer", as if nobody had started it. An epic's
// task isn't returned this way: it keeps its delivery and the epic's progress.
export function returnWork(db: Db, emit: (e: CoreEvent) => void, taskId: string, owner: string): void {
  const t = db.task(taskId)
  if (t?.owner !== owner) throw new UserError(L('core.boardWork.thatTaskNoLongerExists'))
  if ((t.state !== 'doing' && t.state !== 'review') || !t.workMessageId || t.epicId) throw new UserError(L('core.boardWork.thisTaskIsNotInProgressWith'))
  // Another board's pause would not hold it in "A fazer" (only this board's blockers are read there): the link goes.
  const away = !!t.blockedBy && db.task(t.blockedBy)?.owner !== owner
  db.saveTask({ ...t, ...(away ? { blockedBy: undefined } : {}), state: undefined, startedAt: undefined, workMessageId: undefined, startedBy: undefined, progress: undefined, delivery: undefined, reviewStage: undefined, reviewRound: undefined, reviewNote: undefined, personOk: undefined, askedAt: undefined })
  emit({ type: 'tasks', for: owner })
}
