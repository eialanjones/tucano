// The old board as the migration reads it: plain SQL, so it also works on a bare copy of the database that has only the
// board's tables. A column a build never made reads as unset.
import type { DatabaseSync } from 'node:sqlite'
import type { Priority } from '../../shared/cards'
import type { BoardHold } from '../../shared/board-now'
import type { BoardPlan } from '../../shared/board-hours'
import type { GuideSource, PersonGuide } from '../../shared/person-guide'
import type { Delivery } from '../../shared/goals'
import type { Rhythm, Task, TaskState, WorkProgress } from '../../shared/types'

type Row = Record<string, unknown>

export type OldTask = Task
export interface OldCard {
  id: string
  owner: string
  epicId?: string
  title: string
  description?: string
  draft?: true
  priority?: Priority
  position: number
  createdAt: number
  createdBy?: string
  archivedAt?: number
}
export interface OldEpic {
  id: string
  goalId: string
  owner: string
  title: string
  why?: string
  doneWhen?: string
  outOfScope?: string
  agentId?: string
  bet?: number
  priority?: Priority
  position: number
  state: string
  createdAt: number
  doneAt?: number
}
export interface OldAgent {
  id: string
  name: string
  handle?: string // unset: a copy with no such column
  role: string
  active: boolean // takes work on the new board: not archived, deleted nor Tuca, and not left out of it
  out?: true // on the team, with no access to the new board
}
export interface OldPerson {
  id: string
  name: string
  role: string
  removed: boolean
}
export interface OldBoard {
  tasks: OldTask[]
  cards: OldCard[]
  epics: OldEpic[]
  epicNotes: { id: string; epicId: string; taskId?: string; at: number; text: string; by: string }[]
  cardNotes: { id: string; cardId: string; at: number; by: string; text: string }[]
  cardDocs: { id: string; cardId?: string; taskId?: string; epicId?: string; docId?: string; url?: string; name?: string; by: string; at: number }[]
  goals: { title: string; state: string }[]
  agents: OldAgent[]
  people: OldPerson[]
  settings: {
    rhythm?: Rhythm
    boardPlan?: BoardPlan
    boardHold?: BoardHold | null
    boardCheckers?: { id: string }[]
    rhythmReviewer?: string | null
    rhythmSiteReviewer?: string | null
  }
}

