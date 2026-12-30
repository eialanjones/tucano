// The archive by pages, the search, and where an old address leads.
import { canSee } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard } from '../../shared/flow/types'
import type { FlowAway, FlowFound, FlowHits } from '../../shared/flow/view'
import type { Person } from '../../shared/types'
import { boardSeen, readBoard, tileOf, type FlowApp } from './view-board'
import { docView } from './view-card'
import { personRole } from './world'

const PAGE = 50
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// Every word has to be somewhere on the card: in its title, its text, its fields, its subtasks, what was said, its links
// or the name of a document this person may open. Unset: nothing was asked, so all of them.
function matching(app: FlowApp, person: Person, board: FlowBoard, q: string | undefined): Set<string> | undefined {
  const words = [...new Set(plain(q ?? '').split(/\s+/).filter(Boolean))]
  if (!words.length) return undefined
  const { db } = app.deps
  const found = new Map<string, Set<string>>()
  const names = new Map<string, string>()
  const nameOf = (docId: string): string => {
    const had = names.get(docId)
    if (had !== undefined) return had
    const d = docView(app, person, { cardId: '', id: '', docId, by: '', at: 0 })
    const name = d.kind === 'doc' ? d.name : ''
    names.set(docId, name)
    return name
  }
  const read = (id: string, said: string): void => {
    const text = plain(said)
    const hits = words.filter((x) => text.includes(x))
    if (!hits.length) return
    const had = found.get(id) ?? new Set<string>()
    for (const x of hits) had.add(x)
    found.set(id, had)
  }
  const written = board.fields.filter((f) => ['text', 'choice', 'link'].includes(f.kind)).map((f) => f.id)
  for (const x of db.flow.texts(board.id)) read(x.cardId, x.docId ? nameOf(x.docId) : [x.text ?? '', ...written.map((id) => x.vals?.[id] ?? '')].join('\n'))
  return new Set([...found].flatMap(([id, hits]) => (hits.size === words.length ? [id] : [])))
}

// Many can have left the board at the same moment, so the place to go on from says how many of that moment were given:
// a number the caller only hands back.
const TIES = 4096
export function awayView(app: FlowApp, person: Person, input: { boardId: string; q?: string; before?: number }, now = Date.now()): FlowAway {
  const { db } = app.deps
  const at = boardSeen(app, person, input.boardId)
  const match = matching(app, person, at.board, input.q)
  const all = db.flow.awayIds(at.board.id, now).filter((x) => !match || match.has(x.id))
  const from = input.before === undefined ? undefined : { at: Math.floor(input.before / TIES), given: input.before % TIES }
  const start = from ? all.findIndex((x) => x.at <= from.at) : 0
  const rest = start < 0 ? [] : all.slice(start + (from && all[start]!.at === from.at ? from.given : 0))
  const page = rest.slice(0, PAGE)
  const last = page.at(-1)
  const s = readBoard(app, person, at, now)
  const tiles = page.flatMap((x) => db.flow.card(x.id) ?? []).map((c: FlowCard) => tileOf(s, c))
  const more = last && rest.length > PAGE ? last.at * TIES + (page.filter((x) => x.at === last.at).length + (from?.at === last.at ? from.given : 0)) : undefined
  return { tiles, ...(more !== undefined ? { more } : {}), names: s.names.all() }
}

export function searchView(app: FlowApp, person: Person, input: { boardId: string; q: string }, now = Date.now()): FlowHits {
  const { db } = app.deps
  const { board } = boardSeen(app, person, input.boardId)
  const match = matching(app, person, board, input.q)
  if (!match) return { cards: [], away: 0 }
  const away = new Set(db.flow.awayIds(board.id, now).map((x) => x.id))
  const cards = [...match].filter((id) => !away.has(id))
  return { cards, away: match.size - cards.length }
}

// The ids of the old board were kept: a card, a loose task that became one, a task that became a subtask, an epic.
export function findView(app: FlowApp, person: Person, id: string): FlowFound {
  const { db } = app.deps
  const sees = (boardId: string | undefined): boolean => {
    const b = boardId ? db.flow.board(boardId) : undefined
    return !!b && !b.archivedAt && canSee(personRole(db, b, person.id))
  }
  const card = db.flow.card(id) ?? db.flow.card(`t-${id}`)
  if (card) return sees(card.boardId) ? { boardId: card.boardId, cardId: card.id } : null
  const step = db.flow.step(id)
  const its = step && db.flow.card(step.cardId)
  if (its) return sees(its.boardId) ? { boardId: its.boardId, cardId: its.id, stepId: step.id } : null
  const project = db.flow.project(id)
  return project && sees(project.boardId) ? { boardId: project.boardId, projectId: project.id } : null
}
