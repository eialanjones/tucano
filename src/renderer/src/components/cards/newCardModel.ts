// The new card as the window holds it, and how it meets the draft the core keeps. A subtask waits on another by the
// row's key here and by its place in the list there (DraftSubtask.after).
import { NORMAL, type CardDraft, type CardDraftState, type Priority } from '../../../../shared/cards'

export interface Row {
  key: number
  title: string
  agentId?: string
  personId?: string
  after?: number // the key of the row it waits on, always one above it
}
export interface FormCard {
  title: string
  description: string
  epicId: string
  priority: Priority
  due: string
  rows: Row[]
}
export interface Form {
  text: string
  helper: string // '': the app
  card: FormCard | null
}
export const EMPTY: Form = { text: '', helper: '', card: null }

let last = 0
export const newRow = (s: Omit<Row, 'key'> = { title: '' }): Row => ({ ...s, key: ++last })
export const blankCard = (title: string, epicId: string): FormCard => ({ title, description: '', epicId, priority: NORMAL, due: '', rows: [newRow()] })

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
export const filled = (rows: Row[]): Row[] => rows.filter((r) => r.title.trim())

const waiting = (r: Row, after: number | undefined): Row => {
  const { after: _was, ...rest } = r
  return after === undefined ? rest : { ...rest, after }
}

// No row waits on one that is gone or no longer above it: it takes what that one waited on, or starts right away.
// `all`: where to read what a row that is not in `rows` waited on.
export function settle(rows: Row[], all: Row[] = rows): Row[] {
  const at = new Map(rows.map((r, i) => [r.key, i]))
  const by = new Map([...all, ...rows].map((r) => [r.key, r]))
  return rows.map((r, i) => {
    let after = r.after
    const seen = new Set<number>()
    while (after !== undefined && !((at.get(after) ?? rows.length) < i)) {
      if (seen.has(after)) return waiting(r, undefined)
      seen.add(after)
      after = by.get(after)?.after
    }
    return after === r.after ? r : waiting(r, after)
  })
}

export const removeRow = (rows: Row[], key: number): Row[] => settle(rows.filter((r) => r.key !== key), rows)

export function moveRow(rows: Row[], key: number, to: number): Row[] {
  const from = rows.findIndex((r) => r.key === key)
  if (from < 0 || to < 0 || to >= rows.length || to === from) return rows
  const next = [...rows]
  next.splice(to, 0, ...next.splice(from, 1))
  return settle(next, rows)
}

export function toDraft(c: FormCard): CardDraft {
  const rows = settle(filled(c.rows), c.rows)
  const at = new Map(rows.map((r, i) => [r.key, i]))
  return {
    title: c.title.trim(),
    description: c.description.trim(),
    priority: c.priority,
    ...(c.epicId ? { epicId: c.epicId } : {}),
    ...(c.due ? { due: c.due } : {}),
    subtasks: rows.map((r) => ({ title: r.title.trim(), ...(r.agentId ? { agentId: r.agentId } : {}), ...(r.personId ? { personId: r.personId } : {}), ...(r.after !== undefined ? { after: at.get(r.after)! } : {}) }))
  }
}

// What the core has, with the keys of the rows already on the screen: by the same title, else by the same place.
function fromDraft(d: CardDraft, was: Row[]): FormCard {
  const free = new Set(was)
  const same = d.subtasks.map((s) => {
    const r = [...free].find((x) => flat(x.title) === flat(s.title))
    if (r) free.delete(r)
    return r
  })
  const keys = d.subtasks.map((_, i) => {
    const r = same[i] ?? (was[i] && free.delete(was[i]!) ? was[i] : undefined)
    return r?.key ?? ++last
  })
  const rows = d.subtasks.map((s, i): Row => ({ key: keys[i]!, title: s.title, ...(s.agentId ? { agentId: s.agentId } : {}), ...(s.personId ? { personId: s.personId } : {}), ...(s.after !== undefined && keys[s.after] !== undefined ? { after: keys[s.after]! } : {}) }))
  return { title: d.title, description: d.description, epicId: d.epicId ?? '', priority: d.priority, due: d.due ?? '', rows }
}
export const formOf = (d: CardDraftState, was: Form): Form => ({ text: d.text, helper: d.helper ?? '', card: d.card ? fromDraft(d.card, was.card?.rows ?? []) : null })

