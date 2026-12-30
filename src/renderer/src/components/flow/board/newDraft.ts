// A card being written, kept on this device until it is made or thrown away: closing the window loses nothing.
import type { FieldValue } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowTile } from '../../../../../shared/flow/view'
import type { Filters } from '../../../store/flow'
import { dueOf } from '../when'
import { inherited } from './filter'

export type NewDoc = { docId: string; name: string } | { url: string; name: string }
export interface Draft {
  title: string
  description: string
  steps: string[]
  docs: NewDoc[]
  stageId: string
  lead?: string
  projectId?: string
  categoryId?: string
  typeId?: string
  due?: string // yyyy-mm-dd
  urgent?: boolean
  fields: Record<string, FieldValue>
}
const keyOf = (boardId: string): string => `flow.new.${boardId}`
// Only what was written counts as begun: facts picked and nothing said are not worth keeping.
export const begun = (d: Draft): boolean => !!(d.title.trim() || d.description.trim() || d.steps.some((s) => s.trim()) || d.docs.length)

export function keep(boardId: string, d: Draft | null): void {
  try {
    if (d && begun(d)) localStorage.setItem(keyOf(boardId), JSON.stringify(d))
    else localStorage.removeItem(keyOf(boardId))
  } catch {
    /* no room, or not allowed: it lasts while the window is open */
  }
}
function kept(boardId: string): Partial<Draft> | null {
  try {
    const d = JSON.parse(localStorage.getItem(keyOf(boardId)) ?? 'null') as Partial<Draft> | null
    return d && typeof d.title === 'string' ? d : null
  } catch {
    return null
  }
}

export interface From { filters: Filters; stageId?: string; projectId?: string; you: string }
// What it was opened from wins over what was left there, and nothing points at what the board no longer has.
export function firstDraft(v: FlowBoardView, from: From): { draft: Draft; blank: Draft; came: (keyof Draft)[] } {
  const { fields, ...facts } = inherited(v, from.filters, from.you)
  const asked = { ...facts, ...(from.projectId ? { projectId: from.projectId } : {}) }
  const start = v.board.stages.find((s) => s.start) ?? v.board.stages[0]!
  const has = <T extends { id: string }>(all: T[], id: string | undefined): string | undefined => all.find((x) => x.id === id)?.id
  const make = (old: Partial<Draft> | null): Draft => {
    const draft: Draft = {
      title: '', description: '', steps: [], docs: [], ...old, ...asked,
      stageId: has(v.board.stages, from.stageId ?? old?.stageId) ?? start.id,
      fields: Object.fromEntries(Object.entries({ ...old?.fields, ...fields }).filter(([id]) => v.board.fields.some((f) => f.id === id)))
    }
    draft.projectId = has(v.projects, draft.projectId)
    draft.categoryId = has(v.board.categories, draft.categoryId)
    draft.typeId = has(v.board.types, draft.typeId)
    if (draft.lead && !v.workers.includes(draft.lead)) draft.lead = undefined
    return draft
  }
  // `blank`: what is left when the old one is thrown away.
  return { draft: make(kept(v.board.id)), blank: make(null), came: [...(Object.keys(asked) as (keyof Draft)[]), ...(Object.keys(fields).length ? (['fields'] as const) : [])] }
}

export function toCreate(boardId: string, d: Draft): { boardId: string; title: string } & Record<string, unknown> {
  const steps = d.steps.map((s) => s.trim()).filter(Boolean)
  return {
    boardId, title: d.title.trim(), stageId: d.stageId,
    ...(d.description.trim() ? { description: d.description.trim() } : {}),
    ...(d.lead ? { lead: d.lead } : {}),
    ...(d.projectId ? { projectId: d.projectId } : {}),
    ...(d.categoryId ? { categoryId: d.categoryId } : {}),
    ...(d.typeId ? { typeId: d.typeId } : {}),
    ...(d.due ? { dueAt: dueOf(d.due) } : {}),
    ...(d.urgent ? { urgent: true } : {}),
    ...(Object.keys(d.fields).length ? { fields: d.fields } : {}),
    ...(steps.length ? { steps: steps.map((title) => ({ title })) } : {}),
    ...(d.docs.length ? { docs: d.docs.map((x) => ('docId' in x ? { docId: x.docId } : x)) } : {})
  }
}
// The card as the board would show it, to know whether the filters on it would hide it.
export const asTile = (d: Draft, you: string): FlowTile => ({
  id: 'new', stageId: d.stageId, title: d.title, position: 0, askedBy: you, createdAt: 0, stageAt: 0, people: [], vals: d.fields,
  ...(d.lead ? { lead: d.lead } : {}), ...(d.projectId ? { projectId: d.projectId } : {}), ...(d.categoryId ? { categoryId: d.categoryId } : {}), ...(d.typeId ? { typeId: d.typeId } : {})
})