const has = (db: DatabaseSync, table: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
export const rowsOf = (db: DatabaseSync, table: string, order = 'rowid'): Row[] => (has(db, table) ? (db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Row[]) : [])

const str = (v: unknown): string => String(v ?? '')
const opt = <K extends string>(key: K, v: unknown): Partial<Record<K, string>> => (typeof v === 'string' && v ? ({ [key]: v } as Record<K, string>) : {})
const num = <K extends string>(key: K, v: unknown): Partial<Record<K, number>> => (v === null || v === undefined || v === '' ? {} : ({ [key]: Number(v) } as Record<K, number>))
// A bad value leaves the field out, like the app reading it does.
function json<T>(v: unknown, ok: (x: T) => boolean): T | undefined {
  if (typeof v !== 'string') return undefined
  try {
    const x = JSON.parse(v) as T
    return x && ok(x) ? x : undefined
  } catch {
    return undefined
  }
}

function toTask(r: Row): OldTask {
  const progress = json<WorkProgress>(r['progress'], (p) => typeof p.text === 'string' && typeof p.at === 'number')
  const delivery = json<Delivery>(r['delivery'], (d) => typeof d.text === 'string')
  const guide = json<PersonGuide>(r['guide'], (g) => Array.isArray(g.steps))
  const guideFrom = json<GuideSource>(r['guide_from'], (g) => typeof g === 'object')
  return {
    id: str(r['id']),
    owner: str(r['owner']),
    title: str(r['title']),
    position: Number(r['position']),
    createdAt: Number(r['created_at']),
    ...opt('notes', r['notes']),
    ...opt('agentId', r['agent_id']),
    ...opt('personId', r['person_id']),
    ...opt('cardId', r['card_id']),
    ...opt('epicId', r['epic_id']),
    ...opt('result', r['result']),
    ...opt('suggestedBy', r['suggested_by']),
    ...opt('createdBy', r['created_by']),
    ...opt('workMessageId', r['work_message_id']),
    ...opt('startedBy', r['started_by']),
    ...opt('blockedBy', r['blocked_by']),
    ...opt('reviewNote', r['review_note']),
    ...opt('reviewerAgentId', r['reviewer_agent_id']),
    ...opt('acceptedBy', r['accepted_by']),
    ...num('dueAt', r['due_at']),
    ...num('doneAt', r['done_at']),
    ...num('startedAt', r['started_at']),
    ...num('assignedAt', r['assigned_at']),
    ...num('priority', r['priority']),
    ...(r['state'] ? { state: str(r['state']) as TaskState } : {}),
    ...(r['review_stage'] ? { reviewStage: str(r['review_stage']) as 'agent' | 'person' } : {}),
    ...(r['person_ok'] ? { personOk: true } : {}),
    ...(r['auto_start'] === 0 ? { autoStart: false } : {}),
    ...(r['closed_as'] === 'repeated' ? { closedAs: 'repeated' as const } : {}),
    ...num('reviewRound', r['review_round']),
    ...(progress ? { progress } : {}),
    ...(delivery ? { delivery } : {}),
    ...(guide ? { guide } : {}),
    ...(guideFrom ? { guideFrom } : {})
  } as OldTask
}

// Read as unset, these would quietly put an archived agent or a removed person back to work.
const NEEDED = { agents: ['archived', 'kind', 'name', 'role'], people: ['removed_at', 'name', 'role'], tasks: ['state', 'card_id', 'agent_id', 'person_id'] }

export function readOld(db: DatabaseSync): OldBoard {
  for (const [table, columns] of Object.entries(NEEDED)) {
    const there = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((c) => str(c['name'])))
    const missing = columns.filter((c) => !there.has(c))
    if (missing.length) throw new Error(`Banco inesperado: falta ${missing.join(', ')} em ${table}.`)
  }
  const settings: Record<string, unknown> = {}
  for (const r of rowsOf(db, 'settings')) {
    try {
      settings[str(r['key'])] = JSON.parse(str(r['value']))
    } catch {
      // Not JSON: nothing the board needs.
    }
  }
  return {
    tasks: rowsOf(db, 'tasks').map(toTask),
    cards: rowsOf(db, 'cards').map(
      (r) =>
        ({
          id: str(r['id']),
          owner: str(r['owner']),
          title: str(r['title']),
          position: Number(r['position']),
          createdAt: Number(r['created_at']),
          ...opt('epicId', r['epic_id']),
          ...opt('description', r['description']),
          ...opt('createdBy', r['created_by']),
          ...num('priority', r['priority']),
          ...num('archivedAt', r['archived_at']),
          ...(r['draft'] ? { draft: true as const } : {})
        }) as OldCard
    ),
    epics: rowsOf(db, 'epics').map(
      (r) =>
        ({
          id: str(r['id']),
          goalId: str(r['goal_id']),
          owner: str(r['owner']),
          title: str(r['title']),
          position: Number(r['position']),
          state: str(r['state']),
          createdAt: Number(r['created_at']),
          ...opt('why', r['why']),
          ...opt('doneWhen', r['done_when']),
          ...opt('outOfScope', r['out_of_scope']),
          ...opt('agentId', r['agent_id']),
          ...num('bet', r['bet']),
          ...num('priority', r['priority']),
          ...num('doneAt', r['done_at'])
        }) as OldEpic
    ),
    epicNotes: rowsOf(db, 'epic_notes').map((r) => ({ id: str(r['id']), epicId: str(r['epic_id']), at: Number(r['at']), text: str(r['text']), by: str(r['by']), ...opt('taskId', r['task_id']) })),
    cardNotes: rowsOf(db, 'card_notes').map((r) => ({ id: str(r['id']), cardId: str(r['card_id']), at: Number(r['at']), by: str(r['by']), text: str(r['text']) })),
    cardDocs: rowsOf(db, 'card_docs').map((r) => ({
      id: str(r['id']),
      by: str(r['added_by']),
      at: Number(r['added_at']),
      ...opt('cardId', r['card_id']),
      ...opt('taskId', r['task_id']),
      ...opt('epicId', r['epic_id']),
      ...opt('docId', r['doc_id']),
      ...opt('url', r['url']),
      ...opt('name', r['name'])
    })),
    goals: rowsOf(db, 'goals').map((r) => ({ title: str(r['title']), state: str(r['state']) })),
    agents: rowsOf(db, 'agents').map((r) => ({ id: str(r['id']), name: str(r['name']), ...opt('handle', r['handle']), role: str(r['role']), active: !r['archived'] && !r['deleted_at'] && r['kind'] !== 'tuca' })),
    people: rowsOf(db, 'people').map((r) => ({ id: str(r['id']), name: str(r['name']), role: str(r['role']), removed: !!r['removed_at'] })),
    settings: settings as OldBoard['settings']
  }
}
