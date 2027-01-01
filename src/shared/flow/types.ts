// The board ("Quadro") and its roadmap. The card is the unit: its stage, who leads it and what holds it are written on
// it, never worked out from its steps. Steps are the card's checklist, handed to its lead all together.
// `who` is always an id: a person's or an agent's (both are uuids; the reader looks it up).
import type { BoardHold } from '../board-now'
import type { BoardPlan } from '../board-hours'
import type { GuideSource, PersonGuide } from '../person-guide'
import type { Rhythm, TrainPr, WaitKind } from '../types'
import type { FlowRun } from './view'

// ---------- the board and its rules ----------

export type FlowRole = 'admin' | 'edit' | 'view' | 'none'
// `base` and `agentBase`: the people and the team's agents not listed.
export interface FlowAccess {
  base: Exclude<FlowRole, 'admin'>
  people: Record<string, FlowRole>
  agentBase: Exclude<FlowRole, 'admin'>
  agents: Record<string, FlowRole>
}
export type FlowIcon = { k: 'sym'; v: string; c: string } | { k: 'emoji'; v: string } | { k: 'img'; v: string } // img: a small data URL
export interface FlowStage {
  id: string
  name: string
  color: string
  start?: true // new work comes in here; a board has at least one
  done?: true // where work ends; exactly one, always last
  people: string[] // who works here; empty: anyone on the board
  guide: string // what to do here
  exit: string // it only leaves when…
  need: string[] // field ids to fill before it leaves
  ok?: true // waits for the ok of the person who asked for the card
  assign?: true // on arrival the card goes to who works here
  other?: true // a check: whoever did the card can't be the one here, and no agent takes a card past it
  limit: number // cards that fit; 0: no limit
  hold: boolean // full: agents wait for room (false: only a warning)
  each: number // cards one agent works on here at a time; 0: no limit
  paused?: { at: number; until: number | null } // nobody starts here; what is running ends, and cards may still arrive
}
export interface FlowType { id: string; name: string; icon: FlowIcon; hint: string }
export interface FlowCategory { id: string; name: string; color: string }
export const FIELD_KINDS = ['text', 'choice', 'yesno', 'number', 'money', 'date', 'link', 'person'] as const
export type FieldKind = (typeof FIELD_KINDS)[number]
export interface FlowField { id: string; name: string; kind: FieldKind; options: string[]; hint: string; show: boolean }
export type FieldValue = string | number | boolean
// The hours and the pace, the same model the settings had (board-hours.ts, board-now.ts), now one per board.
export interface FlowPace { rhythm: Rhythm; plan: BoardPlan; hold: BoardHold | null }

// The weekly plan's switch, per board. Only 'on' changes anything. `out`: agents outside the plan.
// `first`: stages whose cards go ahead of the plan (client service).
export interface FlowFocus { mode: 'off' | 'shadow' | 'on'; planner?: string; out: string[]; autoFrom?: number; first?: string[]; free?: FlowFree[] } // free: what a person let the planner decide by itself

export interface FlowBoard {
  id: string
  name: string
  icon?: FlowIcon
  guide: string // the rules for the whole board, read by agents when they use it
  stages: FlowStage[]
  types: FlowType[]
  categories: FlowCategory[]
  fields: FlowField[]
  multi?: true // steps may be split among agents; unset: the lead does them all, unless someone gives one away by hand
  access: FlowAccess
  pace: FlowPace
  focus?: FlowFocus
  position: number
  createdAt: number
  createdBy: string
  archivedAt?: number
  version: number // goes up on every change of the rules: an agent is told them again when they changed
}

// ---------- the work ----------