// What is sent: blank rows stay on the screen only.
export const sentOf = (f: Form): Form => (f.card ? { ...f, card: { ...f.card, rows: settle(filled(f.card.rows), f.card.rows) } } : f)

const cardSig = (c: FormCard | null): string => {
  if (!c) return ''
  const d = toDraft(c)
  return JSON.stringify([flat(d.title), flat(d.description), d.epicId ?? '', d.priority, d.due ?? '', d.subtasks.map((s) => [flat(s.title), s.agentId ?? '', s.personId ?? '', s.after ?? -1])])
}

// A card by hand with nothing written on it yet is not something to keep.
export const cardHasContent = (c: FormCard | null): boolean => !!c && !!(c.title.trim() || c.description.trim() || filled(c.rows).length)

// What the person changed since the core last had it, as cardDraftSave takes it.
export function changes(base: Form, now: Form): { text?: string; helper?: string | null; card?: CardDraft | null } {
  return {
    ...(now.text.trim() !== base.text.trim() ? { text: now.text } : {}),
    ...(now.helper !== base.helper ? { helper: now.helper || null } : {}),
    ...(now.card && (base.card || cardHasContent(now.card)) && cardSig(now.card) !== cardSig(base.card) ? { card: toDraft(now.card) } : {})
  }
}

const rowSig = (r: Row): string => JSON.stringify([flat(r.title), r.agentId ?? '', r.personId ?? '', r.after ?? -1])

// Three-way, field by field and row by row: `base` is what the core had, `local` the screen, `remote` what it has now.
// What the person changed (or is typing) stays; everything else takes the core's.
export function merge(base: Form, local: Form, remote: Form, typing: (field: string) => boolean): Form {
  const pick = <T extends string | number>(field: string, b: T, l: T, r: T): T => {
    const norm = (v: T): string => flat(String(v))
    return typing(field) || norm(l) !== norm(b) || norm(r) === norm(l) ? l : r
  }
  const text = pick('text', base.text, local.text, remote.text)
  const helper = pick('helper', base.helper, local.helper, remote.helper)
  const l = local.card
  const r = remote.card
  if (!r || !l) return { text, helper, card: l ?? r }
  const b = base.card ?? { title: '', description: '', epicId: '', priority: NORMAL, due: '', rows: [] }
  const was = new Map(b.rows.map((x) => [x.key, x]))
  const mine = new Map(l.rows.map((x) => [x.key, x]))
  const theirs = new Map(r.rows.map((x) => [x.key, x]))
  const one = (key: number): Row | undefined => {
    const [o, m, t] = [was.get(key), mine.get(key), theirs.get(key)]
    if (m && t) return typing(`row:${key}`) || !o || rowSig(m) !== rowSig(o) || rowSig(m) === rowSig(t) ? m : t
    if (m) return typing(`row:${key}`) || !o || rowSig(m) !== rowSig(o) ? m : undefined // taken off by the other side
    return o ? undefined : t // o: the person took it off
  }
  const reordered = b.rows.map((x) => x.key).join() !== r.rows.map((x) => x.key).join()
  const [first, second] = reordered ? [r.rows, l.rows] : [l.rows, r.rows]
  const order = first.map((x) => x.key)
  second.forEach((x, i) => {
    if (order.includes(x.key)) return
    order.splice(i ? order.indexOf(second[i - 1]!.key) + 1 : 0, 0, x.key)
  })
  const rows = order.flatMap((key) => one(key) ?? [])
  return {
    text,
    helper,
    card: {
      title: pick('title', b.title, l.title, r.title),
      description: pick('description', b.description, l.description, r.description),
      epicId: pick('epicId', b.epicId, l.epicId, r.epicId),
      priority: pick('priority', b.priority, l.priority, r.priority),
      due: pick('due', b.due, l.due, r.due),
      rows: settle(rows, [...r.rows, ...l.rows])
    }
  }
}

// The rows a helper's answer added, gave to someone else or moved in the order: they flash.
export function changedRows(was: FormCard | null, now: FormCard | null): number[] {
  if (!was || !now) return []
  const before = new Map(was.rows.map((r) => [r.key, rowSig(r)]))
  return now.rows.filter((r) => before.get(r.key) !== rowSig(r)).map((r) => r.key)
}
