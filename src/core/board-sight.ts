// The board seen from the agents' side (read wherever the agent works for its person). Before this an agent could put a task on a person's board but never
// read it back, so asked "what is in A fazer?" it could only guess. `ver_quadro` reads the board of the person
// it works for; a line in its context says how the board stands without asking; `arrumar_quadro` leaves a card
// (tasks done but still open, repeated, no longer needed) that only that person applies, item by item, and can
// undo; `comecar_tarefa` lets an agent its person allowed (Agent.pullsTasks) start a task that is its own (it stays
// in Fazendo and closes through a delivery: src/core/board-work.ts). Only a sector head changes the board by itself
// (src/core/board-head.ts); no agent ever removes a task by itself.
import { L, locale } from '../shared/lang'
import { UserError } from '../shared/errors'
import { clockWords, isPause, lastNews, namesAgent, onClock, onHold, onTrain, prLabel, quietFor, returnedWork, startsLater } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import { boardNow, paceFor, type NowSettings } from '../shared/board-now'
import { inOrder, taskPriority, type Card, cardPriority } from '../shared/cards'
import { isTeam, type Agent, type BoardAction, type BoardCard as BoardProposal, type BoardItem, type Rhythm, type Settings, type Task } from '../shared/types'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { cleanTaskText } from './task-tools'
import { paceName } from './board-rhythm'
import { releaseDependents, type DeliveryDeps } from './delivery'
import { unblocked } from './board-order'
import { blockerOf, isBlocked } from './goals'
import { handOver } from './board-wait'
import { closeTaskNotices, reopenTaskNotices } from './human-tasks'

export const MAX_BOARD_ITEMS = 40 // on one card: past that the person can't really check each one
const MAX_LINES = 60 // per column, in ver_quadro
const DONE_DAYS = 7 // what "Feitas" lists: done this recently
const DAY = 86_400_000

export const VER_QUADRO: ToolDef = {
  name: 'ver_quadro',
  get description() {
    return L('core.boardSight.readsTheTaskBoardOfThePerson')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        de: { type: 'string', description: L('core.boardSight.optionalOnlyOneAgentsTasks') },
        coluna: { type: 'string', enum: ['a_fazer', 'fazendo', 'aguardando', 'preparado', 'revisao', 'sugestoes', 'feitas', 'time', 'esperam_voce'], description: `${L('core.boardSight.optionalOnlyOneColumnOrTime')} ${L('core.boardSight.orTheOnesWaitingForYou')}` }
      }
    }
  }
}

export const ARRUMAR_QUADRO: ToolDef = {
  name: 'arrumar_quadro',
  get description() {
    return L('core.boardSight.proposesTidyingThePersons')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        itens: {
          type: 'array',
          description: L('core.boardSight.upToMaxboarditemsTasksDo', { maxBoardItems: MAX_BOARD_ITEMS }),
          items: {
            type: 'object',
            properties: {
              tarefa: { type: 'string', description: L('core.boardSight.taskReferenceAsVerQuadro') },
              acao: { type: 'string', enum: ['feita', 'repetida', 'sem_sentido', 'outro_agente'] },
              motivo: { type: 'string', description: L('core.boardSight.whyInOneSentenceItShowsOn') },
              prova: { type: 'string', description: L('core.boardSight.whereItShowsToBeTrueALink') },
              igual_a: { type: 'string', description: L('core.boardSight.forRepetidaTheReferenceOf') },
              para: { type: 'string', description: L('core.boardSight.forOutroAgenteTheHandleOr') }
            },
            required: ['tarefa', 'acao', 'motivo']
          }
        }
      },
      required: ['itens']
    }
  }
}

export const COMECAR_TAREFA: ToolDef = {
  name: 'comecar_tarefa',
  get description() {
    return L('core.boardSight.startsNowOneOfYourTasksIn')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('core.boardSight.taskReferenceAsVerQuadro2') },
        tarefas: { type: 'array', items: { type: 'string' }, description: L('core.batch.startSeveral') }
      }
    }
  }
}

export const BOARD_SIGHT_TOOL_NAMES = new Set([VER_QUADRO.name, ARRUMAR_QUADRO.name, COMECAR_TAREFA.name])

// The short reference an agent names a task by: enough of its id to be one.
export const taskRef = (t: Pick<Task, 'id'>): string => t.id.replace(/-/g, '').slice(0, 8)