export interface FlowCard {
  id: string
  boardId: string
  stageId: string
  askedBy: string // the person whose request it is: agents work on it in their name
  title: string
  description?: string
  draft?: true // the description was written by an agent and no person has touched it
  typeId?: string
  categoryId?: string
  projectId?: string
  lead?: string // who took it: the one responsible
  pinned?: true // a person chose the lead: no colleague takes it from the queue. One an agent chose isn't
  people: string[] // who else takes part, the lead left out
  urgent?: true
  urgentAt?: number // since when it is urgent
  dueAt?: number
  vals: Record<string, FieldValue> // by field id
  // `for`: 'ok' the stage waits for it; 'steps' worked out from the steps, and gone with them; unset: someone asked them.
  // `to`: the stage it goes to once they say ok.
  you?: { who: string; what: string; at: number; for?: 'ok' | 'steps'; to?: string } // the whole card waits on a person: an ok, or all that is left is theirs
  suggestedBy?: string // an agent's suggestion: nothing starts until a person says yes
  did: string[] // agents that worked on it in earlier stages (FlowStage.other)
  maker?: string // who led it when it left the work for a check: it goes back to them
  shared?: true // someone other than askedBy changed what is asked: the agent works with the team's access only
  after: string[] // cards of the same board that come first
  position: number
  createdAt: number
  createdBy?: string // the agent that made it
  stageAt: number // since when it is in this stage
  reseat?: true // its stage changed hands while the lead was at work: seated again when that session ends
  askerOut?: true // who asked for it can't see the board any more, and the board's admins heard
  halt?: { at: number; agents: string[]; all?: true } // a person stopped the work here: these agents wait to be told to go on; `all`: no other begins either
  given?: FlowGiven // who gave it to the person who leads it
  fell?: FlowFell // who asked for it left the team: what waited for them then is with who asks now
  // Came back or arrived with nobody to have it, and whether the board's admins heard. 'back': they had, before someone took it and let go.
  noLead?: 'new' | 'told' | 'back'
  took?: { at: number; noLead: 'new' | 'told' | 'back' } // the person who leads it took it while it had nobody; `noLead`: as it was then
  doneAt?: number
  archivedAt?: number
  ready?: FlowReady // prepared: it may start. An agent never changes it
  lane?: { k: 'now' | 'dated' | 'later' | 'shelf'; at: number; by: string; why?: string; until?: number }
  ordered?: true // a person told an agent to do it: it doesn't wait to be prepared
  stalled?: { n: number; since: number } // turns that only changed a wait; since the first of them
}
// When it is done, and what is already authorized (`by`: who said so, `ref`: where).
export interface FlowReady { doneWhen: string; allowed: FlowAllowed[]; at: number; by: string }
// `kind`: one of the five a person has to have said yes to, unless the board lets the planner decide it (FlowFocus.free); `ref`: the message where they did.
export const SENSITIVE = ['delete', 'money', 'access', 'price', 'message'] as const
export type FlowSensitive = (typeof SENSITIVE)[number]
// What needs a person's yes until one of them lets the planner decide it: nothing here has to stay that way. 'plan': a new
// plan holds at once; 'clean': the cards it says to archive or join go at once.
export const FREE = ['plan', 'clean', ...SENSITIVE] as const
export type FlowFree = (typeof FREE)[number]
export interface FlowAllowed { what: string; kind?: FlowSensitive; by?: string; ref?: string }
// Someone else put it with a person: only then are they told. Unset: they took it themselves, or an agent has it.
// `by` 'app': it came to them by itself (who had it left the team, a stage changed hands); `from`: who had it, when they left.
// `to`: on a step with no name, who led the card then: it is given to them only.
export interface FlowGiven { by: string; at: number; from?: string; to?: string }
// What is with someone although no one put their name on it: who had it left, or can't work here any more.
export interface FlowFell { to: string; at: number; from: string }
export interface FlowWait {
  kind: WaitKind | 'person' // person: an answer or an ok from `about`; only this step stops for it
  text: string
  until?: number // comes back by itself then
  about?: string // who or what: a card, a step, an agent or a person
  since: number
  rounds?: number // times it came back and went on waiting
  prs?: TrainPr[] // the changes it waits for: news of them ends it. For the core and the agents, never for a screen
  news?: true // the app ended it for what it read of them: never extended by itself
  unread?: number // since when they could not be read, while the app keeps extending it
  held?: number // when the app first put its time off for the news: after a few days the agent is called
}
export interface FlowStep {
  id: string
  cardId: string
  title: string
  notes?: string
  who?: string // unset: the card's lead
  given?: FlowGiven // who gave it to the person in `who`
  fell?: FlowFell // who does it while the one in `who` can't, or since that one was deleted
  stageId?: string // done when the card gets to this stage, by who works there; unset: before the first check
  dueAt?: number
  wait?: FlowWait
  doneAt?: number
  doneBy?: string
  doneIn?: string // the stage the card was in then: a step finished during a check is not work on the card
  result?: string
  ok?: true // when its agent finishes, the person who asked for the card has to say ok
  repeated?: true // closed because it repeated another one
  artifactIds?: string[] // what was handed in with it
  position: number
  createdAt: number
  guide?: PersonGuide // how a person does it
  guideFrom?: GuideSource
}
// One agent's session on a card: one start message, every step that is theirs, one thread.
export interface FlowWork {
  id: string
  cardId: string
  agentId: string
  stageId: string // the stage it was started in
  messageId: string // the start message: the replies hang on it
  state: 'going' | 'waiting' | 'back' | 'ended' // back: its turn ended with the card where it was; its agent goes on later
  startedAt: number
  endedAt?: number
  said?: { text: string; at: number } // the last word on where it stands
  backs: number // turns in a row that ended with nothing done
  prs?: TrainPr[]
  version?: number // the board's version it was told

