// The board (Quadro): tasks, in six columns — A fazer (my to-dos), Fazendo (what agents are doing, and what
// I do myself or a routine works on until it's done), Aguardando (only waiting for a time or another task: BoardTrain.tsx),
// Preparado (merged, waiting for the release train: BoardTrain.tsx),
// Precisa de você, Feito (today) — with what got stuck
// and what agents suggest above them and the team's rings on top. Routines have no cards: they live in Rotinas.
// A card opens at the side with everything about it: the decision first, the result, the parts it was split
// into, each step, and the conversation, where one more word goes.
// The agents' cards are read off the conversations (../board.ts); only the person's tasks are kept for the board.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { L, locale } from '../../../shared/lang'
import { CONNECT_ACCOUNT, MAX_TASK_TITLE, type Approval, type Inbox, type Person, type Task, type TaskInput } from '../../../shared/types'
import type { Epic } from '../../../shared/goals'
import { bossOf, headsOf, sectorName, sectorOf } from '../../../shared/org'
import { canContinue } from '../../../shared/run-progress'
import { boardCards, costOf, dayStart, liveStep, stepsOf, storyOf, taskKind, tasksOf, withoutRoutines, workingSince, type BoardCard, type TaskKind, type BoardTask, type CrewMember } from '../board'
import { call } from '../rpc'
import { amAdmin, answerDecision, initials, cancelQuestion, continueRun, isTeam, loadGoals, loadTasks, navigate, openThread, personName, retryRun, sendMessage, stopRun, submitDecisions, teamMode, toast, useStore, useWholeSteps, type Agent, type Conversation } from '../store'
import { ApprovalCard, QuestionCard, ReplyText, StepsLoading } from './Conversation'
import { Check, DoneTaskCard, Face, OwnCard, StandingCard, TaskPanel } from './BoardTasks'
import { ArtifactCard } from './Panel'
import { BoardSide, SideToggle, useBoardSide } from './BoardSide'
import { moveMine, passesWho, PersonCard, PersonPanel, whoOf, WhoFilterBar, type WhoFilter } from './PersonTask'
import { foldText, resolveWho, whoHits, whoToken, WhoAvatar, WhoPicker, type Who } from './WhoPicker'
import { ago, AgentAvatar, MeAvatar, tokens as tokenWords } from './ui'
import { DelegationActions } from './DelegationActions'
import { DocBoardLine } from './docs/DocBoardLine'
import { BoardSeg } from './epics/BoardSeg'
import { DeliveryPanel } from './epics/DeliveryPanel'
import { AcceptedCard, EpicExtras, EpicTag, ReviewCard, UnfinishedCard, WorkExtras } from './epics/EpicCards'
import { ClockLine } from './epics/WorkStatus'
import { QueuedCount, RhythmControl, RhythmPanel, useDispatch, useQueueOpen } from './epics/BoardRhythm'
import { onClock, onHold, onTrain, queuedForReviewer, returnedWork, startsLater } from '../../../shared/board-work'
import { HoldCol, releaseHolds, useSettledLive, type HoldItem } from './boardHold'
import { HoldGlyph, ScrollHints, TrainCard, TrainGlyph, TrainStrip } from './BoardTrain'
import { EpicHeader } from './epics/EpicHeader'
import { EpicPanel } from './epics/EpicPanel'
import { EpicsPage } from './epics/EpicsPage'
import { askState, blockerOf, doneTime, epicBoard, justStarted, notesOf } from './epics/epics'

type Col = 'todo' | 'doing' | 'waiting' | 'ready' | 'you' | 'done'
type Group = 'none' | 'agent' | 'sector'
const COLS: { id: Col; name: () => string; hint?: () => string }[] = [
  { id: 'todo', name: () => L('ui.board.toDo') },
  { id: 'doing', name: () => L('ui.board.doing'), hint: () => L('ui.board.runsOnItsOwn') },
  { id: 'waiting', name: () => L('ui.board.waiting'), hint: () => L('ui.board.comesBackOnItsOwnAtTheSet') },
  { id: 'ready', name: () => L('ui.board.prepared'), hint: () => L('ui.board.mergedWaitingForTheTrain') },
  { id: 'you', name: () => L('ui.board.review') },
  { id: 'done', name: () => L('ui.board.done'), hint: () => L('ui.board.today') }
]
const RETRYABLE = new Set(['failed', 'stopped', 'interrupted', 'limit_reached'])
const NO_TASKS: Task[] = []

// ---------- small pieces ----------

function Glyph({ col }: { col: Col }): ReactNode {
  if (col === 'waiting') return <HoldGlyph />
  if (col === 'ready') return <TrainGlyph />
  if (col === 'todo') return <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--text-3)" strokeWidth="1.6" strokeDasharray="2.4 2.4" /></svg>
  if (col === 'doing') return <svg className="bd-glyph doing" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--bd-line2)" strokeWidth="1.8" /><path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" /></svg>
  if (col === 'you') return <svg className="bd-glyph wait" viewBox="0 0 16 16" aria-hidden="true"><circle className="p" cx="8" cy="8" r="6" fill="var(--warn)" /><circle cx="8" cy="8" r="4" fill="var(--warn)" /></svg>
  return <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--ok)" /><path d="M5 8.2l2 2 4-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
}
const Hourglass = (): ReactNode => <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2h7M4.5 14h7M5 2c0 3 3 4 3 6s-3 3-3 6M11 2c0 3-3 4-3 6s3 3 3 6" fill="none" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" /></svg>
const Typing = (): ReactNode => <span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>
const Send = (): ReactNode => <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
const Search = (): ReactNode => <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M16 16l4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>