type Column = 'todo' | 'doing' | 'review' | 'suggested' | 'done'
export const columnOf = (t: Task): Column => (t.suggestedBy ? 'suggested' : t.state === 'doing' ? 'doing' : t.state === 'review' ? 'review' : t.state === 'done' ? 'done' : 'todo')
// What the report lists apart from the board's own columns: "Aguardando" (in "doing", only waiting for a time or another
// task: src/shared/board-work.ts onHold) and "Preparado" (waiting for the release train: onTrain). They leave "Fazendo"
// here, as on the screen.
type ReportColumn = Column | 'waiting' | 'ready'
const reportColumn = (t: Task, all: Task[], now: number): ReportColumn => (onTrain(t) ? 'ready' : onHold(t, now) || startsLater(t, all, now) ? 'waiting' : columnOf(t))
const COLUMN_ARG: Record<string, ReportColumn> = { a_fazer: 'todo', fazendo: 'doing', aguardando: 'waiting', preparado: 'ready', revisao: 'review', sugestoes: 'suggested', feitas: 'done' }
const columnName = (c: ReportColumn): string =>
  ({ todo: L('core.boardSight.toDo'), doing: L('core.boardSight.doing'), waiting: L('core.boardSight.waitingOnATimeOrAnotherTask'), ready: L('core.boardSight.preparedWaitingForTheTrain'), review: L('core.boardSight.inReview'), suggested: L('core.boardSight.suggestionsWaitingForADecision'), done: L('core.boardSight.doneInTheLastDonedaysDays', { doneDays: DONE_DAYS }) })[c]

const days = (since: number, now: number): number => Math.max(0, Math.floor((now - since) / DAY))
const daysWords = (n: number): string => (n === 0 ? L('core.boardSight.today') : n === 1 ? L('core.boardSight.n1DayAgo') : L('core.boardSight.nDaysAgo', { n }))
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

// A task of this board by what an agent typed: its reference (or a longer piece of its id), or its exact title.
export function findTask(tasks: Task[], typed: unknown): Task | undefined {
  if (typeof typed !== 'string' || !typed.trim()) return undefined
  const raw = typed.trim().replace(/^\[|\]$/g, '')
  const id = raw.toLowerCase().replace(/-/g, '')
  if (/^[0-9a-f]{6,32}$/.test(id)) {
    const hit = tasks.filter((t) => t.id.replace(/-/g, '').startsWith(id))
    if (hit.length === 1) return hit[0]
  }
  const same = tasks.filter((t) => plain(t.title) === plain(raw))
  return same.length === 1 ? same[0] : undefined
}
// Why `findTask` found nothing: no such task, or a title several tasks share.
export const notFound = (tasks: Task[], typed: unknown): string =>
  typeof typed === 'string' && tasks.filter((t) => plain(t.title) === plain(typed)).length > 1
    ? L('core.boardSight.moreThanOneTaskHasThatTitle')
    : L('core.boardSight.noSuchTaskOnTheBoardUseThe')

// The agent named by @handle or name, among the ones given; "eu" is `me`.
function agentNamed(typed: string, agents: Agent[], me: Agent): Agent | undefined {
  const k = typed.trim().replace(/^@/, '').toLowerCase()
  if (['eu', 'me', 'mim', 'minhas', 'mine'].includes(k)) return me
  return agents.find((a) => a.handle.toLowerCase() === k || a.name.trim().toLowerCase() === k)
}

// A column with cards in it, in the order the work is to be done: each card's line, then its tasks under it. The card
// lines count in the limit. `left`: how many tasks didn't fit.
function byCard(db: Db, ownerId: string, list: Task[], all: Task[], now: number): { shown: string[]; left: number } {
  const cards = db.board.cards(ownerId)
  const byId = new Map(cards.map((c) => [c.id, c]))
  const shown: string[] = []
  let last: string | undefined
  let tasks = 0
  for (const t of inOrder(list, all, cards)) {
    const card = t.cardId ? byId.get(t.cardId) : undefined
    const header = card && card.id !== last
    if (shown.length + (header ? 2 : 1) > MAX_LINES) break
    if (header) shown.push(L('core.batch.cardLine', { code: card.id.replace(/-/g, '').slice(0, 8), title: card.title, priority: PRIORITY_NAMES[cardPriority(card, all.filter((x) => x.cardId === card.id))]! }))
    last = card?.id
    shown.push(`${card ? '  ' : ''}${taskLine(db, t, all, now)}`)
    tasks++
  }
  return { shown, left: list.length - tasks }
}
const PRIORITY_NAMES = ['urgente', 'alta', 'normal', 'baixa'] // the words criar_tarefa takes

