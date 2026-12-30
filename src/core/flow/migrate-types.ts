// What the migration is told and what it has to say afterwards (migrate-report.ts puts it in words).
import type { BoardSetup } from './migrate-board'

export interface MigrateOptions {
  // Agents by name or @handle. One that isn't found, or could be two, stops the migration.
  reviewers?: string[] // who works in the check; unset: the old board's list of checkers, or else the two its settings name
  publisher?: string // unset: the team's release manager
  admins?: string[] // agents that run the board
  noAccess?: string[] // agents left out of it: their open work goes where an archived agent's does
  admin?: string // a person's id; unset: the owner
  setup?: BoardSetup
  // 'majority': with more than half of a card's open tasks, the publisher leads it like anyone else. Unset: 'never'.
  publisherLeads?: 'majority' | 'never'
}

export interface AgentShare {
  name: string
  n: number
}
export interface CardFact {
  id: string
  title: string
  owner: string // the person's id
  stage: string
  lead?: string
  open: number
  done: number
  urgent: boolean
  waiting: boolean // nothing on it can go on now
  you?: string // who it waits on, and for what
  suggestion: boolean
  archived: boolean
  loose: boolean // it was a task with no card
  agents: AgentShare[] // who had open tasks on it before
}
export interface Report {
  at: number
  skipped?: { migratedAt: number }
  confere: boolean
  problems: string[]
  counts: { label: string; old: number; new: number }[]
  extra: { label: string; n: number }[] // made by the migration, with no old counterpart
  people: Record<string, string> // id -> name, for the sections of each person
  admin: string
  access: { name: string; role: string }[]
  reviewers: string[]
  publisher?: string
  checkers: string[]
  stages: { name: string; people: string[]; from: string }[] // who works where, and who said so
  admins: string[] // agents
  out: string[] // agents with no access
  leftWork: { from: string; card: string; step: string; owner: string; to?: string }[] // open work of the ones with no access
  cards: CardFact[]
  redistributed: { from: string; to?: string; title: string; owner: string }[]
  staged: { agent: string; stage: string; card: string; step: string; doing: boolean }[]
  kept: { agent: string; card: string; step: string }[]
  pulledBack: { card: string; stage: string }[]
  links: { after: { card: string; on: string }[]; waits: { card: string; step: string; on: string }[]; left: { card: string; on: string }[]; inside: number; gone: number; appended: number }
  publisherHeavy: { title: string; owner: string; n: number; of: number; lead?: string }[] // the publisher has more than half
  goals: { title: string; state: string }[]
  odd: { kind: string; card: string; owner: string; detail: string }[] // what didn't fit, or has no place on the new board
}