  // The engine's (src/core/flow/engine*.ts), saved here so a restart forgets nothing.
  sent?: FlowSent // the last thing the app asked of it
  asks?: number // times in a row it was asked with no progress
  turnAt?: number // when its last turn ended
  seen?: FlowSeen // the card as that turn left it: what has to change for it to be told again
  asked?: true // a question or an approval of its is open with a person
  restUntil?: number // its last reply broke, the message was lost, or it is out of its plan: nothing is sent before this
  broke?: number // turns in a row that broke
  stuck?: { at: number; told: string; why: 'backs' | 'asks' | 'rounds' | 'broke' | 'stopped' | 'stalled' } // nothing more until the card changes
  again?: 'due' | 'used' // a turn left ready steps: called once more at once, then at the normal pace
  cut?: number // someone else ended it then: a reply of before that must not run again
}

// What counts as progress on a card: a note alone doesn't.
export interface FlowMark { stage: string; done: string[]; waits: string[]; you: string }
export interface FlowSent {
  id: string // the message
  at: number
  kind: 'start' | 'again' | 'nudge' | 'back' | 'wait' | 'answer'
  mark: FlowMark
  heard?: true // a reply to it showed up
  // A start: the card before it and as it left it, to put it back if the message never showed up.
  was?: Pick<FlowCard, 'stageId' | 'lead' | 'did' | 'maker' | 'position' | 'stageAt' | 'pinned' | 'given'>
  left?: { stageId: string; lead?: string }
}
export interface FlowSeen { stage: string; ready: string[]; open: number; you: boolean; full: boolean }

// ---------- what a screen shows of the engine ----------

export type FlowRunState = 'working' | 'asked' | 'resting' | 'stuck' | 'waiting' | 'next' | 'held'
export interface FlowCardState extends FlowRun { cardId: string }
export interface FlowAgentState {
  agentId: string
  state: 'working' | 'waiting' | 'resting' | 'stuck' | 'free'
  cardId?: string // the card that state is about
  nextCardId?: string
  nextAt?: number // the pace's gap between cards
}
export interface FlowState { cards: FlowCardState[]; agents: FlowAgentState[] }

// ---------- the roadmap ----------

export interface FlowMilestone { id: string; name: string; date: string; done?: true }
export interface FlowProject {
  id: string
  boardId: string
  name: string
  categoryId?: string
  lead?: string
  start?: string // yyyy-mm-dd
  end?: string
  why?: string
  doneWhen?: string
  outOfScope?: string
  milestones: FlowMilestone[]
  after: string[] // projects that end first
  position: number
  createdAt: number
  doneAt?: number
}

// ---------- what hangs on them ----------

// Unset stepId: about the whole card. A project's notes are its news and what was learned; stepId there: in which work.
export type FlowPlace = ({ cardId: string } | { projectId: string }) & { stepId?: string }
export type FlowNote = FlowPlace & { id: string; at: number; by: string; text: string }
export type FlowDocRow = FlowPlace & { id: string; docId?: string; url?: string; name?: string; by: string; at: number }
// What happened, for the card's history and the roadmap's news. `what` is a key the screen puts in words.
export interface FlowEvent {
  id: string
  boardId: string
  cardId?: string
  projectId?: string
  at: number
  by: string
  what: string
  data?: Record<string, unknown>
}