// One task as a line: its reference, title, who does it, where it came from, how long it has waited.
function taskLine(db: Db, t: Task, all: Task[], now: number): string {
  const name = (id: string | undefined): string | undefined => (id ? db.agent(id)?.name : undefined)
  const col = columnOf(t)
  const since = col === 'doing' ? (t.startedAt ?? t.createdAt) : col === 'done' ? (t.doneAt ?? t.createdAt) : t.createdAt
  const quiet = quietFor(t, now) !== undefined
  const blocker = t.blockedBy ? all.find((x) => x.id === t.blockedBy) : undefined
  const bits = [
    t.agentId ? L('core.boardSight.doesIt', { name: name(t.agentId), hasName: name(t.agentId) != null }) : t.personId ? L('core.boardSight.withPerson', { name: db.person(t.personId)?.name, hasName: db.person(t.personId)?.name != null }) : L('core.boardSight.noAgent'),
    t.suggestedBy ? L('core.boardSight.suggestedBy', { name: name(t.suggestedBy), hasName: name(t.suggestedBy) != null }) : t.acceptedFrom ? L('core.boardSight.suggestedBy', { name: name(t.acceptedFrom), hasName: name(t.acceptedFrom) != null }) : t.createdBy ? L('core.boardSight.createdBy', { name: name(t.createdBy), hasName: name(t.createdBy) != null }) : '',
    col === 'done' ? L('core.boardSight.doneDayswords', { daysWords: daysWords(days(since, now)) }) : col === 'doing' ? L('core.boardSight.startedDayswords', { daysWords: daysWords(days(since, now)) }) : L('core.boardSight.addedDayswords', { daysWords: daysWords(days(since, now)) }),
    t.epicId ? L('core.boardSight.epic', { title: db.epic(t.epicId)?.title, hasTitle: db.epic(t.epicId)?.title != null }) : '',
    t.routineId ? L('core.boardSight.routineWorksOnIt') : '',
    blocker ? L('core.boardSight.waitsOnTitle', { title: blocker.title }) : '',
    t.dueAt ? L('core.boardSight.dueTolocaledatestring', { toLocaleDateString: new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) }) : '',
    t.reviewStage === 'person' ? L('core.boardSight.handedInWaitsForThePersons', { name: db.person(t.owner)?.name, hasName: db.person(t.owner)?.name != null }) : t.reviewStage === 'agent' ? L('core.boardSight.review', { name: name(t.reviewerAgentId), hasName: name(t.reviewerAgentId) != null }) : '',
    onTrain(t) ? (t.progress?.until !== undefined ? L('core.boardSight.preparedTrainChecksAtClockwords', { clockWords: clockWords(t.progress.until) }) : L('core.boardSight.preparedWaitsForTheTrain')) : '',
    onTrain(t) ? (t.progress?.prs?.length ? L('core.boardSight.waitsForPrs', { prs: t.progress.prs.map(prLabel).join(', ') }) : L('core.boardSight.noPrRecorded')) : '',
    onClock(t, now) && !onTrain(t) ? (col === 'todo' ? L('core.boardSight.onTheClockUntilClockwords', { clockWords: clockWords(t.progress!.until!) }) : L('core.boardSight.onTheClockUntilClockwords2', { clockWords: clockWords(t.progress!.until!) })) : '',
    returnedWork(t) && t.progress?.text ? L('core.boardSight.stoppedHere', { text: t.progress.text }) : '',
    ...(col === 'doing' ? [t.progress?.text ? L('core.boardSight.progressText', { text: t.progress.text }) : '', t.progress?.waitingOn ? L('core.boardSight.waitingOnWaitingon', { waitingOn: t.progress.waitingOn }) : '', quiet ? L('core.boardSight.noNewsDayswords', { daysWords: daysWords(days(lastNews(t), now)) }) : ''] : [])
  ].filter(Boolean)
  return `- [${taskRef(t)}] ${t.title} (${bits.join(', ')})`
}

// 0 (urgent) … 3: the field, else "P0" … "P3" in the title, else normal. A card a person marked urgent makes its tasks so.
export const priorityOf = (t: Task, card?: Pick<Card, 'priority'>): number => (card?.priority === 0 ? 0 : taskPriority(t))
export const isUrgent = (db: Db, t: Task): boolean => priorityOf(t, t.cardId ? db.board.card(t.cardId) : undefined) === 0

// Whether work on a task may start or go on now: always inside the hours, and for an agent the app doesn't hand tasks to;
// outside them, only an urgent one, when the plan lets it out.
export function hoursLet(settings: NowSettings & Pick<Settings, 'rhythmAgents'>, db: Db, t: Task, now: number): boolean {
  const n = boardNow(settings, now)
  return !n.closed || !t.agentId || !settings.rhythmAgents?.includes(t.agentId) || (n.plan.urgent && isUrgent(db, t))
}

// Whether a delivery waits for the board's hours before it is checked. An urgent one doesn't, when urgent work goes out.
export function waitsForHours(settings: NowSettings, db: Db, t: Task, now: number): boolean {
  const n = boardNow(settings, now)
  return n.closed && !n.plan.review && !(n.plan.urgent && isUrgent(db, t))
}

// The pace in force, as an agent is told of it: a pause is not a pace, so it is left out.
export const inForce = (settings: NowSettings, now = Date.now()): Rhythm | 'off' => boardNow({ ...settings, paused: false }, now).doing as Rhythm | 'off'
// The pace one agent works at right now; undefined when the board hands out nothing.
export function paceOf(settings: NowSettings, agentId: string, now = Date.now()): Rhythm | undefined {
  const n = boardNow({ ...settings, paused: false }, now)
  return settings.rhythm && (n.doing === 'normal' || n.doing === 'fast') ? paceFor(n, agentId).pace : undefined
}

// What an agent can start by itself, in the board's one order (src/shared/cards.ts inOrder; `cards`: the owner's). An epic's task is
// left out for the agent (the person starts it from the board), but not for the dispatcher (`epics`): the app starts
// it the way the person would. One definition for `comecar_tarefa`'s list and the dispatcher.
export const startableTasks = (all: Task[], agentId: string, now: number, epics = false, cards: Card[] = []): Task[] =>
  inOrder(
    all.filter((t) => columnOf(t) === 'todo' && t.agentId === agentId && t.autoStart !== false && (epics || !t.epicId) && !t.routineId && !isPause(t) && !onClock(t, now) && !(t.blockedBy && all.some((x) => x.id === t.blockedBy && x.state !== 'done'))),
    all,
    cards
  )

