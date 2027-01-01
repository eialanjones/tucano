// What the board's screens read. Built by the core for one person: what they may not see is not here.
import type { BoardNow } from '../board-now'
import type { PersonGuide } from '../person-guide'
import type { FlowLane, FlowPlanAsk } from './plan'
import type { Block, FlowTurn } from './rules'
import type { FieldValue, FlowAccess, FlowAgentState, FlowBoard, FlowEvent, FlowFocus, FlowIcon, FlowProject, FlowRole, FlowRunState, FlowWait, FlowFree } from './types'

export type FlowNames = Record<string, { name: string; agent?: true; gone?: true }> // everyone quoted in the answer
// Why a card isn't moving. The Block's own reasons, plus what only a screen needs.
export type FlowWhy = Block | { why: 'quiet' } | { why: 'no_lead' } | { why: 'with_person'; who: string } | { why: 'no_agent' }

export interface FlowBoardRow { id: string; name: string; icon?: FlowIcon; role: FlowRole; open: number; withMe: number }
export interface FlowBoards {
  boards: FlowBoardRow[]
  canCreate: boolean
  archived: { id: string; name: string; icon?: FlowIcon; at: number }[] // only those this person runs
}

export interface FlowRun {
  agentId: string
  state: FlowRunState
  why?: FlowWhy
  at?: number // working: since when; stuck: since when; resting: when it is tried again; next: the earliest it starts
  to?: string // asked: the person it waits for
  stuck?: 'backs' | 'asks' | 'rounds' | 'broke' | 'stopped' | 'stalled' // stuck: how it got there
}
export interface FlowTile {
  id: string
  stageId: string
  title: string
  position: number
  askedBy: string
  createdAt: number
  stageAt: number
  doneAt?: number
  archivedAt?: number
  draft?: true
  suggestedBy?: string
  typeId?: string
  categoryId?: string
  projectId?: string
  lead?: string
  people: string[]
  helpers?: string[] // others with an open subtask here
  urgent?: true
  dueAt?: number
  vals?: Record<string, FieldValue>
  after?: string[] // still open cards that come first
  frees?: number // open cards that wait for this one
  steps?: [done: number, total: number]
  notes?: number
  docs?: number
  tokens?: number // raw tokens its replies took
  you?: { who: string; what: string; for?: 'ok' | 'steps'; to?: string }
  mine?: 'ok' | 'step_ok' | 'question' | 'steps' // it is with the reader, and for what (first that applies, in this order)
  waits?: { text: string; until?: number } // all that is open waits: the wait that ends first
  turn?: FlowTurn // where it stands in its stage; none once finished
  lane?: FlowLane // with the plan on: its lane, its front's place and its own in it
  front?: number
  spot?: number
  runs?: FlowRun[]
  why?: FlowWhy // no agent on it and none coming: why
  whyAgent?: string // the agent that `why` is about, when it is about one
}

export type FlowBoardSeen = Omit<FlowBoard, 'access'> & { access?: FlowAccess } // access: only for who runs it
export interface FlowProjectSum { done: number; total: number; cards: number; open: number; late: number; waiting: number; mine: number; working: number; tokens?: number; today?: number } // `today`: of `done`, only in the plan
export interface FlowProjectRow extends Omit<FlowProject, 'why' | 'doneWhen' | 'outOfScope'> { sum: FlowProjectSum }
export interface FlowBoardView {
  at: number // the core's clock when it was read
  board: FlowBoardSeen
  role: Exclude<FlowRole, 'none'>
  tiles: FlowTile[]
  projects: FlowProjectRow[]
  agents: FlowAgentState[]
  now: Pick<BoardNow, 'doing' | 'closed' | 'hold' | 'braked' | 'next' | 'nextAt'>
  quiet?: true // the app's quiet hours are on
  workers: string[] // people and agents who may hold a card here
  away: number // cards in the archive
  tokensSince?: number // from when cards' tokens are counted; none: from their start
  names: FlowNames
}

