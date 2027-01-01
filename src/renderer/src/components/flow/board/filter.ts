// Which cards the search and the filters leave on the board, and what a card made there starts with. Pure.
import { byLane } from '../../../../../shared/flow/plan'
import { inTurn } from '../../../../../shared/flow/rules'
import type { FieldValue, FlowField } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowHits, FlowTile } from '../../../../../shared/flow/view'
import type { Filters } from '../../../store/flow'
import { foldText } from '../../WhoPicker'

// The kinds with a short list of values: the others are looked for in the search.
export const canFilter = (f: FlowField): boolean => f.kind === 'choice' || f.kind === 'yesno' || f.kind === 'person'

// Folded once per card: the same object is the same card, and the board keeps the ones that didn't change.
const texts = new WeakMap<FlowTile, string>()
function textOf(t: FlowTile): string {
  const had = texts.get(t)
  if (had !== undefined) return had
  const made = foldText([t.title, ...Object.values(t.vals ?? {}).filter((x) => typeof x !== 'boolean')].join('\n'))
  texts.set(t, made)
  return made
}

const holds = (t: FlowTile, id: string): boolean => t.lead === id || t.people.includes(id) || !!t.helpers?.includes(id)

// A test for the whole board, made once per change of the filters. `hits`: what the core found where the card's front
// doesn't show it.
export function matcher(v: FlowBoardView, f: Filters, hits: FlowHits | null, you: string): (t: FlowTile) => boolean {
  const words = foldText(f.q).split(/\s+/).filter(Boolean)
  const found = new Set(hits?.cards)
  const done = v.board.stages.find((s) => s.done)?.id
  const names = new Map([...v.projects, ...v.board.types].map((x) => [x.id, foldText(x.name)]))
  const more = (t: FlowTile): string => `${names.get(t.projectId ?? '') ?? ''}\n${names.get(t.typeId ?? '') ?? ''}`
  const fields = Object.entries(f.fields)
  return (t) => {
    if (f.who === 'you' ? !(t.mine || holds(t, you)) : f.who === 'none' ? !!t.lead || t.stageId === done : f.who && !holds(t, f.who)) return false
    if (f.project && (f.project === 'none' ? !!t.projectId : t.projectId !== f.project)) return false
    if (f.category && t.categoryId !== f.category && v.projects.find((p) => p.id === t.projectId)?.categoryId !== f.category) return false
    if (f.type && (f.type === 'none' ? !!t.typeId : t.typeId !== f.type)) return false
    if (!fields.every(([id, want]) => (want === 'none' ? t.vals?.[id] === undefined || t.vals[id] === '' : t.vals?.[id] === want))) return false
    if (!words.length || found.has(t.id)) return true
    const here = `${textOf(t)}\n${more(t)}`
    return words.every((w) => here.includes(w))
  }
}

// The order the board calls the cards in; the end shows what finished last on top.
export function byStage(v: FlowBoardView): Map<string, FlowTile[]> {
  const out = new Map<string, FlowTile[]>(v.board.stages.map((s) => [s.id, []]))
  for (const t of v.tiles) out.get(t.stageId)?.push(t)
  for (const s of v.board.stages) out.get(s.id)!.sort(s.done ? (a, b) => (b.doneAt ?? b.stageAt) - (a.doneAt ?? a.stageAt) : inTurn)
  return out
}

// Where it was dropped among the cards that are drawn, said over the whole stage: some may be hidden by a filter or by
// "show more". A card changes places only with the ones that stand as it does (someone on it, in line, waiting; urgent or
// not): dropped past them, it goes to that end of them. One neighbour is enough, and the core finds the other. null: that
// is where it already is. `over`: the drawn card right above it; `under`: right below.
export function neighbours(whole: FlowTile[], card: FlowTile, over: string | undefined, under: string | undefined): { above?: string; below?: string } | null {
  // From another stage, how it will stand here isn't known yet: it goes by the card in line it was dropped by.
  if (!whole.some((t) => t.id === card.id)) {
    if (under && (!over || whole.find((t) => t.id === under)?.turn === 'next')) return { below: under }
    return over ? { above: over } : {}
  }
  const rest = whole.filter((t) => t.id !== card.id)
  const mine = rest.filter((t) => alike(t, card))
  if (!mine.length) return null
  const drop = over ? rest.findIndex((t) => t.id === over) + 1 : under ? rest.findIndex((t) => t.id === under) : rest.length
  const first = rest.indexOf(mine[0]!)
  const at = Math.max(0, Math.min(mine.length, drop - first))
  if (whole.filter((t) => t.id === card.id || alike(t, card)).findIndex((t) => t.id === card.id) === at) return null
  return at > 0 ? { above: mine[at - 1]!.id } : { below: mine[0]!.id }
}
const alike = (a: FlowTile, b: FlowTile): boolean => (a.turn ?? 'next') === (b.turn ?? 'next') && !!a.urgent === !!b.urgent && !byLane(a, b)

export interface Inherited { lead?: string; projectId?: string; categoryId?: string; typeId?: string; fields: Record<string, FieldValue> }
// A card made while a filter is on would vanish at once without what the filter asks for.
export function inherited(v: FlowBoardView, f: Filters, you: string): Inherited {
  const lead = f.who === 'you' ? you : f.who && f.who !== 'none' && v.workers.includes(f.who) ? f.who : undefined
  return {
    ...(lead ? { lead } : {}),
    ...(f.project && f.project !== 'none' ? { projectId: f.project } : {}),
    ...(f.category ? { categoryId: f.category } : {}),
    ...(f.type && f.type !== 'none' ? { typeId: f.type } : {}),
    fields: Object.fromEntries(Object.entries(f.fields).filter(([, x]) => x !== 'none'))
  }
}