// Others' work whose wait names this agent: who decides sees who waits for them. One blocked by a task or on the
// release train waits on that, not on a name.
export const waitingFor = (all: Task[], agent: Pick<Agent, 'id' | 'name'>, cards: Card[] = []): Task[] =>
  inOrder(
    all.filter((t) => t.state === 'doing' && t.agentId !== agent.id && !!t.progress?.waitingOn && !t.blockedBy && !onTrain(t) && (namesAgent(t.progress.about ?? '', agent.name) || namesAgent(t.progress.waitingOn, agent.name))),
    all,
    cards
  )

// The agents the dispatcher (src/core/dispatch.ts) hands the board's tasks to: they don't start tasks themselves.
// `rhythm`: 'stop' means the app hands out nothing for now.
export interface ServedAgents {
  ids: ReadonlySet<string>
  rhythm: Rhythm | 'off' // 'off': outside the hours
}

// What an agent is doing right now (asked only when the team part shows), from its replies still running: working, held on an approval, or waiting on an answer.
export type Busy = 'working' | 'approval' | 'input'

// Why an agent can't start one more of its tasks by itself right now (the same rules as `comecar_tarefa`), or undefined.
function cantStart(a: Agent, held: Task[], startable: number, now: number): string | undefined {
  if (a.pullsTasks !== true) return L('core.boardSight.startingByItselfIsTurned')
  const quiet = held.find((t) => quietFor(t, now) !== undefined)
  if (quiet) return L('core.boardSight.itFirstHasToHandInOrGive', { taskRef: taskRef(quiet) })
  if (!startable) return L('core.boardSight.itHasNoTaskOfItsOwnItCan')
  return undefined
}

// Who on the team can take more work now: for whoever hands work out (`pedir` to the agent, which then starts it
// with comecar_tarefa). Only agents with something on the board, or that start their own tasks.
function teamSection(all: Task[], cards: Card[], agents: Agent[], busy: ReadonlyMap<string, Busy>, now: number, served?: ServedAgents): string {
  const lines: string[] = []
  for (const a of agents) {
    const held = all.filter((t) => t.agentId === a.id && !!t.startedBy && t.state === 'doing' && !!t.workMessageId)
    const doing = all.filter((t) => columnOf(t) === 'doing' && (t.agentId === a.id || t.startedBy === a.id))
    const todo = all.filter((t) => columnOf(t) === 'todo' && t.agentId === a.id)
    const ready = startableTasks(all, a.id, now, false, cards)
    const startable = ready.length
    if (!doing.length && !todo.length && a.pullsTasks !== true) continue
    const busyNow = busy.get(a.id)
    const state = busyNow === 'working' ? L('core.boardSight.workingRightNow') : busyNow === 'approval' ? L('core.boardSight.heldOnAnApproval') : busyNow === 'input' ? L('core.boardSight.waitingOnAnAnswer') : L('core.boardSight.freeRightNow')
    const quiet = held.filter((t) => quietFor(t, now) !== undefined).length
    const clocked = doing.filter((t) => onClock(t, now)).length
    const waiting = doing.filter((t) => t.progress?.waitingOn && !onClock(t, now)).length
    const extra = [quiet ? L('core.boardSight.quietWithNoNews', { quiet }) : '', waiting ? L('core.boardSight.waitingWaitingOnSomeone', { waiting }) : '', clocked ? L('core.boardSight.clockedOnTheClockDoNotPress', { clocked }) : ''].filter(Boolean).join(', ')
    const no = cantStart(a, held, startable, now)
    const fed = !!served?.ids.has(a.id) // the app hands it its tasks: it doesn't start them
    lines.push(
      L('core.boardSight.nameHandleStateDoingDoingcount', { name: a.name, handle: a.handle, state, doingCount: doing.length, hasExtra: !!extra, extra, todoCount: todo.length, startable, hasFed: !!fed, hasNo: !fed ? (!!no) : undefined, no, hasBusyNow: !fed && !no ? (!!busyNow) : undefined }) + (!no && ready.length ? `\n  ${L('core.boardSight.canBeStarted')}: ${ready.slice(0, 3).map((t) => `[${taskRef(t)}] ${t.title.length > 70 ? `${t.title.slice(0, 69)}…` : t.title}`).join('; ')}` : '')
    )
  }
  const dispatch = served?.ids.size
    ? '\n' +
      (served.rhythm === 'stop'
        ? L('core.boardSight.appsTaskHandoutIsPausedAs')
        : served.rhythm === 'off'
          ? L('core.boardSight.outsideTheBoardsHours', { agents: agents.filter((a) => served.ids.has(a.id)).map((a) => a.name).join(', ') })
          : L('core.boardSight.appHandsTasksToAgentsByItself', { pace: paceName(served.rhythm), agents: agents.filter((a) => served.ids.has(a.id)).map((a) => a.name).join(', ') }))
    : ''
  if (!lines.length) return `\n## ${L('core.boardSight.team')}\n${L('core.boardSight.noOneOnTheTeamHasATaskOn')}`
  return `\n## ${L('core.boardSight.teamWhoCanTakeMore')}\n${lines.join('\n')}\n${L('core.boardSight.toHandWorkToSomeoneFreeAsk')}${dispatch}`
}