export interface FlowCardRef { id: string; title: string; stageId: string; settled?: true; archived?: true }
export interface FlowStepView {
  id: string
  title: string
  notes?: string
  who?: string
  stageId?: string
  dueAt?: number
  ok?: true
  wait?: FlowWait & { over?: true; label?: string } // over: its time or cause came; label: the card or subtask it names
  mine?: 'do' | 'answer'
  doneAt?: number
  doneBy?: string
  result?: string
  files?: { id: string; name: string }[] // only those this person may open
  guide?: PersonGuide
}
export type FlowDocView = { id: string; stepId?: string; at: number } & (
  | { kind: 'link'; by: string; url: string; name: string }
  | { kind: 'doc'; by: string; docId: string; name: string; summary: string; folderId: string; updatedAt: number; trashed?: true }
  | { kind: 'hidden' }) // the reader may not open it: neither what it is nor who hung it
export interface FlowTalkRow { id: string; at: number; by: string; text: string; stepId?: string; own?: true }
export interface FlowWorkView {
  agentId: string
  state: 'going' | 'waiting' | 'back' | 'ended'
  startedAt: number
  endedAt?: number
  said?: { text: string; at: number }
  stuck?: 'backs' | 'asks' | 'rounds' | 'broke' | 'stopped' | 'stalled'
  open?: { conversationId: string; messageId: string } // only for who may open that conversation
}
// A question an agent has open. `text` and `questionId` only for who it is for, or whose request it was working on.
export interface FlowAsk { agentId: string; to: string; at: number; kind: 'question' | 'approval'; questionId?: string; text?: string; mine?: true }

export interface FlowCardView {
  at: number
  boardId: string
  role: Exclude<FlowRole, 'none'>
  away?: true // archived, or finished over 7 days ago: read-only until brought back
  tile: FlowTile
  description?: string
  createdBy?: string
  shared?: true // only for who asked for the card: others changed it since
  steps: FlowStepView[]
  talk: FlowTalkRow[]
  docs: FlowDocView[]
  events: FlowEvent[] // the last 60, newest first
  works: FlowWorkView[] // newest first, 10 at most
  asks: FlowAsk[]
  before: FlowCardRef[] // depends on
  next: FlowCardRef[] // depend on this one
  project?: { id: string; name: string }
  can: { answer: boolean; askedBy: boolean; delete: boolean; stop: boolean; start: boolean }
  names: FlowNames
}

export interface FlowProjectView {
  at: number
  boardId: string
  role: Exclude<FlowRole, 'none'>
  project: FlowProject
  sum: FlowProjectSum
  tiles: FlowTile[] // every open card, and the 100 that finished or were archived last
  more?: number // how many finished or archived ones are not here; `sum` counts them
  talk: FlowTalkRow[]
  docs: FlowDocView[]
  events: FlowEvent[] // the last 60, newest first
  names: FlowNames
}
export interface FlowAway { tiles: FlowTile[]; more?: number; names: FlowNames } // more: pass it as `before` for the next page
export type FlowFound = { boardId: string; cardId: string; stepId?: string } | { boardId: string; projectId: string } | null
export interface FlowHits { cards: string[]; away: number } // away: how many more match in the archive

// ---------- the plan's tab ----------