// "4:07" since `at`, ticking by itself (only this span redraws each second).
function Since({ at }: { at: number }): ReactNode {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return <>{s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</>
}

const span = (ms: number): string => {
  const m = Math.round(ms / 60_000)
  if (m < 1) return `${Math.max(1, Math.round(ms / 1000))} s`
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}
const names = (list: string[]): string => (list.length > 1 ? `${list.slice(0, -1).join(', ')} ${L('ui.board.and')} ${list.at(-1)}` : (list[0] ?? ''))
const firstLine = (text: string): string => text.split('\n').map((l) => l.replace(/[*_`#>]+/g, '').trim()).find(Boolean) ?? ''
const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

function Where({ conv }: { conv: Conversation | undefined }): ReactNode {
  if (!conv) return null
  return <span className="where">{conv.kind === 'channel' ? `#${conv.name}` : 'DM'}</span>
}

// ---------- the page ----------

interface Ctx {
  agents: Map<string, Agent>
  convs: Map<string, Conversation>
  cards: Map<string, BoardCard>
  tasks: Map<string, BoardTask>
  inbox: ReturnType<typeof useInbox>
}
const useInbox = (): { approvals: Map<string, Approval>; questions: Map<string, Inbox['questions'][number]> } => {
  const inbox = useStore((s) => s.inbox)
  const all = useStore((s) => s.approvals)
  return useMemo(() => ({ approvals: new Map([...all, ...inbox.approvals].map((a) => [a.id, a])), questions: new Map(inbox.questions.map((q) => [q.id, q])) }), [inbox, all])
}

// The board: its tasks, or (the Épicos tab) the goals and epics, or one epic's page, which is the same
// columns narrowed to that epic with its briefing and progress above them (components/epics).
export function BoardPage(): ReactNode {
  const view = useStore((s) => s.view)
  const goals = useStore((s) => s.goals)
  const tab = view?.kind === 'board' ? view.tab : undefined
  const epicId = view?.kind === 'board' ? view.epic : undefined
  const epic = epicId ? goals?.epics.find((e) => e.id === epicId) : undefined
  // An address to an epic that is gone (deleted elsewhere): back to the list, once the goals have loaded.
  useEffect(() => {
    if (epicId && goals && !epic) navigate({ kind: 'board', tab: 'epics' })
  }, [epicId, goals, epic])
  if (tab !== 'epics') return <TasksBoard />
  return epic ? <TasksBoard key={epic.id} epic={epic} /> : <EpicsPage />
}

function TasksBoard({ epic }: { epic?: Epic }): ReactNode {
  const agentsAll = useStore((s) => s.agents)
  const messages = useStore((s) => s.messages)
  const delegations = useStore((s) => s.delegations)
  const inboxRaw = useStore((s) => s.inbox)
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const me = useStore((s) => s.me)
  const former = useStore((s) => s.former)
  const conversations = useStore((s) => s.conversations)
  const routines = useStore((s) => s.routines)
  const ownTasks = useStore((s) => s.tasks) ?? NO_TASKS
  const forMe = useStore((s) => s.forMe)
  // My board's tasks, and what people gave me from theirs: one list, so each shows once, as a card.
  const allTasks = useMemo(() => [...ownTasks, ...(forMe ?? []).filter((t) => t.owner !== you)], [ownTasks, forMe, you])
  const goalsState = useStore((s) => s.goals)
  // An epic's page works on that epic's tasks only.
  const tasks = useMemo(() => (epic ? allTasks.filter((t) => t.epicId === epic.id) : allTasks), [allTasks, epic])
  const inbox = useInbox()
  const [loaded, setLoaded] = useState(false) // the tasks were read since this page opened
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    void loadTasks().finally(() => setLoaded(true))
    void loadGoals()
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 30_000)
    return () => clearInterval(t)
  }, [])

  const team = useMemo(() => agentsAll.filter(isTeam).sort((a, b) => a.name.localeCompare(b.name, locale())), [agentsAll])
  const agents = useMemo(() => new Map(agentsAll.map((a) => [a.id, a])), [agentsAll])
  const convs = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations])
  const cards = useMemo(
    () => boardCards({ you, agents: agentsAll, messages, delegations, inbox: inboxRaw, name: (id) => personName({ you, people, me, former }, id) }, minute * 60_000),
    [you, agentsAll, messages, delegations, inboxRaw, people, me, former, minute]
  )
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  // Epic work: the agent's card stands for its task while it is up; any other time the task stands for the card.
  const eb = useMemo(() => epicBoard(allTasks, byId, minute * 60_000), [allTasks, byId, minute])
  // A task swaps to its live card only after being live for a while (boardHold.ts); until then the task card stays, so a task never blinks between the two.
  const liveSettled = useSettledLive(eb.live)
  const { settled, holdBack } = useMemo(() => {
    const settled = new Set<string>()
    const holdBack = new Set<string>()
    for (const id of eb.live) {
      const cid = eb.cardOf.get(id)
      if (!cid || liveSettled.has(id) || byId.get(cid)?.column !== 'doing') settled.add(id)
      else holdBack.add(cid)
    }
    return { settled, holdBack }
  }, [eb, liveSettled, byId])
  const epicsById = useMemo(() => new Map((goalsState?.epics ?? []).map((e) => [e.id, e])), [goalsState])
  // A live agent card gets its task's extras (only live tasks, so a card maps to one task; see epicBoard).
  const workTask = useMemo(() => new Map<string, Task>(allTasks.flatMap((t): [string, Task][] => { const id = eb.live.has(t.id) ? eb.cardOf.get(t.id) : undefined; return id ? [[id, t]] : [] })), [allTasks, eb])
  // The work messages this window has: without one, a missing card proves nothing about the task.
  const messageIds = useMemo(() => new Set(Object.values(messages).flatMap((l) => l.map((m) => m.id))), [messages])
  const ownCards = useMemo(() => (epic ? new Set(tasks.flatMap((t) => (t.workMessageId ? [`m:${t.workMessageId}`, ...(eb.cardOf.has(t.id) ? [eb.cardOf.get(t.id)!] : [])] : []))) : undefined), [epic, tasks, eb])
  // One task, one card: a request split among agents shows once, in every view.
  const routineById = useMemo(() => new Map(routines.map((r) => [r.id, r])), [routines])
  // The routines that work on a task of mine: the only ones whose runs the board follows.
  const linked = useMemo(() => new Set(allTasks.flatMap((t) => (t.routineId && !t.suggestedBy ? [t.routineId] : []))), [allTasks])
  const { shown: tasksSeen, runs } = useMemo(() => withoutRoutines(tasksOf(cards), linked), [cards, linked])
  // The board is the tasks. A reply to a message (a mention, a chat, agents among themselves) is conversation, not a card:
  // it is not counted in any column, lane, count or the stuck strip. It shows only as a task's work or when it waits on me.
  const taskCards = useMemo(() => new Set(eb.cardOf.values()), [eb])
  const tasksAll = useMemo(() => tasksSeen.filter((c) => !eb.hidden.has(c.id) && (!ownCards || ownCards.has(c.id)) && (c.column === 'you' || c.family.some((k) => taskCards.has(k.id)))), [tasksSeen, eb, ownCards, taskCards])
  const cardsShown = useMemo(() => withoutRoutines(cards, linked).shown.filter((c) => !ownCards || ownCards.has(c.id)), [cards, linked, ownCards])
  // The cards that are a task's work or wait on me; the rest of cardsShown is conversation.
  const workCards = useMemo(() => { const ids = new Set(tasksAll.flatMap((t) => (t.family.some((k) => taskCards.has(k.id)) ? t.family : t.family.filter((k) => k.column === 'you')).map((k) => k.id))); return cardsShown.filter((c) => ids.has(c.id)) }, [tasksAll, cardsShown, taskCards])
  const taskById = useMemo(() => new Map(tasksAll.map((t) => [t.id, t])), [tasksAll])
  const ctx: Ctx = { agents, convs, cards: byId, tasks: taskById, inbox }

  const [group, setGroup] = useState<Group>('none')
  const side = useBoardSide()
  const [allDone, setAllDone] = useState(false)
  const [showTeam, setShowTeam] = useState(false)
  const [showQueue, setShowQueue] = useQueueOpen()
  const dispatch = useDispatch(!epic && team.length > 0)
  // Deliveries the person must decide ("mine") vs the ones with the reviewer agent (or on their way to it).
  const rhythmSettings = useStore((s) => s.settings)
  const teamIds = useMemo(() => new Set(team.map((a) => a.id)), [team])
  const reviewerId = (rhythmSettings.rhythm === 'normal' || rhythmSettings.rhythm === 'fast') && !rhythmSettings.paused && rhythmSettings.rhythmReviewer && team.some((a) => a.id === rhythmSettings.rhythmReviewer) ? rhythmSettings.rhythmReviewer : undefined
  // The reviewer's own deliveries go to its boss (src/core/dispatch.ts, checkerFor), when that boss is on the team.
  const reviewerAgent = team.find((a) => a.id === reviewerId)
  const reviewerBossId = reviewerAgent ? bossOf(team, reviewerAgent)?.id : undefined
  const queued = (t: Task): boolean => queuedForReviewer(t, teamIds, reviewerId) || (!!reviewerBossId && t.agentId === reviewerId && queuedForReviewer(t, teamIds, reviewerBossId))
  const mineReview = (t: Task): boolean => t.reviewStage === 'person' && !queued(t)
  const admin = amAdmin({ people, you })
  const [allStuck, setAllStuck] = useState(false)
  const [only, setOnly] = useState<string | null>(null)
  const [whose, setWhose] = useState<WhoFilter>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null) // a card's id, or "t:<task id>"
  // Arriving from another screen with a task to show (a goal's cause that has one): its panel opens.
  const wanted = useStore((s) => (s.view?.kind === 'board' ? s.view.task : undefined))
  useEffect(() => {
    if (!wanted || !loaded) return
    if (!allTasks.some((t) => t.id === wanted)) return void toast(L('ui.personTask.notHereAnymore'))
    setWhose('all')
    setOnly(null)
    setQ('')
    setOpen(`t:${wanted}`)
    setFocus(`t:${wanted}`)
    const show = (): void => colsRef.current?.querySelector(`[data-card="t:${wanted}"]`)?.scrollIntoView({ block: 'center', inline: 'center' })
    requestAnimationFrame(show)
    const settled = setTimeout(show, 500) // again once what sits above the columns has loaded: it changes their height
    return () => clearTimeout(settled)
    // Only on arrival: the list changing later must not open it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, loaded])
  const [focus, setFocus] = useState<string | null>(null)
  const [pop, setPop] = useState<{ x: number; y: number; kind: 'pick' | 'help'; task?: string } | null>(null)
  const [preview, setPreview] = useState<string[] | null>(null) // the to-dos' order while one is dragged
  const [moved, setMoved] = useState<Record<string, number>>({}) // a to-do's new place, until the list comes back
  const [over, setOver] = useState<string | null>(null) // the column or agent a dragged to-do is over
  const [editEpic, setEditEpic] = useState(false) // the epic's own panel, on its page
  // The task whose delivery panel is open. It stays up until closed, even when the task moves on under it
  // (approved, or sent back), so the task panel can't flash in while the call is still coming back.
  const [delivery, setDelivery] = useState<string | null>(null)
  const epicGoal = epic ? goalsState?.goals.find((g) => g.id === epic.goalId) : undefined
  const root = useRef<HTMLDivElement>(null)
  const colsRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => setMoved({}), [tasks])
  const sortedTasks = useMemo(() => {
    const list = tasks.map((t) => (t.id in moved ? { ...t, position: moved[t.id]! } : t)).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    return preview ? preview.map((id) => list.find((t) => t.id === id)!).filter(Boolean) : list
  }, [tasks, moved, preview])
  const now = minute * 60_000

  // Fresh in Feito: the check draws itself once.
  const lastCol = useRef(new Map<string, string>())
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set<string>()
    for (const c of cards) {
      const was = lastCol.current.get(c.id)
      if (c.column === 'done' && was && was !== 'done') now.add(c.id)
    }
    lastCol.current = new Map(cards.map((c) => [c.id, c.column]))
    if (!now.size) return
    setFresh(now)
    const t = setTimeout(() => setFresh(new Set()), 1600)
    return () => clearTimeout(t)
  }, [cards])

  // ---------- what shows ----------
  const matches = (title: string, agentId?: string): boolean => (!only || agentId === only) && (!q || fold(`${title} ${agentId ? (agents.get(agentId)?.name ?? '') : ''}`).includes(fold(q)))
  // A task matches by its title or by anyone on it.
  const visible = (c: BoardTask): boolean => (whose === 'all' || whose === 'agents') && cardHas(c)
  const cardHas = (c: BoardTask): boolean => matches(c.title, c.agentId) || (!!only && c.crew.some((m) => m.agentId === only) && matches(c.title))
  const shownCards = tasksAll.filter((c) => c.column !== 'stuck' && !holdBack.has(c.id) && visible(c))
  // My tasks by what they are; done ones show for today only.
  // A person's task is a card like any other (the "Para você" panel only points at it), found by the person's name too.
  const shownTasks = sortedTasks.filter((t) => passesWho(t, whose, you) && matches(`${t.title} ${t.notes ?? ''} ${t.personId ? personName({ you, people, me, former }, t.personId) : ''}`, t.suggestedBy ?? t.agentId))
  // Suggestions are not narrowed by the search box: the panel's list and its badge always agree.
  const suggested = sortedTasks.filter((t) => t.suggestedBy && !(you && t.personId === you))
  const taskOf = (kind: TaskKind): Task[] => shownTasks.filter((t) => taskKind(t) === kind && (kind !== 'done' || epic || doneTime(t) >= dayStart(now)))
  // Epic work: every handed-in task goes to Revisão (mine on top, the ones with the reviewer below);
  // a started task shows itself only when its agent's card isn't up.
  const reviews = taskOf('review')
  // A task whose card is live stays in Fazendo: someone is on it (epicBoard), even before the card takes its place.
  const held = (t: Task): boolean => !eb.live.has(t.id) && onHold(t, now)
  const prepared = (t: Task): boolean => !eb.live.has(t.id) && onTrain(t)
  const taskCol: Record<Col, Task[]> = {
    todo: taskOf('todo').filter((t) => !startsLater(t, allTasks, now)),
    doing: [...taskOf('own'), ...taskOf('repeated'), ...taskOf('working').filter((t) => !settled.has(t.id) && !prepared(t) && !held(t))],
    // Work no one is on for a while (src/shared/board-work.ts onHold), and what can't start yet (startsLater).
    waiting: [...taskOf('working').filter((t) => !settled.has(t.id) && held(t)), ...taskOf('todo').filter((t) => startsLater(t, allTasks, now))].sort((a, b) => (a.progress?.until ?? Infinity) - (b.progress?.until ?? Infinity)),
    // Merged work that only waits for the release train: its own column, the agent is called when the train leaves.
    ready: taskOf('working').filter((t) => !settled.has(t.id) && prepared(t)),
    you: reviews,
    done: taskOf('done').sort((a, b) => doneTime(b) - doneTime(a))
  }
  const openTasks = [...taskCol.todo, ...taskCol.doing, ...taskCol.waiting, ...taskCol.ready, ...taskCol.you]
  // What each choice of the filter would show, whatever is picked now.
  const isOpen = (t: Task): boolean => !t.suggestedBy && t.state !== 'done' && !settled.has(t.id)
  const openCards = tasksAll.filter((c) => c.column !== 'stuck' && c.column !== 'done' && !holdBack.has(c.id)).length
  // The same open tasks the chips count (WhoFilterBar), so they add up to "Todos".
  const openList = allTasks.filter(isOpen)
  const whoCounts = { all: openList.length + openCards, agents: openList.filter((t) => whoOf(t, you) === 'agents').length + openCards }
  const stuck = workCards.filter((c) => c.column === 'stuck' && matches(c.title, c.agentId))

  type Lane = { key: string; label?: ReactNode; has: (agentId: string | undefined) => boolean }
  // Who a task is with, as a lane reads it: a person ("p:<id>") or an agent.
  const holder = (t: Task): string | undefined => (t.personId ? `p:${t.personId}` : t.agentId)
  const lanes: Lane[] = useMemo(() => {
    const isPerson = (id: string | undefined): boolean => !!id?.startsWith('p:')
    if (group === 'agent') return [...team.map((a) => ({ key: a.id, label: <><Face agent={a} size={28} />{a.name}<small>{a.role}</small></>, has: (id: string | undefined) => id === a.id })), ...[...new Set(allTasks.flatMap((t) => (t.personId ? [t.personId] : [])))].map((id) => ({ key: `p:${id}`, label: <>{id === you ? L('ui.personTask.withYou') : personName({ you, people, me, former }, id)}</>, has: (x: string | undefined) => x === `p:${id}` })), { key: '_', label: <><Face agent={undefined} size={28} />{L('ui.board.noAgent')}</>, has: (id: string | undefined) => !isPerson(id) && (!id || !team.some((a) => a.id === id)) }]
    if (group === 'sector') {
      const heads = headsOf(team)
      const head = (id: string | undefined): string | undefined => (id ? sectorOf(team, id)?.id : undefined)
      return [...heads.map((h) => ({ key: h.id, label: <>{sectorName(h, L('ui.board.sectorOf'))}</>, has: (id: string | undefined) => head(id) === h.id })), { key: 'p', label: <>{L('ui.personTask.people')}</>, has: isPerson }, { key: '_', label: <>{L('ui.board.noSector')}</>, has: (id: string | undefined) => !isPerson(id) && !head(id) }]
    }
    return [{ key: 'all', has: () => true }]
  }, [group, team, people, allTasks, you, me, former])

  // ---------- cards moving: each slides from where it was ----------
  // Places are kept in the column's own content (its scroll added back), or a scroll would read as every card moving.
  const rects = useRef(new Map<string, { x: number; y: number; col: HTMLElement | null }>())
  useLayoutEffect(() => {
    const box = colsRef.current?.getBoundingClientRect()
    if (!box) return
    const next = new Map<string, { x: number; y: number; col: HTMLElement | null }>()
    const scrolls = new Map<HTMLElement, number>()
    const scrollOf = (col: HTMLElement | null): number => {
      if (!col) return 0
      const known = scrolls.get(col)
      if (known !== undefined) return known
      scrolls.set(col, col.scrollTop)
      return col.scrollTop
    }
    const first = rects.current.size === 0
    for (const el of colsRef.current!.querySelectorAll<HTMLElement>('[data-card]')) {
      const id = el.dataset.card!
      if (el.classList.contains('ghost')) continue
      const r = el.getBoundingClientRect()
      const col = el.closest<HTMLElement>('[data-col]')
      // Where the card rests, not where a slide still running (or a hover lift) shows it: measured
      // mid-slide, the next render would take that for a move and slide it back from the other side.
      const t = getComputedStyle(el).transform
      const m = t && t !== 'none' ? new DOMMatrix(t) : undefined
      const p = { x: r.left - box.left - (m ? m.m41 + ((1 - m.m11) * el.offsetWidth) / 2 : 0), y: r.top - box.top - (m ? m.m42 + ((1 - m.m22) * el.offsetHeight) / 2 : 0) + scrollOf(col), col }
      next.set(id, p)
      const was = rects.current.get(id)
      if (!was) {
        if (!first) el.animate([{ opacity: 0, transform: 'translateY(-8px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.22,1.2,.36,1)' })
        continue
      }
      const dx = was.x - p.x
      const dy = was.y - scrollOf(was.col) - (p.y - scrollOf(col)) // on screen, also between columns scrolled apart
      if (Math.abs(dx) + Math.abs(dy) < 2) continue
      const far = Math.abs(dx) > 40
      el.animate(
        far ? [{ transform: `translate(${dx}px, ${dy}px) scale(1.02)` }, { transform: `translate(${dx * 0.06}px, ${dy * 0.06}px) scale(1.012)`, offset: 0.78 }, { transform: 'none' }] : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: far ? 640 : 380, easing: 'cubic-bezier(.22,1,.36,1)' }
      )
    }
    rects.current = next
  })

  // ---------- to-dos ----------
  const save = async (task: TaskInput): Promise<Task | undefined> => {
    releaseHolds()
    try {
      return await call('saveTask', { task })
    } catch (e) {
      toast(e instanceof Error ? e.message : L('ui.board.couldntSaveTheTask'))
      // The save may have failed because the task is gone on the server: reload, so the board stops showing it.
      void loadTasks()
      return undefined
    }
  }
  const start = async (t: Task, anchor?: HTMLElement | null): Promise<void> => {
    releaseHolds()
    if (t.personId === you) return void moveMine(t, 'doing').then(() => toast(L('ui.personTask.nowDoing')), (e: unknown) => toast(e instanceof Error ? e.message : L('ui.board.couldntStartTheTask'))).finally(() => void loadTasks())
    if (t.personId) return void toast(L('ui.board.thisTaskIsForAPersonThey'))
    const waitsOn = blockerOf(t, allTasks)
    if (waitsOn) return void toast(L('ui.board.notYetItWaitsForTitleToBe', { title: waitsOn.title }))
    if (!t.agentId) {
      const r = (anchor ?? root.current!.querySelector(`[data-card="t:${t.id}"]`))?.getBoundingClientRect()
      setPop({ x: r?.left ?? 200, y: r?.bottom ?? 200, kind: 'pick', task: t.id })
      return
    }
    try {
      await call('startTask', { id: t.id })
      if (open === `t:${t.id}`) setOpen(null)
      toast(L('ui.board.agentStarted', { name: agents.get(t.agentId)?.name, hasName: agents.get(t.agentId)?.name != null }))
    } catch (e) {
      toast(e instanceof Error ? e.message : L('ui.board.couldntStartTheTask'))
    }
  }
  // `picks`: who the field's own picker chose for each "@" token, so a picked person is never lost to a name clash.
  const create = async (text: string, picks: Map<string, Who>): Promise<boolean> => {
    let agentId: string | undefined
    let personId: string | undefined
    const title = text
      .replace(/@([\p{L}\p{N}_.-]+)/gu, (all, n: string) => {
        const w = picks.get(foldText(n)) ?? resolveWho(n, people, team)
        if (!w) return all
        if (w.kind === 'agent') agentId = w.agent.id
        else if (w.person.id !== you || !epic) personId = w.person.id // myself: the task is mine (an epic's task takes no person, so it stays as it is)
        return ''
      })
      .replace(/\s+/g, ' ')
      .trim()
    if (!title) return false
    const t = await save({ title: title.charAt(0).toLocaleUpperCase(locale()) + title.slice(1), ...(agentId ? { agentId } : {}), ...(personId ? { personId } : {}), ...(epic ? { epicId: epic.id } : {}) })
    return !!t
  }

  // ---------- dragging a to-do: to Fazendo starts it, onto an agent gives it, within A fazer moves it; one of mine goes to Feito or back ----------
  const drag = useRef<{ id: string; el: HTMLElement; x0: number; y0: number; on: boolean; own: boolean; person: boolean; mine: boolean; work: boolean; train: boolean; dx: number; dy: number; clone?: HTMLElement } | null>(null)
  const justDragged = useRef(false)
  const onTaskDown = (e: ReactPointerEvent, t: Task): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    drag.current = { id: t.id, el: e.currentTarget as HTMLElement, x0: e.clientX, y0: e.clientY, on: false, own: taskKind(t) === 'own', person: !!t.personId, mine: t.personId === you, work: taskKind(t) === 'working' && !onTrain(t), train: onTrain(t), dx: 0, dy: 0 }
  }
  useEffect(() => {
    const target = (x: number, y: number): { who?: string; col?: string; el: Element | null } => {
      const el = document.elementFromPoint(x, y)
      return { el, who: (el?.closest('[data-who]') as HTMLElement | null)?.dataset.who, col: (el?.closest('[data-col]') as HTMLElement | null)?.dataset.col }
    }
    const move = (e: PointerEvent): void => {
      const d = drag.current
      if (!d) return
      if (!d.on) {
        if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return
        d.on = true
        const r = d.el.getBoundingClientRect()
        d.dx = d.x0 - r.left
        d.dy = d.y0 - r.top
        const clone = d.el.cloneNode(true) as HTMLElement
        clone.classList.add('bd-clone')
        clone.removeAttribute('data-card')
        clone.style.width = `${r.width}px`
        root.current!.appendChild(clone)
        clone.animate([{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(2deg) scale(1.04)' }], { duration: 220, fill: 'forwards', easing: 'cubic-bezier(.22,1.2,.36,1)' })
        d.clone = clone
        d.el.classList.add('ghost')
        setPreview(sortedTasks.map((t) => t.id))
      }
      d.clone!.style.left = `${e.clientX - d.dx}px`
      d.clone!.style.top = `${e.clientY - d.dy}px`
      const { who, col, el } = target(e.clientX, e.clientY)
      // Work an agent holds only moves between Fazendo and Preparado (it waits for the train, or it doesn't).
      const dropOk = d.work ? col === 'ready' : d.train ? col === 'doing' : (col === 'todo' && !tasks.some((x) => x.id === d.id && startsLater(x, tasks, now))) || (col === 'doing' && !d.own && (!d.person || d.mine)) || (col === 'done' && (d.own || d.mine))
      setOver(who && !d.work && !d.train ? `who:${who}` : dropOk ? (col ?? null) : null)
      if (col === 'todo' && !who && !d.work && !d.train) {
        const others = [...(el?.closest('[data-col]')?.querySelectorAll<HTMLElement>('[data-card^="t:"]') ?? [])].filter((x) => x.dataset.card !== `t:${d.id}`)
        const after = others.find((o) => {
          const r = o.getBoundingClientRect()
          return e.clientY < r.top + r.height / 2
        })
        setPreview((p) => {
          const list = (p ?? sortedTasks.map((t) => t.id)).filter((x) => x !== d.id)
          const at = after ? list.indexOf(after.dataset.card!.slice(2)) : list.length
          const next = [...list.slice(0, at), d.id, ...list.slice(at)]
          return p && p.join() === next.join() ? p : next
        })
      }
    }
    const up = (e: PointerEvent): void => {
      const d = drag.current
      drag.current = null
      if (!d?.on) return
      releaseHolds()
      justDragged.current = true
      setTimeout(() => (justDragged.current = false), 60)
      const { who, col } = target(e.clientX, e.clientY)
      const t = tasks.find((x) => x.id === d.id)
      const order = preview
      setOver(null)
      const land = (): void => {
        d.clone?.remove()
        d.el.classList.remove('ghost')
        setPreview(null)
      }
      if (!t) return land()
      // Aguardando needs a time or a task that only the agent can name: nothing lands there.
      if (col === 'waiting') return land()
      if (d.work || d.train) {
        land()
        const on = d.work && col === 'ready' ? true : d.train && col === 'doing' ? false : undefined
        if (on !== undefined) void call('setTrainWait', { taskId: t.id, on }).then(() => toast(on ? L('ui.board.itsPreparedNowWaitingForTheTrain') : L('ui.board.backInFazendo')), (e: unknown) => (toast(e instanceof Error ? e.message : L('ui.board.couldntMoveTheTask')), void loadTasks()))
        return
      }
      if (who) {
        land()
        // A person's task never gets an agent: the same answer as the Start button.
        // Only the board's owner passes a person's task on to an agent (from its card, as "Passar para outro" does).
        if (d.person && !d.mine) return void toast(L('ui.board.thisTaskIsForAPersonThey'))
        if (d.person && t.owner !== you) return void toast(L('ui.board.onlyToAPersonFromTheCard'))
        void save({ id: t.id, title: t.title, agentId: who, ...(d.own || d.person ? { state: 'todo' as const } : {}) }).then((x) => x && toast(L('ui.board.itsTheirsNow', { hasName: !!agents.get(who)?.name, name: agents.get(who)?.name ? agents.get(who)!.name : undefined, name2: agents.get(who)?.name, hasName2: agents.get(who)?.name != null })))
        return
      }
      // A person's own task moves by its own calls: it may be from someone else's board.
      if (d.mine && (col === 'done' || (d.own && col === 'todo'))) {
        land()
        void (col === 'done' ? call('myTaskDone', { taskId: t.id }) : moveMine(t, 'todo')).catch((e: unknown) => toast(e instanceof Error ? e.message : L('ui.board.couldntMoveTheTask'))).finally(() => void loadTasks())
        return
      }
      if (d.own) {
        land()
        if (col === 'done' || col === 'todo') void save({ id: t.id, title: t.title, state: col === 'done' ? 'done' : 'todo' })
        return
      }
      if (col === 'doing') {
        land()
        void start(t)
        return
      }
      // Within A fazer: its new place, between its neighbours.
      setPreview((p) => {
        const list = p ?? order ?? []
        const i = list.indexOf(t.id)
        const pos = (id: string | undefined): number | undefined => (id ? sortedTasks.find((x) => x.id === id)?.position : undefined)
        const before = pos(list[i - 1])
        const after = pos(list[i + 1])
        const position = before !== undefined && after !== undefined ? (before + after) / 2 : before !== undefined ? before + 1 : after !== undefined ? after - 1 : t.position
        if (position !== t.position && t.owner === you) {
          setMoved((m) => ({ ...m, [t.id]: position }))
          void save({ id: t.id, title: t.title, position })
        }
        return p
      })
      const home = root.current?.querySelector<HTMLElement>(`[data-card="t:${t.id}"]`)?.getBoundingClientRect()
      if (home && d.clone) {
        d.clone.animate([{ left: d.clone.style.left, top: d.clone.style.top, transform: 'rotate(2deg) scale(1.04)' }, { left: `${home.left}px`, top: `${home.top}px`, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.22,1.2,.36,1)' }).onfinish = land
      } else land()
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    return () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
    }
  })

  // ---------- keys ----------
  const openCard = (id: string): void => {
    setFocus(id)
    setOpen(id)
    // A delivery waiting on the person always opens its own panel, however it was reached.
    const t = id.startsWith('t:') ? allTasks.find((x) => `t:${x.id}` === id) : undefined
    if (t?.state === 'review' && t.reviewStage === 'person') setDelivery(t.id)
  }
  // A delivery can be decided at any review stage, so the person can open it before the reviewing agent answers.
  const openDelivery = (id: string): void => {
    setDelivery(id)
    openCard(`t:${id}`)
  }
  const closeDelivery = (): void => {
    setDelivery(null)
    setOpen(null)
  }
  useEffect(() => {
    if (delivery && open !== `t:${delivery}`) setDelivery(null)
  }, [delivery, open])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (pop) return setPop(null)
        // The delivery panel handles its own Esc: it may first ask about text that isn't saved.
        if (deliveryTask) return
        if (open) return setOpen(null)
        return
      }
      const el = e.target as HTMLElement | null
      if (el?.closest?.('input,textarea,select,[contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (document.querySelector('.modal, .dialog, [role="dialog"]:not(.bd-side)')) return
      if (e.key === '/') return void (e.preventDefault(), searchRef.current?.focus())
      if (e.key.toLowerCase() === 'n') return void (e.preventDefault(), addRef.current?.focus())
      if (e.key === '?') {
        const r = root.current?.querySelector('.bd-help-btn')?.getBoundingClientRect()
        return setPop(pop?.kind === 'help' ? null : { x: (r?.right ?? 600) - 300, y: r?.bottom ?? 80, kind: 'help' })
      }
      if (open) return
      const order = COLS.map((c) => [...(colsRef.current?.querySelectorAll<HTMLElement>(`[data-col="${c.id}"] [data-card]`) ?? [])].map((x) => x.dataset.card!))
      const ci = order.findIndex((l) => focus && l.includes(focus))
      const ri = ci >= 0 ? order[ci]!.indexOf(focus!) : -1
      const go = (c: number, r: number): boolean => {
        const l = order[c]
        if (!l?.length) return false
        const id = l[Math.max(0, Math.min(l.length - 1, r))]!
        setFocus(id)
        const node = colsRef.current?.querySelector<HTMLElement>(`[data-card="${id}"]`)
        node?.focus({ preventScroll: true })
        node?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
        return true
      }
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k'].includes(e.key)) {
        e.preventDefault()
        if (ci < 0) return void go(order.findIndex((l) => l.length), 0)
        if (e.key === 'ArrowDown' || e.key === 'j') go(ci, ri + 1)
        else if (e.key === 'ArrowUp' || e.key === 'k') go(ci, ri - 1)
        else {
          const dir = e.key === 'ArrowRight' ? 1 : -1
          for (let c = ci + dir; c >= 0 && c < order.length; c += dir) if (go(c, ri)) break
        }
        return
      }
      if (!focus) return
      if (e.key === 'Enter') {
        // A button or link keeps its own Enter (Aceitar, Concluir): the card under it doesn't open as well.
        if (el?.closest?.('button,a')) return
        return openCard(focus)
      }
      if (focus.startsWith('t:')) {
        const t = tasks.find((x) => `t:${x.id}` === focus)
        if (t && e.key.toLowerCase() === 's' && taskKind(t) === 'todo' && !onClock(t, now)) void start(t)
        return
      }
      const t = taskById.get(focus)
      const c = t?.asking ?? t ?? byId.get(focus)
      if (!c?.last) return
      if (e.key.toLowerCase() === 'a' && c.state === 'approval') {
        const a = inbox.approvals.get(c.last.run?.approvalId ?? '')
        if (a && a.tool !== CONNECT_ACCOUNT) decide(a.id, 'approved') // an account is connected in its card, never approved
      } else if (/^[1-4]$/.test(e.key) && c.state === 'question') {
        const one = single(inbox.questions.get(c.last.id))
        if (one?.options?.[+e.key - 1]) answerOne(c.last.id, +e.key - 1)
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })

  // ---------- the team, right now ----------
  // Routine runs with no card are left out here too, so an agent isn't busy for a run the board doesn't show.
  // Agents that are only answering a conversation right now: not a task, so not counted as doing.
  const chatIds = new Set(cardsShown.filter((c) => c.column === 'doing' && c.state === 'working' && c.replies.length).map((c) => c.agentId))
  const mates = team.map((a) => {
    const mine = workCards.filter((c) => c.agentId === a.id)
    const waiting = mine.some((c) => c.column === 'you')
    const busy = mine.filter((c) => c.column === 'doing' && c.state === 'working')
    const parts = mine.some((c) => c.column === 'doing' && c.state === 'parts')
    const state = waiting ? 'wait' : busy.length ? 'busy' : 'idle'
    const line = waiting ? <small className="wait">{L('ui.board.waitingForYou')}</small> : busy.length ? <small>{busy[0]!.title}{busy.length > 1 ? ` · +${busy.length - 1}` : ''}</small> : parts ? <small>{L('ui.board.waitingOnTheTeam')}</small> : chatIds.has(a.id) ? <small>{L('ui.board.answeringAConversation')}</small> : <small>{L('ui.board.free')}</small>
    return (
      <button key={a.id} className={`bd-mate ${only && only !== a.id ? 'dim' : ''} ${only === a.id ? 'on' : ''} ${over === `who:${a.id}` ? 'drop' : ''}`} data-who={a.id} aria-pressed={only === a.id} onClick={() => setOnly(only === a.id ? null : a.id)}>
        <span className={`bd-ring ${state}`}>
          <svg viewBox="0 0 40 40" aria-hidden="true"><circle className="track" cx="20" cy="20" r="18" fill="none" strokeWidth="2" /><circle className="arc" cx="20" cy="20" r="18" fill="none" strokeWidth="2" strokeDasharray={state === 'wait' ? '113 0' : '28 85'} /></svg>
          <AgentAvatar agent={a} size={30} busy={state === 'busy'} />
        </span>
        <span><b>{a.name}</b>{line}</span>
      </button>
    )
  })
  // The team in one line: who's on something now, who waits on me, how many are free.
  const busyIds = new Set(workCards.filter((c) => c.column === 'doing' && c.state === 'working' && c.replies.length).map((c) => c.agentId))
  const askingIds = new Set(tasksAll.flatMap((t) => (t.asking ? [t.asking.agentId] : [])))
  const busyTeam = team.filter((a) => busyIds.has(a.id) && !askingIds.has(a.id))
  const askingTeam = team.filter((a) => askingIds.has(a.id))
  const chatTeam = team.filter((a) => chatIds.has(a.id) && !busyIds.has(a.id) && !askingIds.has(a.id))
  const freeN = team.length - busyTeam.length - askingTeam.length - chatTeam.length

  // ---------- actions on cards ----------
  const decide = (id: string, decision: 'approved' | 'refused'): void => {
    releaseHolds()
    void call('decideApproval', { id, decision }).then(
      () => toast(decision === 'approved' ? L('ui.board.approvedTheAgentContinues') : L('ui.board.refusedNothingWasDone')),
      (e: unknown) => toast(e instanceof Error ? e.message : L('ui.board.couldntRecordTheDecision'))
    )
  }
  const answerOne = (messageId: string, index: number): void => {
    releaseHolds()
    answerDecision(messageId, 0, { chosen: [index] })
    void submitDecisions(messageId)
  }

  const renderCard = (c: BoardTask): ReactNode => (
    <CardView key={c.id} c={c} ctx={ctx} extra={workTask.has(c.id) ? <WorkExtras t={workTask.get(c.id)!} epic={workTask.get(c.id)!.epicId ? epicsById.get(workTask.get(c.id)!.epicId!) : undefined} showTag={!epic} agents={agents} now={now} /> : undefined} focus={focus === c.id} fresh={fresh.has(c.id)} onOpen={() => (justDragged.current ? undefined : openCard(c.id))} onDecide={decide} onCancel={(id) => void cancelQuestion(id)} onAnswer={answerOne} />
  )
  const renderTask = (t: Task): ReactNode => {
    const a = t.agentId ? agents.get(t.agentId) : undefined
    const conv = t.conversationId ? convs.get(t.conversationId) : undefined
    const routine = t.routineId ? routineById.get(t.routineId) : undefined
    const kind = taskKind(t)
    const card = { t, focus: focus === `t:${t.id}`, onOpen: () => !justDragged.current && openCard(`t:${t.id}`) }
    const epicOf = t.epicId ? epicsById.get(t.epicId) : undefined
    const tag = epicOf && !epic ? <EpicTag epic={epicOf} /> : undefined
    if (kind === 'review') return <ReviewCard key={t.id} {...card} agents={agents} tag={tag} queued={t.reviewStage === 'person' && queued(t) ? { reviewer: reviewerId ? agents.get(reviewerId) : undefined } : undefined} />
    if (kind === 'working' && onTrain(t)) return <TrainCard key={t.id} {...card} agents={agents} tag={tag} now={now} onDown={(e) => onTaskDown(e, t)} />
    if (kind === 'working') return <UnfinishedCard key={t.id} {...card} onDown={onHold(t, now) ? undefined : (e) => onTaskDown(e, t)} agents={agents} tag={tag} now={now} auto={dispatch.rhythm === 'normal' || dispatch.rhythm === 'fast' ? dispatch.state?.agents.find((x) => x.agentId === t.agentId && x.nowTaskId === t.id && (x.askedAt !== undefined || x.nudgeAt !== undefined)) : undefined} starting={holdBack.has(eb.cardOf.get(t.id) ?? '') || (!eb.cardOf.has(t.id) && justStarted(t, now, !!t.workMessageId && messageIds.has(t.workMessageId)))} ask={askState(t, eb.cardOf.has(t.id) ? byId.get(eb.cardOf.get(t.id)!) : undefined, now)} />
    if (t.personId && !t.epicId) return <PersonCard key={t.id} {...card} onDown={(e) => onTaskDown(e, t)} />
    if (kind === 'done' && t.acceptedAt !== undefined) return <AcceptedCard key={t.id} {...card} agents={agents} you={you} tag={tag} />
    const blocker = kind === 'todo' ? blockerOf(t, allTasks) : undefined
    if (kind === 'own') return <OwnCard key={t.id} {...card} onDown={(e) => onTaskDown(e, t)} save={save} />
    if (kind === 'repeated') return <StandingCard key={t.id} {...card} routine={routine} run={t.routineId ? runs.get(t.routineId) : undefined} agent={a} now={now} />
    if (kind === 'done') return <DoneTaskCard key={t.id} {...card} />
    return (
      <div key={t.id} data-card={`t:${t.id}`} tabIndex={0} className={`bd-card task ${focus === `t:${t.id}` ? 'focus' : ''}`} onPointerDown={(e) => onTaskDown(e, t)} onClick={() => !justDragged.current && openCard(`t:${t.id}`)} aria-label={t.title}>
        <div className="bd-c-top"><Face agent={a} /><span className="nm">{a?.name ?? L('ui.board.noAgent')}</span><span className="time">{ago(t.createdAt)}</span></div>
        <div className="bd-c-title">{t.title}</div>
        {returnedWork(t) && t.progress?.text && <div className="bd-back-note short" title={t.progress.text}><b>{L('ui.board.stoppedHere')}</b><span>{t.progress.text}</span></div>}
        {!t.agentId && !t.state && t.progress?.text && <div className="bd-back-note"><b>{L('ui.board.backToYou')}</b>{t.progress.text}</div>}
        <EpicExtras epic={epicOf} blocker={t.epicId ? blocker : undefined} showTag={!epic} />
        {blocker && !t.epicId && (
          <div className="wk-after-task">
            <b>{L('ui.board.startsWhenTitleIsAccepted', { title: blocker.title })}</b>
            <small>{[blocker.agentId ? agents.get(blocker.agentId)?.name : undefined, blocker.state === 'doing' ? L('ui.board.doing') : blocker.state === 'review' ? L('ui.board.review') : blocker.state === 'todo' ? L('ui.board.toDo') : undefined].filter(Boolean).join(' · ')}</small>
          </div>
        )}
        {onClock(t, now) && !(blocker && !t.epicId) && <ClockLine t={t} now={now} todo />}
        {t.createdBy && <div className="bd-made">{L('ui.board.createdByAnAgent', { name: agents.get(t.createdBy)?.name, hasName: agents.get(t.createdBy)?.name != null })}{t.fromRoutine ? L('ui.board.routineFromroutine', { fromRoutine: t.fromRoutine }) : ''}</div>}
        <div className="bd-c-foot">{t.dueAt ? <span>{L('ui.board.by')} {new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</span> : <span>{L('ui.board.you')}</span>}{conv?.kind === 'channel' && <Where conv={conv} />}</div>
        {!blocker && !onClock(t, now) && <button className="bd-go" onClick={(e) => (t.epicId && e.stopPropagation(), void start(t, e.currentTarget))}>{returnedWork(t) ? L('ui.board.continue') : L('ui.board.start')} <kbd>S</kbd></button>}
      </div>
    )
  }

  const DONE_SHOWN = 5
  const column = (col: Col, lane: Lane, first: boolean): ReactNode => {
    const all = col === 'todo' ? [] : shownCards.filter((c) => c.column === col && lane.has(c.agentId))
    const ts = taskCol[col].filter((t) => lane.has(holder(t)))
    // Feito shows the latest few, done tasks first and then cards; the rest are a click away.
    const capped = col === 'done' && !allDone && group === 'none' && !epic
    const tasksShown = capped ? ts.slice(0, DONE_SHOWN) : ts
    const list0 = capped ? all.slice(0, Math.max(0, DONE_SHOWN - tasksShown.length)) : all
    // A task whose live card is up keeps its own slot in Fazendo: the card stands where the task was, not after all the tasks.
    const liveTs = col === 'doing' ? taskOf('working').filter((t) => settled.has(t.id) && lane.has(t.agentId) && all.some((c) => c.id === eb.cardOf.get(t.id))) : []
    const liveCard = new Map(liveTs.map((t) => [t.id, all.find((c) => c.id === eb.cardOf.get(t.id))!]))
    const slotted = new Set([...liveCard.values()].map((c) => c.id))
    const list = slotted.size ? list0.filter((c) => !slotted.has(c.id)) : list0
    const placed: Task[] = [...tasksShown]
    const slotOf = new Map(sortedTasks.map((t, i) => [t.id, i]))
    for (const lt of liveTs) {
      const at = placed.findIndex((t) => taskKind(t) === 'working' && (slotOf.get(t.id) ?? 0) > (slotOf.get(lt.id) ?? 0))
      placed.splice(at < 0 ? placed.length : at, 0, lt)
    }
    // The count in the header is tasks and cards together, so the button says the same total.
    const total = ts.length + all.length
    const shownCount = tasksShown.length + list0.length
    const empty = !list0.length && !ts.length
    // Revisão: what is mine first, then a quiet lane with what the reviewer has.
    const withReviewer = col === 'you' ? tasksShown.filter((t) => !mineReview(t)) : []
    const reviewerIds = new Set(withReviewer.map((t) => t.reviewerAgentId ?? reviewerId))
    const only1 = reviewerIds.size === 1 ? [...reviewerIds][0] : undefined
    const reviewerName = only1 ? agents.get(only1)?.name : undefined
    const mineHere = col === 'you' ? tasksShown.length - withReviewer.length + list.length : 0
    // One list per column, held still while the person looks at it (boardHold.tsx). A task has one key in either form.
    const taskItem = (t: Task): HoldItem => ({ key: `t:${t.id}`, node: liveCard.has(t.id) ? renderCard(liveCard.get(t.id)!) : renderTask(t) })
    const items: HoldItem[] = [
      ...placed.filter((t) => col !== 'you' || mineReview(t)).map(taskItem),
      ...list.map((c): HoldItem => ({ key: `c:${c.id}`, node: renderCard(c) })),
      ...(withReviewer.length > 0 ? [{ key: '~reviewer', node: <div className="bd-clock-h">{reviewerName ? L('ui.board.withReviewernameWithreviewercount', { reviewerName, withReviewerCount: withReviewer.length }) : L('ui.board.beingCheckedWithreviewercount', { withReviewerCount: withReviewer.length })}</div> }] : []),
      ...withReviewer.map(taskItem)
    ]
    return (
      <HoldCol
        key={`${lane.key}:${col}`}
        className={`bd-col ${col === 'you' && mineHere ? 'wait-col' : ''} ${col === 'waiting' ? 'hold-col' : ''} ${col === 'ready' ? 'ready-col' : ''} ${over === col && first ? 'over' : ''}`}
        col={col}
        off={preview !== null || over !== null}
        before={<>
          {col === 'ready' && first && <TrainStrip taskIds={taskCol.ready.map((t) => t.id)} />}
          {col === 'todo' && first && <QuickAdd team={team} people={people} tasks={[...new Map([...allTasks, ...(forMe ?? [])].map((t) => [t.id, t])).values()]} you={you} inputRef={addRef} onCreate={create} />}
        </>}
        items={items}
        after={<>
        {total > shownCount && <button className="bd-more-done" onClick={() => setAllDone(true)}>{L('ui.board.seeAllTotalFromToday', { total })} ›</button>}
        {col === 'done' && allDone && group === 'none' && total > DONE_SHOWN && <button className="bd-more-done" onClick={() => setAllDone(false)}>{L('ui.board.showFewer')}</button>}
        {empty && col !== 'todo' && group === 'none' && (
          <div className="bd-empty">
            {col === 'waiting' ? L('ui.board.nothingWaiting') : col === 'ready' ? (over === 'ready' ? L('ui.board.dropHereItsMerged') : L('ui.board.nothingWaitingForTheTrain')) : col === 'you' ? <><Glyph col="done" />{L('ui.board.nothingInReview')}</> : col === 'doing' ? (over === 'doing' ? L('ui.board.dropHereToStart') : L('ui.board.nobodyWorkingRightNow')) : epic ? L('ui.board.nothingAcceptedYet') : L('ui.board.nothingYetToday')}
          </div>
        )}
        </>}
      />
    )
  }

  const openTask = open?.startsWith('t:') ? tasks.find((t) => `t:${t.id}` === open) : undefined
  // A task opens as a task; a part (from a task's story) opens as itself.
  const deliveryTask = delivery ? allTasks.find((t) => t.id === delivery) : undefined
  const openC = open && !open.startsWith('t:') ? (taskById.get(open) ?? byId.get(open)) : undefined
  useEffect(() => {
    if (loaded && open && !openTask && !openC) setOpen(null)
  }, [loaded, open, openTask, openC])

  // The board's own tools. On an epic's page they sit with its tasks, under the epic's cards, so the page reads
  // as the epic first and its tasks after, not as the whole board with cards on top.
  const tools = (
    <>
      <div className="bd-seg" role="group" aria-label={L('ui.board.group')}>
        <button aria-pressed={group === 'none'} onClick={() => setGroup('none')}>{L('ui.board.all')}</button>
        <button aria-pressed={group === 'agent'} onClick={() => setGroup('agent')}>{L('ui.board.byAgent')}</button>
        {headsOf(team).length > 0 && <button aria-pressed={group === 'sector'} onClick={() => setGroup('sector')}>{L('ui.board.bySector')}</button>}
      </div>
      <label className="bd-field">
        <Search />
        <input ref={searchRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.blur(), setQ(''))} placeholder={L('ui.board.search')} aria-label={L('ui.board.searchCards')} />
        <kbd>/</kbd>
      </label>
      <button className="bd-icon-btn bd-help-btn" aria-label={L('ui.board.keyboardShortcuts')} onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        setPop(pop?.kind === 'help' ? null : { x: r.right - 300, y: r.bottom + 8, kind: 'help' })
      }}>?</button>
      <button className="bd-btn ink" onClick={() => addRef.current?.focus()}>{L('ui.board.newTask')} <kbd>N</kbd></button>
    </>
  )
  return (
    // One task's page scrolls as a whole; the flat board keeps its columns scrolling inside the window.
    <div className={`bd ${group === 'none' && !epic ? 'flat' : ''}`} ref={root}>
      <div className="bd-top">
        <header className="bd-head">
          <div>
            {epic ? (
              <>
                <button className="ep-back" onClick={() => navigate({ kind: 'board', tab: 'epics' })}>‹ {L('ui.board.epics')}</button>
                <h1 className="sm">{epic.title}</h1>
              </>
            ) : (
              <>
                <h1>{L('ui.board.board')}</h1>
                <div className="bd-date">{new Date(now).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
              </>
            )}
          </div>
          <div className="bd-grow" />
          {!epic && <div className="bd-tools"><BoardSeg mode="tasks" />{tools}<SideToggle side={side} suggestions={suggested.length} /></div>}
        </header>
        {!epic && team.length > 0 && (
          <div className="bd-now" role="group" aria-label={L('ui.board.teamNow')}>
            <span className="bd-now-faces">
              {[...askingTeam, ...busyTeam].map((a) => (
                <button key={a.id} data-who={a.id} className={`${only === a.id ? 'on' : ''} ${over === `who:${a.id}` ? 'drop' : ''}`} title={a.name} aria-pressed={only === a.id} onClick={() => setOnly(only === a.id ? null : a.id)}>
                  <AgentAvatar agent={a} size={24} busy={busyIds.has(a.id)} />
                </button>
              ))}
            </span>
            <span><b>{busyTeam.length}</b> {L('ui.board.doing2')}</span>
            {askingTeam.length > 0 && <span className="w">· {L('ui.board.namesWaitingForYou', { names: names(askingTeam.map((a) => a.name)) })}</span>}
            {chatTeam.length > 0 && <span className="free">· {L('ui.board.namesAnswering', { names: names(chatTeam.map((a) => a.name)) })}</span>}
            <span className="free">· {L('ui.board.freenFree', { freeN })}</span>
            <QueuedCount dispatch={dispatch} />
            {only && <button className="bd-now-clear" onClick={() => setOnly(null)}>{L('ui.board.onlyName', { name: agents.get(only)?.name ?? '' })} ✕</button>}
            <span className="bd-grow" />
            <RhythmControl admin={admin} open={showQueue} onToggle={() => setShowQueue(!showQueue)} dispatch={dispatch} />
            <button className="bd-now-toggle" aria-expanded={showTeam} onClick={() => setShowTeam(!showTeam)}>{showTeam ? L('ui.board.hideTheTeam') : L('ui.board.seeTheTeam')} ›</button>
          </div>
        )}
        {!epic && team.length > 0 && <RhythmPanel dispatch={dispatch} team={team} admin={admin} open={showQueue} onOpenTask={(id) => setOpen(`t:${id}`)} />}
        {!epic && team.length > 0 && showTeam && <div className="bd-team">{mates}</div>}
        {!epic && <WhoFilterBar value={whose} onPick={setWhose} open={openList} counts={whoCounts} />}
        {stuck.length > 0 && (
          <div className="bd-stuck">
            {(allStuck ? stuck : stuck.slice(0, 2)).map((c) => {
              const a = agents.get(c.agentId)
              const paused = c.state === 'paused'
              return (
                <div key={c.id} className={`bd-stuck-row ${paused ? 'paused' : ''}`}>
                  <span className="bd-bang">{paused ? '‖' : '!'}</span>
                  <Face agent={a} />
                  <span className="bd-stuck-msg"><b>{a?.name}</b> {paused ? L('ui.board.pausedOn') : L('ui.board.stoppedOn')} “{c.title}” {c.last?.run?.error && <em>· {firstLine(c.last.run.error)}</em>}</span>
                  <span className="bd-grow" />
                  <button className="bd-btn quiet sm" onClick={() => openCard(c.id)}>{L('ui.board.see')}</button>
                  {c.last && (paused || canContinue(c.last.run!) ? <button className="bd-btn ink sm" onClick={() => continueRun(c.last!.id)}>{L('ui.board.continue')}</button> : RETRYABLE.has(c.last.run!.status) && <button className="bd-btn ink sm" onClick={() => retryRun(c.last!.id)}>{L('ui.board.tryAgain')}</button>)}
                </div>
              )
            })}
            {stuck.length > 2 && (
              <button className="bd-stuck-more" onClick={() => setAllStuck(!allStuck)}>
                {allStuck ? L('ui.board.showFewer') : L('ui.board.stuckcountStoppedNames', { stuckCount: stuck.length - 2, names: names(stuck.slice(2).map((c) => agents.get(c.agentId)?.name ?? '').filter((n, i, all) => all.indexOf(n) === i)) })} ›
              </button>
            )}
          </div>
        )}
      </div>
      <div className="bd-main">
      <div className="bd-wrapbox">
      <div className="bd-wrap" ref={wrapRef} onPointerDown={(e) => open && !(e.target as HTMLElement).closest('[data-card], button, input, a') && setOpen(null)}>
        {epic && epicGoal && <EpicHeader epic={epic} goal={epicGoal} tasks={tasks} allTasks={allTasks} notes={goalsState ? notesOf(goalsState, epic.id) : []} agents={agents} now={now} onEdit={() => setEditEpic(true)} onDecide={(t) => openCard(`t:${t.id}`)} onAddTask={() => addRef.current?.focus()} />}
        {epic && (
          <div className="ep-tasks-h">
            <h3>{L('ui.board.thisEpicsTasks')}</h3>
            <small>{tasks.length ? L('ui.board.onlyThisEpicsTheWholeBoard') : ''}</small>
            <span className="bd-grow" />
            <div className="bd-tools">{tools}</div>
          </div>
        )}
        {!epic && loaded && whose !== 'all' && !shownCards.length && !Object.values(taskCol).some((l) => l.length) && (
          <div className="bd-empty">
            <span>{L('ui.board.nothingHere')}</span>
            <button className="bd-btn soft sm" onClick={() => setWhose('all')}>{L('ui.board.seeAllTasks')}</button>
          </div>
        )}
        <div className="bd-cols" ref={colsRef}>
          {COLS.map((col) => {
            const n = taskCol[col.id].length + shownCards.filter((c) => c.column === col.id).length
            const mine = col.id === 'you' ? taskCol.you.filter(mineReview).length + shownCards.filter((c) => c.column === 'you').length : 0
            return (
              <div key={`h:${col.id}`} className={`bd-ch ${col.id === 'you' && mine ? 'wait' : ''} ${col.id === 'ready' ? 'ready' : ''} ${col.id === 'waiting' ? 'hold' : ''}`}>
                <Glyph col={col.id} /><h2>{col.name()}</h2><span className="n">{n}</span>{mine > 0 && mine < n && <span className="bd-ch-me">{L('ui.board.mineForYou', { mine })}</span>}{col.hint && !(epic && col.id === 'done') && <span className="hint">{col.hint()}</span>}
              </div>
            )
          })}
          {lanes.map((lane, i) => {
            if (group !== 'none') {
              const count = shownCards.filter((c) => lane.has(c.agentId) && c.column !== 'done').length + openTasks.filter((t) => lane.has(holder(t))).length
              const any = count || shownCards.some((c) => lane.has(c.agentId)) || taskCol.done.some((t) => lane.has(holder(t)))
              // Nothing open and nothing done today: one line at the end, not a row of empty boxes.
              if (!any) return null
              return [
                <div key={`l:${lane.key}`} className="bd-lane">{lane.label}<small>{L('ui.board.countOpen', { count })}</small></div>,
                ...COLS.map((col) => column(col.id, lane, i === 0))
              ]
            }
            return COLS.map((col) => column(col.id, lane, true))
          })}
          {group !== 'none' && (() => {
            const idle = lanes.filter((lane) => lane.key !== '_' && lane.key !== 'p' && !lane.key.startsWith('p:') && !shownCards.some((c) => lane.has(c.agentId)) && !openTasks.some((t) => lane.has(t.agentId)) && !taskCol.done.some((t) => lane.has(t.agentId)))
            if (!idle.length) return null
            const label = (lane: Lane): string => (group === 'agent' ? (agents.get(lane.key)?.name ?? '') : (() => { const h = agents.get(lane.key); return h ? sectorName(h, L('ui.board.sectorOf')) : '' })())
            return <div className="bd-idle">{L('ui.board.nothingOpen')}{idle.map(label).filter(Boolean).join(', ')}</div>
          })()}
        </div>
      </div>
      <ScrollHints scroller={wrapRef} />
      </div>
      {!epic && <BoardSide side={side} suggestions={suggested} agents={agents} team={teamMode({ people })} onOpen={(id) => { setWhose('all'); setOnly(null); setQ(''); openCard(`t:${id}`); requestAnimationFrame(() => colsRef.current?.querySelector(`[data-card="t:${id}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })) }} />}
      </div>

      {openC && <CardPanel key={openC.id} c={openC} ctx={ctx} onNav={setOpen} onClose={() => setOpen(null)} onAgain={async (c) => {
        const t = await save({ title: c.title, agentId: c.agentId, ...(convs.get(c.conversationId)?.kind === 'channel' ? { conversationId: c.conversationId } : {}) })
        if (t) {
          setOpen(null)
          void start(t)
        }
      }} />}
      {deliveryTask && <DeliveryPanel key={deliveryTask.id} t={deliveryTask} allTasks={allTasks} epic={deliveryTask.epicId ? epicsById.get(deliveryTask.epicId) : undefined} agents={agents} onClose={closeDelivery} />}
      {epic && epicGoal && editEpic && <EpicPanel epic={epic} goal={epicGoal} team={team} onClose={() => setEditEpic(false)} onSaved={() => setEditEpic(false)} onRemoved={() => (setEditEpic(false), navigate({ kind: 'board', tab: 'epics' }))} />}
      {openTask?.personId && !openTask.epicId && <PersonPanel key={openTask.id} t={openTask} waiting={allTasks.filter((x) => x.blockedBy === openTask.id && x.state !== 'done')} onClose={() => setOpen(null)} onRemove={(t) => { setOpen(null); void call('removeTask', { id: t.id }).catch(() => toast(L('ui.board.couldntDeleteTheTask'))).finally(() => void loadTasks()) }} />}
      {openTask && !(openTask.personId && !openTask.epicId) && !deliveryTask && <TaskPanel key={openTask.id} t={openTask} team={team} conversations={conversations} routine={openTask.routineId ? routineById.get(openTask.routineId) : undefined} run={openTask.routineId ? runs.get(openTask.routineId) : undefined} now={now} onClose={() => setOpen(null)} onDecide={() => openDelivery(openTask.id)} save={save} onStart={(t) => start(t)} waiting={allTasks.filter((x) => x.blockedBy === openTask.id && x.state !== 'done')} blocker={blockerOf(openTask, allTasks)} onRemove={async (t) => {
        releaseHolds()
        const freed =t.state === 'done' ? [] : allTasks.filter((x) => x.blockedBy === t.id && x.state !== 'done')
        const above = blockerOf(t, allTasks)
        setOpen(null)
        const ok = await call('removeTask', { id: t.id }).then(() => true, () => (toast(L('ui.board.couldntDeleteTheTask')), false))
        if (!ok || !freed.length) return
        const one = freed[0]!.title
        toast(freed.length === 1
          ? (above ? L('ui.board.taskDeletedOneNowWaitsFor', { one, title: above.title }) : L('ui.board.taskDeletedOneIsFreeToStart', { one }))
          : (above ? L('ui.board.taskDeletedFreedcountTasks', { freedCount: freed.length, title: above.title }) : L('ui.board.taskDeletedFreedcountTasks2', { freedCount: freed.length })))
      }} />}

      {pop && (
        <Pop x={pop.x} y={pop.y} onClose={() => setPop(null)}>
          {pop.kind === 'help' ? (
            <div className="bd-help">
              <h4>{L('ui.board.shortcuts')}</h4>
              {([[L('ui.board.move'), ['←', '↑', '↓', '→']], [L('ui.board.openTheCard'), ['Enter']], [L('ui.board.approve'), ['A']], [L('ui.board.answer2'), ['1', '2', '3']], [L('ui.board.start'), ['S']], [L('ui.board.newTask'), ['N']], [L('ui.board.search'), ['/']], [L('ui.board.close'), ['Esc']]] as [string, string[]][]).map(([what, keys]) => (
                <div key={what}><span>{what}</span><span>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</span></div>
              ))}
              <p style={{ margin: '10px 0 0' }}>{L('ui.board.dragATaskFromToDoToDoing2')}</p>
            </div>
          ) : (
            <>
              <p>{L('ui.board.whoDoesIt')}</p>
              <button onClick={async () => {
                const t = tasks.find((x) => x.id === pop.task)
                setPop(null)
                if (t) await save({ id: t.id, title: t.title, state: 'doing' })
              }}><MeAvatar initials={me.initials} size={26} /><span>{L('ui.board.illDoItMyself')}</span></button>
              {team.map((a) => (
                <button key={a.id} onClick={async () => {
                  const t = tasks.find((x) => x.id === pop.task)
                  setPop(null)
                  if (!t) return
                  const saved = await save({ id: t.id, title: t.title, agentId: a.id })
                  if (saved) void start(saved)
                }}><AgentAvatar agent={a} size={26} /><span>{a.name} <span style={{ color: 'var(--text-3)' }}>· {a.role}</span></span></button>
              ))}
            </>
          )}
        </Pop>
      )}
    </div>
  )
}

function Pop({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    setAt({ left: Math.max(12, Math.min(x, innerWidth - w - 12)), top: y + h > innerHeight - 12 ? Math.max(12, y - h - 16) : y })
  }, [x, y])
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const t = setTimeout(() => addEventListener('pointerdown', away))
    return () => {
      clearTimeout(t)
      removeEventListener('pointerdown', away)
    }
  }, [onClose])
  return <div className="bd-pop" ref={ref} style={at}>{children}</div>
}

// ---------- quick add, with @ for the agent ----------

function QuickAdd({ team, people, tasks, you, inputRef, onCreate }: { team: Agent[]; people: Person[]; tasks: Task[]; you: string; inputRef: RefObject<HTMLInputElement | null>; onCreate: (text: string, picks: Map<string, Who>) => Promise<boolean> }): ReactNode {
  const [text, setText] = useState('')
  const [mention, setMention] = useState<{ at: number; hits: Who[]; sel: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [picks, setPicks] = useState<Map<string, Who>>(() => new Map())
  const tagged = (() => {
    const m = /@([\p{L}\p{N}_.-]+)/u.exec(text)
    return m ? picks.get(foldText(m[1]!)) ?? resolveWho(m[1]!, people, team) : undefined
  })()
  const look = (value: string, caret: number): void => {
    const m = /@([\p{L}\p{N}_.-]*)$/u.exec(value.slice(0, caret))
    if (!m) return setMention(null)
    const hits = whoHits(m[1]!, people, team)
    setMention(hits.length ? { at: caret - m[0].length, hits, sel: 0 } : null)
  }
  const pick = (w: Who): void => {
    const el = inputRef.current!
    const caret = el.selectionStart ?? text.length
    const token = whoToken(w, people, team)
    const next = `${text.slice(0, mention!.at)}@${token} ${text.slice(caret).trimStart()}`
    setPicks((p) => new Map(p).set(foldText(token), w))
    setText(next)
    setMention(null)
    requestAnimationFrame(() => {
      el.focus()
      const at = mention!.at + token.length + 2
      el.setSelectionRange(at, at)
    })
  }
  const key = async (e: ReactKeyboardEvent<HTMLInputElement>): Promise<void> => {
    if (mention) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const n = mention.hits.length
        return setMention({ ...mention, sel: (mention.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n })
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        return pick(mention.hits[mention.sel]!)
      }
      if (e.key === 'Escape') return void (e.stopPropagation(), setMention(null))
    }
    if (e.key === 'Escape') return e.currentTarget.blur()
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim() && !busy) {
      e.preventDefault()
      setBusy(true)
      const ok = await onCreate(text, picks)
      setBusy(false)
      if (ok) {
        setText('')
        setPicks(new Map())
      }
    }
  }
  return (
    <label className="bd-add">
      <span className="plus">+</span>
      <input ref={inputRef} value={text} maxLength={MAX_TASK_TITLE + 40} placeholder={L('ui.board.newTaskToPickWhoDoesIt')} aria-label={L('ui.board.newTask')} autoComplete="off" onChange={(e) => (setText(e.target.value), look(e.target.value, e.target.selectionStart ?? e.target.value.length))} onKeyDown={(e) => void key(e)} onBlur={() => setTimeout(() => setMention(null), 120)} />
      {tagged && <span className={`bd-who-tag ${tagged.kind}`}><WhoAvatar who={tagged} size={18} />{tagged.kind === 'person' ? tagged.person.name : tagged.agent.name}</span>}
      {mention && <WhoPicker hits={mention.hits} sel={mention.sel} tasks={tasks} you={you} onPick={pick} />}
    </label>
  )
}

// ---------- a card ----------

// Where a card is, in a few words (a part in the open card's team, an agent's line on top).
function statusOf(k: BoardCard, ctx: Ctx): string {
  if (k.column === 'done') return k.last?.run?.cancelled ? L('ui.board.questionCancelled') : k.state === 'stopped' ? L('ui.board.stopped') : firstLine(k.last?.text ?? '') || L('ui.board.done2')
  if (k.column === 'you') return k.state === 'approval' ? L('ui.board.wantsYourApproval') : L('ui.board.askedYou')
  if (k.column === 'stuck') return firstLine(k.last?.run?.error ?? '') || L('ui.board.stopped2')
  if (k.state === 'asked-up') return L('ui.board.askedWaitingon', { waitingOn: k.waitingOn })
  if (k.state === 'other') return L('ui.board.waitingForWaitingon', { waitingOn: k.waitingOn })
  if (k.state === 'parts') {
    const open = k.parts.map((p) => ctx.cards.get(p)).filter((x) => x && x.column !== 'done').map((x) => ctx.agents.get(x!.agentId)?.name ?? '')
    return L('ui.board.waitingOnNames', { names: names(open) })
  }
  return liveStep(k) ?? L('ui.board.working')
}

const single = (q: { decisions?: { kind: string; options?: { label: string }[] }[] } | undefined): { options?: { label: string }[] } | undefined => (q?.decisions?.length === 1 && q.decisions[0]!.kind === 'single' ? q.decisions[0] : undefined)

// Who's on a task, in a few words: "Otto e Xavi fazendo · Davi ✓", or just its agent.
function crewLine(c: BoardTask, ctx: Ctx): string {
  const name = (m: CrewMember): string => ctx.agents.get(m.agentId)?.name ?? ''
  if (c.family.length <= 1) return ctx.agents.get(c.agentId)?.name ?? L('ui.board.agent')
  const of = (s: CrewMember['state']): string[] => c.crew.filter((m) => m.state === s).map(name)
  const working = of('working')
  const done = of('done')
  const waiting = c.crew.filter((m) => m.state === 'waiting' && m.agentId !== c.agentId).map(name)
  const head = working.length ? L('ui.board.namesOnIt', { names: names(working) }) : waiting.length ? L('ui.board.waitingOnNames', { names: names(waiting) }) : (ctx.agents.get(c.agentId)?.name ?? '')
  return done.length && c.column !== 'done' ? `${head} · ${names(done)} ✓` : head
}

function Crew({ c, ctx, live }: { c: BoardTask; ctx: Ctx; live?: boolean }): ReactNode {
  // The ones on it now first; the one who split it shows only when nobody else is on it.
  const shown = c.family.length <= 1 ? [{ agentId: c.agentId, state: 'working' as const }] : c.crew.filter((m) => m.state !== 'done' && !(m.agentId === c.agentId && m.state === 'waiting' && c.crew.length > 1)).slice(0, 3)
  const list = shown.length ? shown : [{ agentId: c.agentId, state: 'done' as const }]
  return (
    <span className="bd-crew">
      {list.map((m) => <span key={m.agentId} className="bd-crew-face"><AgentAvatar agent={ctx.agents.get(m.agentId) ?? { name: '?', color: 'graphite' }} size={18} busy={live && m.state === 'working'} /></span>)}
    </span>
  )
}

function CardView({ c, ctx, extra, focus, fresh, onOpen, onDecide, onCancel }: { c: BoardTask; ctx: Ctx; extra?: ReactNode; focus: boolean; fresh: boolean; onOpen: () => void; onDecide: (id: string, d: 'approved' | 'refused') => void; onCancel: (messageId: string) => void; onAnswer?: (messageId: string, i: number) => void }): ReactNode {
  const a = ctx.agents.get(c.agentId)
  const conv = ctx.convs.get(c.conversationId)
  const live = c.column === 'doing' && c.crew.some((m) => m.state === 'working')
  const cls = `bd-card ${live ? 'live' : ''} ${c.column === 'you' ? 'wait' : ''} ${c.column === 'done' ? 'done' : ''} ${fresh ? 'fresh' : ''} ${focus ? 'focus' : ''}`
  const stop = (e: ReactMouseEvent): void => e.stopPropagation()
  const parts = c.family.length - 1
  const ready = c.family.slice(1).filter((k) => k.column === 'done').length
  const openRequests = c.family.filter((part) => part.delegation?.state === 'open')
  let body: ReactNode
  if (c.column === 'done') {
    const cancelled = !!c.last?.run?.cancelled // the person dismissed its question: not a result, so grey like a stop
    const result = c.delegation?.state === 'cancelled' ? L('ui.conversation.cancelled2') : c.state === 'stopped' ? L('ui.board.stoppedBeforeFinishing') : cancelled ? L('ui.board.questionCancelled2') : firstLine(c.last?.text ?? '') || (c.parts.length ? L('ui.board.teamDelivered') : L('ui.board.done3'))
    body = (
      <>
        <div className="bd-done-row"><Face agent={a} /><div className="bd-c-title">{c.title}</div><span className="time">{c.endedAt ? new Date(c.endedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : ''}</span></div>
        <div className={`bd-res ${c.state === 'stopped' || cancelled ? 'stopped' : ''}`}><Check /><span>{result}</span></div>
        <DocBoardLine artifactIds={c.replies.flatMap((r) => r.run?.artifactIds ?? [])} />
      </>
    )
  } else if (c.column === 'you') {
    // What waits on me may be a part, deep in the task: the card says who asks, and what.
    const q = c.asking ?? c
    const asker = ctx.agents.get(q.agentId)
    const approval = q.state === 'approval' ? ctx.inbox.approvals.get(q.last?.run?.approvalId ?? '') : undefined
    const question = q.state === 'question' ? ctx.inbox.questions.get(q.last?.id ?? '') : undefined
    const text = approval ? approval.why || `${approval.connectorName} · ${approval.tool}` : (question?.decisions?.[0]?.question ?? question?.text ?? q.last?.run?.question ?? '')
    body = (
      <>
        <div className="bd-c-top"><Face agent={asker} /><span className="nm">{asker?.name ?? L('ui.board.agent')}</span><span className="st">{approval ? L('ui.board.wantsApproval') : L('ui.board.asked')}</span></div>
        <div className="bd-c-title">{c.title}</div>
        {extra}
        <div className="bd-ask"><b>{asker?.name}:</b> {text}</div>
        <div className="bd-acts" onClick={stop}>
          {approval?.tool === CONNECT_ACCOUNT ? (
            // Asked to connect my own account: done in its card, which the task opens.
            <>
              <button className="bd-btn go sm" onClick={onOpen}>{L('ui.board.connectMyAccount')}</button>
              <button className="bd-btn quiet sm" onClick={() => onDecide(approval.id, 'refused')}>{L('ui.board.notNow')}</button>
            </>
          ) : approval ? (
            <>
              <button className="bd-btn go sm" onClick={() => onDecide(approval.id, 'approved')}>{L('ui.board.approve')}</button>
              <button className="bd-btn quiet sm" onClick={() => onDecide(approval.id, 'refused')}>{L('ui.board.refuse')}</button>
            </>
          ) : (
            <>
              <button className="bd-btn ink sm" onClick={onOpen}>{L('ui.board.answer2')}</button>
              {question?.decisions?.length ? <button className="bd-btn quiet sm" onClick={() => onCancel(question.id)}>{L('ui.board.cancel')}</button> : null}
            </>
          )}
          {parts > 0 && <span className="bd-of">{L('ui.board.askedOfNameReadyOfPartsDone', { name: a?.name ?? '', ready, parts })}</span>}
        </div>
      </>
    )
  } else {
    const waitLine =
      c.family.length <= 1 && c.state === 'asked-up' ? L('ui.board.askedWaitingon2', { waitingOn: c.waitingOn })
      : c.family.length <= 1 && c.state === 'other' ? L('ui.board.waitingForWaitingon2', { waitingOn: c.waitingOn })
      : undefined
    const since = workingSince(c.family)
    body = (
      <>
        <div className="bd-c-top">
          <Crew c={c} ctx={ctx} live={live} />
          <span className="nm">{crewLine(c, ctx)}</span>
          {since !== undefined && <span className="time"><Typing /><Since at={since} /></span>}
        </div>
        <div className="bd-c-title">{c.title}</div>
        {extra}
        {waitLine && <div className="bd-c-wait"><Hourglass /><span>{waitLine}</span></div>}
        {(parts > 0 || conv?.kind === 'channel') && (
          <div className="bd-c-foot">
            {parts > 0 && <span className="bd-bar" aria-label={L('ui.board.readyOfPartsPartsDone', { ready, parts })}><i style={{ width: `${Math.round((ready / parts) * 100)}%` }} /></span>}
            {parts > 0 && <span>{L('ui.board.readyOfPartsParts', { ready, parts })}</span>}
            {conv?.kind === 'channel' && <Where conv={conv} />}
          </div>
        )}
      </>
    )
  }
  return (
    <div data-card={c.id} tabIndex={0} className={cls} onClick={onOpen} aria-label={`${c.title}, ${a?.name ?? ''}`} onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onOpen())}>
      {body}
      {openRequests.map((part) => <DelegationActions key={part.id} delegation={part.delegation} board label={openRequests.length > 1 ? part.delegation?.text : undefined} />)}
    </div>
  )
}

// ---------- the open card ----------

const PILL: Record<BoardCard['column'], () => string> = { doing: () => L('ui.board.doing'), you: () => L('ui.board.needsYou'), done: () => L('ui.board.done'), stuck: () => L('ui.board.stopped3') }

const BEAT_MARK: Record<CrewMember['state'], () => string> = { working: () => L('ui.board.onIt'), you: () => L('ui.board.waitingForYou2'), waiting: () => L('ui.board.queued'), done: () => '✓', stuck: () => L('ui.board.stopped2') }

// A task's story, one line per step of the team: who asked, who split it, each part (nested when a
// part was handed on again). A line opens that agent's part, with its steps.
function Story({ task, ctx, onNav }: { task: BoardTask; ctx: Ctx; onNav: (id: string) => void }): ReactNode {
  const time = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  return (
    <ol className="bd-story">
      {storyOf(task).map((b, i) => {
        const ag = b.agentId ? ctx.agents.get(b.agentId) : undefined
        const who = b.kind === 'asked' ? (b.by?.kind === 'routine' ? L('ui.board.routineName', { name: b.by.name }) : (b.by?.name ?? '')) : (ag?.name ?? '')
        const to = ctx.agents.get(task.agentId)?.name ?? ''
        const what =
          b.kind === 'asked' ? (b.by?.kind === 'routine' ? L('ui.board.ranForTo', { to }) : L('ui.board.askedTo', { to }))
          : b.kind === 'split' ? L('ui.board.splitItIntoTitle', { title: b.title })
          : b.kind === 'delivered' ? L('ui.board.putThePartsTogetherAndDelivered')
          : b.title
        const opens = b.kind === 'part'
        const line = (
          <>
            <span className="face">{ag ? <AgentAvatar agent={ag} size={20} busy={b.state === 'working'} /> : <span className="bd-me-dot" />}</span>
            <span className="tx"><b>{who}</b> {what}</span>
            {b.kind === 'part' && <span className={`mark ${b.state}`}>{BEAT_MARK[b.state]()}</span>}
            <span className="at">{time(b.at)}</span>
          </>
        )
        return (
          <li key={`${b.cardId}:${b.kind}:${i}`} style={{ paddingLeft: `${Math.max(0, b.depth - 1) * 22}px` }} className={b.state === 'you' && b.kind === 'part' ? 'you' : ''}>
            {opens ? <button onClick={() => onNav(b.cardId)}>{line}</button> : <div>{line}</div>}
          </li>
        )
      })}
    </ol>
  )
}

function CardPanel({ c, ctx, onNav, onClose, onAgain }: { c: BoardCard; ctx: Ctx; onNav: (id: string) => void; onClose: () => void; onAgain: (c: BoardCard) => void }): ReactNode {
  const task = ctx.tasks.get(c.id)
  const team = task && task.family.length > 1 ? task : undefined
  // What waits on me may be a part of it: the decision is that part's.
  const q = task?.asking ?? c
  const a = ctx.agents.get(c.agentId)
  const conv = ctx.convs.get(c.conversationId)
  const parent = c.parent ? ctx.cards.get(c.parent) : undefined
  const request = useStore((s) => (c.requestId ? (s.messages[c.conversationId] ?? []).find((m) => m.id === c.requestId) : undefined))
  const people = useStore((s) => s.people.length > 1)
  const [showSteps, setShowSteps] = useState(!team)
  const [details, setDetails] = useState<Set<string>>(new Set())
  const [draft, setDraft] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const last = c.last
  const run = last?.run
  const approval = q.state === 'approval' ? ctx.inbox.approvals.get(q.last?.run?.approvalId ?? '') : undefined
  const question = q.state === 'question' && q.last ? ctx.inbox.questions.get(q.last.id) : undefined
  const qAgent = ctx.agents.get(q.agentId)
  const steps = stepsOf(c)
  const since = workingSince(team?.family ?? [c])
  const briefIds = c.replies.filter((r) => r.run?.brief).map((r) => r.id)
  const whole = useWholeSteps(briefIds, showSteps && briefIds.length > 0)
  const cost = costOf(c)
  const kids = c.parts.map((p) => ctx.cards.get(p)).filter((k): k is BoardCard => !!k)
  const artifacts = c.replies.flatMap((r) => r.run?.artifactIds ?? [])
  const plainQuestion = q === c && c.state === 'question' && !question?.decisions?.length
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(120, el.scrollHeight)}px`
  }, [draft])
  const send = (): void => {
    const t = draft.trim()
    if (!t) return
    sendMessage(c.conversationId, t, [], c.threadId)
    setDraft('')
    toast(L('ui.board.sentToTheAgent', { name: a?.name, hasName: a?.name != null }))
  }
  const goConversation = (): void => {
    navigate({ kind: 'conversation', id: c.conversationId, message: c.threadId ?? c.requestId ?? last?.id })
    if (c.threadId) openThread(c.threadId)
  }
  const chat: { me: boolean; text: string; id: string }[] = [
    ...(request && request.text.trim() ? [{ me: request.author.kind === 'person', text: request.text, id: request.id }] : []),
    ...c.replies.filter((r) => r.text.trim() && !(c.column === 'done' && r === last)).map((r) => ({ me: false, text: r.text, id: r.id }))
  ]
  const by = c.by.kind === 'routine' ? L('ui.board.runByTheRoutineName', { name: c.by.name }) : c.by.kind === 'agent' ? L('ui.board.askedByName', { name: c.by.name }) : L('ui.board.askedByName', { name: c.by.name })
  const where = conv ? (conv.kind === 'channel' ? L('ui.board.inName', { name: conv.name }) : L('ui.board.inTheDm')) : ''
  const working = c.column === 'doing' && c.state === 'working'
  return (
    <aside className="bd-side" role="dialog" aria-label={c.title}>
      <div className="bd-side-body">
        <div className="bd-side-top">
          {team ? (
            <>
              <span className="bd-crew big">{team.crew.map((m) => <span key={m.agentId} className="bd-crew-face"><AgentAvatar agent={ctx.agents.get(m.agentId) ?? { name: '?', color: 'graphite' }} size={30} busy={m.state === 'working'} /></span>)}</span>
              <div><b>{names(team.crew.map((m) => ctx.agents.get(m.agentId)?.name ?? ''))}</b><small>{L('ui.board.familycountPartsFamilycount2Done', { familyCount: team.family.length - 1, familyCount2: team.family.slice(1).filter((k) => k.column === 'done').length })}</small></div>
            </>
          ) : (
            <>
              <Face agent={a} size={44} busy={working} />
              <div><b>{a?.name}</b><small>{a?.role}</small></div>
            </>
          )}
          <span className="bd-grow" />
          <span className={`bd-pill ${c.column}`}>{PILL[c.column]()}</span>
          <button className="bd-icon-btn" onClick={onClose} aria-label={L('ui.board.close')}>✕</button>
        </div>
        {parent && <div className="bd-crumb">↳ {L('ui.board.partOf')} <button onClick={() => onNav(parent.id)}>{parent.title}</button> · {ctx.agents.get(parent.agentId)?.name}</div>}
        <h3>{c.title}</h3>
        <div className="bd-by">
          {by} · {where} · {ago(c.at)}
          {since !== undefined && <> · {L('ui.board.workingFor')} <Since at={since} /></>}
        </div>

        {approval && <div className="bd-box">{q !== c && <div className="bd-box-who">{L('ui.board.nameAsks', { name: qAgent?.name ?? '' })}</div>}<ApprovalCard approval={approval} /></div>}
        {question && q.last && (
          <div className="bd-box">
            <QuestionCard id={q.last.id} agentName={qAgent?.name} {...(qAgent ? { agentId: qAgent.id } : {})} {...(question.conversationId ? { conversationId: question.conversationId } : {})} {...(question.context ? { context: question.context } : {})} askedTo={question.askedTo} question={question.text} {...(question.decisions ? { decisions: question.decisions, ...(question.answers ? { answers: question.answers } : {}) } : {})} answered={false} inbox />
          </div>
        )}
        {c.column === 'stuck' && run?.error && <div className="bd-box bad"><b>{c.state === 'paused' ? L('ui.board.paused') : L('ui.board.stopped4')}</b> {run.error}</div>}

        {c.column === 'done' && (
          <>
            <div className="bd-sec">{L('ui.board.result')}</div>
            <div className="bd-reply">{last?.text.trim() ? <ReplyText text={last.text} /> : <p>{c.state === 'stopped' ? L('ui.board.stoppedBeforeFinishing2') : L('ui.board.doneWithNoTextInTheReply')}</p>}</div>
          </>
        )}
        {artifacts.length > 0 && <div className="bd-outs">{artifacts.map((id) => <ArtifactCard key={id} id={id} />)}</div>}

        {team ? (
          <>
            <div className="bd-sec">{L('ui.board.history')}</div>
            <Story task={team} ctx={ctx} onNav={onNav} />
          </>
        ) : kids.length > 0 && (
          <>
            <div className="bd-sec">{L('ui.board.teamKidscountOfKidscount2', { kidsCount: kids.filter((k) => k.column === 'done').length, kidsCount2: kids.length })}</div>
            <div className="bd-tree">
              {kids.map((k) => {
                const ka = ctx.agents.get(k.agentId)
                return (
                  <button key={k.id} onClick={() => onNav(k.id)}>
                    <Face agent={ka} size={30} />
                    <span className="tx"><b>{k.title}</b><small>{ka?.name} · {statusOf(k, ctx)}</small></span>
                    <span className={`bd-pill ${k.column}`}>{PILL[k.column]()}</span>
                  </button>
                )
              })}
            </div>
          </>
        )}

        {(steps.length > 0 || c.state === 'parts') && !showSteps && (
          <button className="bd-sec bd-sec-btn" onClick={() => setShowSteps(true)}>› {L('ui.board.nameSStepsStepscount', { name: a?.name ?? '', stepsCount: steps.length })}</button>
        )}
        {(steps.length > 0 || c.state === 'parts') && showSteps && (
          <>
            <div className="bd-sec">{L('ui.board.steps')}</div>
            {briefIds.length > 0 ? <StepsLoading failed={whole.failed} retry={whole.retry} /> : <ul className="bd-tl">
              {steps.map((s, i) => {
                const key = `${s.replyId}:${s.id ?? i}`
                const more = [s.input, s.output && `→ ${s.output}`, s.detail, s.error].filter(Boolean).join('\n')
                const isLive = s.status === 'running' && working
                return (
                  <li key={key} className={s.status === 'error' ? 'error' : s.status === 'done' ? 'done' : isLive ? 'live' : ''}>
                    <span className="pt"><i /></span>
                    <span className="lbl">
                      {s.label}
                      {s.note && <span className="note">{s.note}</span>}
                      {more && <button className="more" onClick={() => setDetails((d) => { const n = new Set(d); if (n.has(key)) n.delete(key); else n.add(key); return n })}>{details.has(key) ? L('ui.board.hideDetails') : L('ui.board.seeDetails')}</button>}
                      {more && details.has(key) && <pre>{more}</pre>}
                    </span>
                    <span className="dur">{isLive ? L('ui.board.now') : s.ms ? span(s.ms) : ''}</span>
                  </li>
                )
              })}
              {c.state === 'parts' && <li><span className="pt"><i /></span><span className="lbl" style={{ color: 'var(--text)' }}>{L('ui.board.waitingOnTheTeamsParts')}</span><span className="dur" /></li>}
            </ul>}
          </>
        )}

        <div className="bd-sec">{L('ui.board.inTheConversation')}</div>
        <div className="bd-chat">
          {chat.map((m) => (m.me ? <div key={m.id} className="bd-bub me">{m.text}</div> : <div key={m.id} className="bd-bub it"><Face agent={a} /><span>{m.text}</span></div>))}
          {working && <div className="bd-bub it"><Face agent={a} busy /><span className="bd-shimmer">{liveStep(c) ?? L('ui.board.thinking2')}…</span></div>}
        </div>
        {a && c.column !== 'stuck' && (!question || plainQuestion) && (
          <>
            <div className="bd-composer">
              <textarea ref={area} rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} placeholder={plainQuestion ? L('ui.board.answerName', { name: a.name }) : L('ui.board.writeToName', { name: a.name })} aria-label={L('ui.board.writeToTheAgent')} />
              <button onClick={send} disabled={!draft.trim()} aria-label={L('ui.board.send')}><Send /></button>
            </div>
            <div className="bd-hint">{plainQuestion && !people ? L('ui.board.yourAnswerGoesToTheConversation') : c.threadId ? (c.column === 'done' ? L('ui.board.askForAChangeItGoesToThe') : L('ui.board.changeCourseWithoutStopping')) : L('ui.board.goesToTheConversationAsYour', { where: where.replace(/^(em|na|in) /, ''), hasWhere: !!where.replace(/^(em|na|in) /, ''), where2: where.replace(/^in (the )?/, ''), hasWhere2: !!where.replace(/^in (the )?/, '') })}</div>
          </>
        )}
      </div>
      <div className="bd-side-foot">
        <span className="cost">{span(cost.ms)}{cost.tokens ? ` · ${tokenWords(cost.tokens)} tokens` : ''}</span>
        <DelegationActions delegation={c.delegation} board />
        {working && last && <button className="bd-btn quiet danger" onClick={() => stopRun(last.id)}>{L('ui.board.stop')}</button>}
        {c.column === 'stuck' && last && (c.state === 'paused' || canContinue(run!) ? <button className="bd-btn soft" onClick={() => continueRun(last.id)}>{L('ui.board.continue')}</button> : RETRYABLE.has(run!.status) && <button className="bd-btn soft" onClick={() => retryRun(last.id)}>{L('ui.board.tryAgain')}</button>)}
        {c.column === 'done' && !c.parent && <button className="bd-btn soft" onClick={() => onAgain(c)}>{L('ui.board.doItAgain')}</button>}
        <button className="bd-btn ink" onClick={goConversation}>{L('ui.board.openInTheConversation')}</button>
      </div>
    </aside>
  )
}