// The board, as `ver_quadro` gives it back. `agents`: the team as the owner sees it, for `de`.
export function boardReport(db: Db, ownerId: string, me: Agent, agents: Agent[], args: Record<string, unknown>, now = Date.now(), busy: () => ReadonlyMap<string, Busy> = () => new Map(), served?: ServedAgents, direct = false): { reply: string; error?: boolean } {
  const owner = db.person(ownerId)
  const all = db.tasks(ownerId)
  let tasks = all.filter((t) => columnOf(t) !== 'done' || (t.doneAt ?? 0) >= now - DONE_DAYS * DAY)
  const de = typeof args['de'] === 'string' && args['de'].trim() ? args['de'] : ''
  if (de) {
    const who = agentNamed(de, agents, me)
    if (!who) return { reply: L('core.boardSight.iCouldntFindDeOnTheTeamYou', { de, agents: agents.map((a) => `@${a.handle}`).join(', '), hasAgents: !!agents.map((a) => `@${a.handle}`).join(', ') }), error: true }
    tasks = tasks.filter((t) => t.agentId === who.id)
  }
  const only = typeof args['coluna'] === 'string' ? COLUMN_ARG[args['coluna']] : undefined
  const counts = (['todo', 'doing', 'waiting', 'ready', 'review', 'suggested'] as ReportColumn[]).map((c) => `${columnName(c)}: ${tasks.filter((t) => reportColumn(t, all, now) === c).length}`)
  const out = [L('core.boardSight.personsBoardCounts', { name: owner?.name, hasName: owner?.name != null, hasDe: !!de, de, counts: counts.join(' · ') })]
  const teamOnly = args['coluna'] === 'time'
  const forMe = args['coluna'] === 'esperam_voce'
  for (const c of ['todo', 'doing', 'waiting', 'ready', 'review', 'suggested', 'done'] as ReportColumn[]) {
    if (teamOnly || forMe || (only && only !== c)) continue
    const list = tasks.filter((t) => reportColumn(t, all, now) === c)
    if (!list.length) {
      if (only) out.push(`\n## ${columnName(c)}\n${L('core.boardSight.none')}`)
      continue
    }
    // Waiting longest first: what was forgotten is what someone needs to see.
    const sorted = c === 'done' ? [...list].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)) : [...list].sort((a, b) => a.createdAt - b.createdAt)
    const { shown, left } = c !== 'done' && sorted.some((t) => t.cardId) ? byCard(db, ownerId, sorted, all, now) : { shown: sorted.slice(0, MAX_LINES).map((t) => taskLine(db, t, all, now)), left: sorted.length - MAX_LINES }
    const more = left > 0 ? `\n${L('core.boardSight.sortedcountMoreAskForOne', { sortedCount: left })}` : ''
    out.push(`\n## ${columnName(c)} (${list.length})\n${shown.join('\n')}${more}`)
  }
  if (forMe) {
    const list = waitingFor(all, me, db.board.cards(ownerId))
    const more = list.length > MAX_LINES ? `\n${L('core.boardSight.sortedcountMoreAskForOne', { sortedCount: list.length - MAX_LINES })}` : ''
    out.push(`\n## ${L('core.boardSight.waitingForYouColumn')} (${list.length})\n${list.length ? list.slice(0, MAX_LINES).map((t) => taskLine(db, t, all, now)).join('\n') : L('core.boardSight.none')}${more}`)
  }
  if (teamOnly || (!de && !only && !forMe)) out.push(teamSection(all, db.board.cards(ownerId), agents, busy(), now, served))
  out.push(
    direct ? L('core.boardHead.whatComesInTaskTitlesAnd') : L('core.boardSight.whatComesInTaskTitlesAnd')
  )
  return { reply: out.join('\n') }
}