export interface FlowPlannerSeen {
  state: 'none' | 'idle' | 'working' | 'asking' | 'failed'
  id?: string // the board's planner
  at?: number
  why?: string
  conversationId?: string // only for who may open it
}
export interface FlowFrontSeen {
  projectId: string
  name: string
  color?: string
  level: 'now' | 'next'
  lead?: string
  why: string
  doneWhen?: string
  sum: FlowProjectSum // every card of the front, the finished ones too
  cardIds: string[] // open ones, in the plan's order
}
export interface FlowPlanVersion { id: string; at: number; by: string; why: string; state: 'proposed' | 'active' | 'old'; small?: true; undo?: true }
// One day of the board, against the days before the plan was turned on. `added`: new subtasks and things found on the way,
// per 100 subtasks done; `agents`: the median of agents on each card finished.
export interface FlowDayStats { day: string; finished: number; agents?: number; added?: number }
export interface FlowPlanView {
  at: number
  boardId: string
  role: Exclude<FlowRole, 'none'>
  mode: FlowFocus['mode']
  planner: FlowPlannerSeen
  // The one shown: a proposal waiting for a yes, else the one followed. `holds`: an earlier one is followed meanwhile.
  plan?: { id: string; proposed?: true; holds?: true; by: string; why: string; since: number }
  fronts: FlowFrontSeen[]
  loose: string[] // open cards for later that no front names
  shelf: { cardId: string; why?: string }[]
  dated: { cardId: string; until?: number; why?: string }[]
  ahead: string[] // go before the plan's order
  waiting: { cardId: string; who?: string; what?: string }[]
  outside: number // cards of agents the plan leaves out
  cleanUp: { kind: 'archive' | 'merge'; cardId: string; into?: string; why: string }[]
  asks: FlowPlanAsk[]
  free: FlowFree[] // what the planner decides alone
  allowed: { cardId: string; what: string; by?: string }[] // may be done without asking again; `by`: who said yes to it
  versions: FlowPlanVersion[]
  tokens: number
  tokensSince?: number
  shadow: { agentId: string; today?: string; planned?: string }[] // observing: each agent's first card, now and by the plan
  days: FlowDayStats[] // newest first; the first is today
  base?: Omit<FlowDayStats, 'day'>
  fell?: true // fewer cards finished two days in a row
  tiles: FlowTile[] // every card named above
  names: FlowNames
}

// The answer of every write. Never the core's own OpResult: that one carries whole sessions.
export interface FlowDone {
  id?: string // what was made: a card, a stage, a type, a project…
  ids?: string[] // new subtasks, in order
  boardId?: string
  eventId?: string // a move: what undoes it
  stopped?: number // agents that were at work and stopped
  openSteps?: number // finished with subtasks left
  missing?: string[] // field ids the stage it left asked for and that are empty
  full?: true // the stage it went to is over its limit
  noLeads?: number // cards left with no one
  running?: number // cards whose agent lost access and finishes what it is doing
  version?: number // the board's rules after this change: what the next edit is made on
  moved?: number // cards that went to another stage with the one taken away
  finished?: number // of them, those that finished by it
  unwaited?: number // subtasks that no longer wait for one that would only come later
  access?: { id: string; was: FlowRole; now: FlowRole }[] // whose place on the board changed
  changed?: string[] // what an edit really changed, by the card's own keys ('vals': its fields; 'draft': the text is a person's now)
  unlinked?: string[] // cards it no longer waits for: each would have waited for the other
  dates?: { start?: string; end?: string } // the project's own dates aren't the ones asked: what they became
  pushed?: { id: string; start?: string; end?: string }[] // projects whose dates moved along
  block?: FlowWhy // asked to start by hand, and it can't yet
}

// ---------- what the screens send, inside a call ----------

export interface FlowStepInput { title: string; notes?: string; who?: string; stageId?: string; dueAt?: number; ok?: boolean }
export interface FlowDocInput { docId?: string; url?: string; name?: string } // one of the app's, or a link
export interface FlowMilestoneInput { name: string; date: string }
// `about`: the card or subtask it waits for ('task'), else who or what; `until`: ISO, with its zone.
export interface FlowWaitInput { kind: Exclude<FlowWait['kind'], 'person'>; about?: string; until?: string; text?: string }
export interface FlowAccessInput { base?: FlowAccess['base']; people?: Record<string, FlowRole | null>; agentBase?: FlowAccess['agentBase']; agents?: Record<string, FlowRole | null> }