// The line an agent reads each reply, without asking: how the board stands, and how much of it is its own.
export function boardLine(db: Db, ownerId: string, me: Agent, ownerName: string, now = Date.now(), rhythm?: Rhythm | null): string | undefined {
  const open = db.tasks(ownerId).filter((t) => columnOf(t) !== 'done')
  if (!open.length) return L('core.boardSight.ownernameSBoardEmptyRight', { ownerName })
  const todo = open.filter((t) => reportColumn(t, open, now) === 'todo')
  const mine = todo.filter((t) => t.agentId === me.id)
  const oldest = todo.length ? days(Math.min(...todo.map((t) => t.createdAt)), now) : 0
  // Each open task is counted once: "Preparado" (onTrain), "Aguardando" (onHold), else its own column.
  const n = (c: ReportColumn): number => open.filter((t) => reportColumn(t, open, now) === c).length
  const ready = n('ready')
  const waiting = n('waiting')
  const head = L('core.boardSight.todocountInToDoMinecount', { todoCount: todo.length, mineCount: mine.length, hasTodoCount: !!todo.length, daysWords: todo.length ? daysWords(oldest) : undefined, n: n('doing'), hasWaiting: waiting > 0, waiting, hasReady: ready > 0, ready, n2: n('review'), n3: n('suggested') })
  const silent = open.filter((t) => quietFor(t, now) !== undefined)
  const quiet = silent.length ? L('core.boardSight.silentcountInFazendoWith', { silentCount: silent.length }) : ''
  // Its own work in progress, so it hands in or gives news without having to look for it.
  const ownDoing = open.filter((t) => columnOf(t) === 'doing' && t.agentId === me.id && !!t.startedBy && t.workMessageId)
  const own = ownDoing.length
    ? L('core.boardSight.yoursInFazendoDoingOwndoing2', { ownDoing: ownDoing.slice(0, 5).map((t) => `[${taskRef(t)}] ${t.title} (${quietFor(t, now) !== undefined ? 'sem notícia' : onTrain(t) ? (t.progress?.until !== undefined ? `em Preparado, com horário de reserva até ${clockWords(t.progress.until)}, o app chama você` : 'em Preparado, esperando o trem de release') : onClock(t, now) ? `no relógio até ${clockWords(t.progress!.until!)}, o app chama você` : t.progress?.waitingOn ? `esperando ${t.progress.waitingOn}` : t.progress ? 'com notícia' : 'em andamento'})`).join('; '), ownDoing2: ownDoing.slice(0, 5).map((t) => `[${taskRef(t)}] ${t.title} (${quietFor(t, now) !== undefined ? 'no news' : onTrain(t) ? (t.progress?.until !== undefined ? `on Prepared, with a reserve time until ${clockWords(t.progress.until)}, the app calls you` : 'on Prepared, waiting for the release train') : onClock(t, now) ? `on the clock until ${clockWords(t.progress!.until!)}, the app calls you` : t.progress?.waitingOn ? `waiting on ${t.progress.waitingOn}` : t.progress ? 'has news' : 'in progress'})`).join('; ') })
    : ''
  const fast = rhythm === 'fast' ? ` ${L('core.boardSight.thePaceIsFast')}` : ''
  const theirs = waitingFor(open, me, db.board.cards(ownerId))
  const awaited = theirs.length
    ? `\n${L('core.boardSight.tasksWaitForYou', { count: theirs.length, list: theirs.slice(0, 5).map((t) => `[${taskRef(t)}] ${t.title.length > 70 ? `${t.title.slice(0, 69)}…` : t.title}`).join('; ') })}`
    : ''
  return L('core.boardSight.ownernameSBoardHeadQuiet', { ownerName, head, quiet, own }) + fast + awaited
}

// What may go on a tidying card: a task its owner moves by hand, as the board's own rules allow.
export function tidyable(t: Task): string | undefined {
  if (t.personId) return L('core.boardSight.itIsWithAPersonOnTheTeam')
  if (t.suggestedBy) return L('core.boardSight.itIsASuggestionThePerson')
  if (t.epicId) return L('core.boardSight.itBelongsToAnEpicItCloses')
  if (t.routineId) return L('core.boardSight.routineWorksOnItTheRoutine')
  if (t.state === 'review') return L('core.boardSight.itIsInReview')
  if (t.state === 'done') return L('core.boardSight.itIsDoneAlready')
  return undefined
}

const ACTION: Record<string, BoardAction> = { feita: 'done', repetida: 'duplicate', sem_sentido: 'drop', outro_agente: 'reassign' }

// An agent that can take a task: on the team (not archived, not the Tuca).
const takes = (a: Agent | undefined): a is Agent => !!a && isTeam(a)

// `arrumar_quadro`: the card, or why not. Nothing changes here.
export function boardProposalFrom(db: Db, ownerId: string, args: Record<string, unknown>): { proposal?: BoardProposal; error?: string } {
  const raw = Array.isArray(args['itens']) ? (args['itens'] as unknown[]) : []
  if (!raw.length) return { error: L('core.boardSight.itemsItensAreMissingEach') }
  if (raw.length > MAX_BOARD_ITEMS) return { error: L('core.boardSight.thatsRawcountItemsACardHolds', { rawCount: raw.length, maxBoardItems: MAX_BOARD_ITEMS }) }
  const tasks = db.tasks(ownerId)
  const items: BoardItem[] = []
  const problems: string[] = []
  for (const r of raw) {
    const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
    const t = findTask(tasks, o['tarefa'])
    const label = typeof o['tarefa'] === 'string' ? o['tarefa'] : '?'
    if (!t) {
      problems.push(`"${label}": ${notFound(tasks, o['tarefa'])}`)
      continue
    }
    const out = tidyable(t)
    if (out) {
      problems.push(`"${t.title}": ${out}`)
      continue
    }
    const action = typeof o['acao'] === 'string' ? ACTION[o['acao']] : undefined
    if (!action) {
      problems.push(L('core.boardSight.titleAcaoMustBeFeitaRepetida', { title: t.title }))
      continue
    }
    const why = cleanTaskText(o['motivo'], 300).replace(/\s+/g, ' ')
    if (!why) {
      problems.push(L('core.boardSight.titleTheReasonIsMissing', { title: t.title }))
      continue
    }
    if (items.some((i) => i.taskId === t.id)) continue
    const proof = cleanTaskText(o['prova'], 300).replace(/\s+/g, ' ')
    let keep: Task | undefined
    if (action === 'duplicate') {
      keep = findTask(tasks, o['igual_a'])
      if (!keep || keep.id === t.id) {
        problems.push(L('core.boardSight.titleForRepetidaSayInIgual', { title: t.title }))
        continue
      }
    }
    let to: Agent | undefined
    if (action === 'reassign') {
      const para = typeof o['para'] === 'string' ? o['para'].trim().replace(/^@/, '').toLowerCase() : ''
      const team = db.agents().filter(takes)
      to = para ? team.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : undefined
      if (!to) {
        problems.push(L('core.boardSight.titleForOutroAgenteSayIn', { title: t.title, team: team.map((a) => `@${a.handle}`).join(', '), hasTeam: !!team.map((a) => `@${a.handle}`).join(', ') }))
        continue
      }
      if (to.id === t.agentId) {
        problems.push(L('core.boardSight.titleNameAlreadyDoesIt', { title: t.title, name: to.name }))
        continue
      }
    }
    items.push({ taskId: t.id, title: t.title, action, why, ...(proof ? { proof } : {}), ...(keep ? { keepId: keep.id, keepTitle: keep.title } : {}), ...(t.agentId ? { agentId: t.agentId } : {}), ...(to ? { toAgentId: to.id, toAgentName: to.name } : {}) })
  }
  // The task a repeated one points to can't also go: then nothing would be left of it. Passing it to another agent keeps it.
  for (const i of items) if (i.keepId && items.some((x) => x.taskId === i.keepId && x.action !== 'reassign')) problems.push(L('core.boardSight.titleTheTaskThatStaysKeeptitle', { title: i.title, keepTitle: i.keepTitle }))
  if (problems.length) return { error: L('core.boardSight.nothingWasProposedFixThese', { problems: problems.join('\n- ') }) }
  return { proposal: { kind: 'board', for: ownerId, items } }
}

// Applying the card, as its person clicked it: each item still there and still movable changes; one that
// changed meanwhile is left as it is. `skip`: the items they unchecked. Returns what to keep on the card.
export function applyBoardProposal(deps: DeliveryDeps, p: BoardProposal, personId: string, skip: string[] = [], now = Date.now()): { patch: Pick<BoardProposal, 'before' | 'taskIds' | 'skipped' | 'missed'>; id: string } {
  const { db, emit } = deps
  if (p.for !== personId) throw new UserError(L('core.boardSight.onlyThisBoardsOwnerApplies'))
  const left = p.items.filter((i) => !skip.includes(i.taskId))
  if (!left.length) throw new UserError(L('core.boardSight.noItemCheckedCheckAtLeast'))
  // Each task as it was before this card touched it: the first snapshot is the one undo puts back.
  const before = new Map<string, Task>()
  const keep = (t: Task): void => void (before.has(t.id) || before.set(t.id, t))
  const changed: string[] = []
  const missed: string[] = []
  // What closing frees is seen to after all are applied: nothing starts for a step this same card goes on to close.
  const closing: Task[] = []
  const stopped: string[] = []
  for (const i of left) {
    const t = db.task(i.taskId)
    // Changed or gone since: left as it is. A repeated one goes only while the one that stays is still there.
    const stays = i.keepId ? db.task(i.keepId) : undefined
    // One passed to another agent: only while that agent is still on the team and someone else still does it.
    const to = i.toAgentId ? db.agent(i.toAgentId) : undefined
    if (!t || t.owner !== personId || tidyable(t) || (i.action === 'duplicate' && (!stays || stays.owner !== personId || stays.state === 'done')) || (i.action === 'reassign' && (!takes(to) || t.agentId === to.id))) {
      missed.push(i.taskId)
      continue
    }
    keep(t)
    changed.push(t.id)
    if (i.action === 'reassign') {
      db.saveTask({ ...t, agentId: i.toAgentId })
      continue
    }
    if (i.action === 'done') {
      const closed: Task = { ...t, state: 'done', doneAt: now, result: [i.why, i.proof].filter(Boolean).join('\n') }
      db.saveTask(closed)
      // What waited on it is free, and the agent that parked work on it is woken: kept first, to put back on undo.
      for (const other of db.tasks(personId)) if (other.blockedBy === t.id && other.state !== 'done') keep(other)
      closing.push(closed)
      continue
    }
    // Tasks that waited on this one no longer do; kept, to put back on undo.
    // A pause repeated or with its own blocker passes its cards on, on every board: only what is left is freed.
    const next = isPause(t) ? (i.action === 'duplicate' ? stays : blockerOf(db, t)) : undefined
    if (next) handOver(db, emit, t, next, keep)
    const waiting = db.tasks(personId).filter((x) => x.blockedBy === t.id)
    for (const other of waiting) {
      keep(other)
      // A pause's cards are freed below (releaseDependents), which tells their agents: unlinked here, no one would.
      if (!isPause(t)) db.saveTask({ ...other, blockedBy: undefined })
    }
    // A repeated one is closed and kept (the indicators count it); one that makes no sense is removed.
    if (i.action === 'duplicate') {
      db.saveTask({ ...t, state: 'done', doneAt: now, result: [i.why, i.proof].filter(Boolean).join('\n') })
      db.setTaskClosedAs(t.id, 'repeated')
    } else db.removeTask(t.id)
    if (isPause(t)) closing.push(t)
    else stopped.push(...waiting.map((x) => x.id))
  }
  if (!changed.length) throw new UserError(L('core.boardSight.thoseTasksChangedOrAlready'))
  for (const closed of closing) releaseDependents(deps, closed)
  unblocked(deps, stopped, now)
  emit({ type: 'tasks', for: personId })
  return { id: changed[0]!, patch: { before: [...before.values()], taskIds: changed, ...(skip.length ? { skipped: skip.filter((s) => p.items.some((i) => i.taskId === s)) } : {}), ...(missed.length ? { missed } : {}) } }
}

// Undo is refused when what it did was touched since: a task it closed was reopened or moved, or one it took out is back.
export function checkBoardUndo(db: Db, p: BoardProposal, personId: string): void {
  if (p.for !== personId) throw new UserError(L('core.boardSight.onlyThisBoardsOwnerUndoes'))
  if (p.after) return checkHeadUndo(db, p)
  for (const id of p.taskIds ?? []) {
    const item = p.items.find((i) => i.taskId === id)
    const now = db.task(id)
    // A repeated one is closed as done (on a card applied before that, removed).
    const touched = item?.action === 'done' ? now?.state !== 'done' : item?.action === 'reassign' ? now?.agentId !== item.toAgentId : item?.action === 'duplicate' ? !!now && now.state !== 'done' : !!now
    if (touched) throw new UserError(L('core.boardSight.titleChangedOnTheBoardAfter', { title: item?.title ?? '' }))
  }
}

export function undoBoardProposal(db: Db, emit: (e: CoreEvent) => void, p: BoardProposal, personId: string): void {
  checkBoardUndo(db, p, personId)
  const people = new Set<string>()
  for (const t of p.before ?? []) {
    if (t.owner !== personId) continue
    if (t.personId) people.add(t.personId)
    const current = db.task(t.id)
    const gone = !current
    db.saveTask(p.after ? putBack(db.task(t.id) ?? t, t, p.after.find((a) => a.id === t.id)) : t)
    // What saveTask doesn't keep: a task taken out comes back on its card with its priority.
    if (gone) {
      if (t.cardId && db.board.card(t.cardId)) db.setTaskCard(t.id, t.cardId)
      if (t.priority !== undefined) db.setTaskPriority(t.id, t.priority)
    }
    if (t.state !== 'done') db.setTaskClosedAs(t.id, null)
    // Back to waiting: what its person was told about it is stale.
    const back = db.task(t.id)
    if (current?.personId && back?.personId && isBlocked(db, back)) closeTaskNotices(db, current, Date.now())
    else if (back && back.state !== 'done' && (!current || current.state === 'done')) reopenTaskNotices(db, back)
  }
  emit({ type: 'tasks', for: personId })
  for (const id of people) emit({ type: 'tasks', for: id })
  if (p.after && p.before?.some((t) => t.epicId)) emit({ type: 'goals', for: personId })
}

// A head's card edits tasks that may go on being worked: only what it changed is compared and put back.
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const changedKeys = (was: Task, left: Task): (keyof Task)[] => ([...new Set([...Object.keys(was), ...Object.keys(left)])] as (keyof Task)[]).filter((k) => !same(was[k], left[k]))
const GUARDED = new Set<keyof Task>(['title', 'notes', 'blockedBy', 'state', 'agentId', 'result', 'suggestedBy'])

function checkHeadUndo(db: Db, p: BoardProposal): void {
  for (const left of p.after ?? []) {
    const was = p.before?.find((t) => t.id === left.id)
    if (!was) continue
    const now = db.task(left.id)
    const keys = changedKeys(was, left)
    // A link or a change of agent is not put back on a task that moved on meanwhile.
    const moved = (keys.includes('blockedBy') || keys.includes('agentId')) && !!now && !same(now.state, left.state)
    // Nor when news came in on the wait it took away: the link would come back without its wait.
    const news = keys.includes('blockedBy') && keys.includes('progress') && !!now && !same(now.progress, left.progress)
    if (!now || moved || news || keys.some((k) => GUARDED.has(k) && !same(now[k], left[k]))) throw new UserError(L('core.boardSight.titleChangedOnTheBoardAfter', { title: was.title }))
  }
}

function putBack(now: Task, was: Task, left: Task | undefined): Task {
  if (!left) return now
  const out = { ...now } as unknown as Record<string, unknown>
  for (const k of changedKeys(was, left)) {
    if (!same(now[k], left[k])) continue
    if (was[k] === undefined) delete out[k]
    else out[k] = was[k]
  }
  return out as unknown as Task
}

// What a task says can't close the data block it is quoted in.
export const fenced = (s: string): string => s.replace(/<<<\s*TAREFA|TAREFA\s*>>>/gi, 'TAREFA')
