// The board's data, apart from the app's state so a card that changes wakes only the board. The core says "this board
// changed" and nothing else, so what is on screen is read again; what the person does is shown at once, on top of the
// last answer, until an answer that already has it comes.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { L } from '../../../shared/lang'
import type { FlowBoards, FlowBoardView, FlowCardView, FlowDone, FlowPlanView, FlowProjectView, FlowTile } from '../../../shared/flow/view'
import type { FieldValue } from '../../../shared/flow/types'
import { callWithTimeout, RpcRejection } from '../rpc'
import { getState, onFlow, shallowEqual, subscribe as onApp, toast } from '../store'
import { nextMoment, share } from './flow-share'

const SIGNAL_MS = 250 // several changes come together: they are read once
const READ_MS = 30_000
const WRITE_MS = 30_000
const AWAY_MS = 60_000 // hidden for longer than this, the page reads again when it comes back
const MOMENT_MS = 20_000 // the clock never asks for a read more often than this
const RETRY_MS = [3_000, 8_000, 20_000, 40_000]

export interface Filters {
  q: string
  who?: string // an id, 'you' or 'none'
  project?: string | 'none'
  category?: string
  type?: string | 'none'
  fields: Record<string, FieldValue | 'none'>
}
export const NO_FILTERS: Filters = { q: '', fields: {} }

interface Kinds { boards: FlowBoards; board: FlowBoardView; card: FlowCardView; project: FlowProjectView; plan: FlowPlanView }
type Kind = keyof Kinds
export interface Seen<T> { value: T | null; failed: string | null; gone: boolean }
export interface FlowUi {
  boards: FlowBoards | null
  views: Record<string, FlowBoardView>
  failed: string | null // the list of boards couldn't be read
  gone: string | null // a board that was on screen and isn't this person's to see any more
  seen: Record<string, Seen<unknown>> // everything read, by kind and id
  filters: Record<string, Filters> // by board, while the app is open
}

let ui: FlowUi = { boards: null, views: {}, failed: null, gone: null, seen: {}, filters: {} }
const listeners = new Set<() => void>()
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
function set(next: Partial<FlowUi>): void {
  ui = { ...ui, ...next }
  listeners.forEach((l) => l())
}
export function useFlow<T>(pick: (s: FlowUi) => T): T {
  const cache = useRef<{ ui: FlowUi; pick: (s: FlowUi) => T; value: T } | null>(null)
  return useSyncExternalStore(subscribe, () => {
    const c = cache.current
    if (c && c.ui === ui && c.pick === pick) return c.value
    const next = pick(ui)
    const value = c && shallowEqual(c.value, next) ? c.value : next
    cache.current = { ui, pick, value }
    return value
  })
}
export const flowView = (boardId: string): FlowBoardView | undefined => ui.views[boardId]
export const flowCard = (cardId: string): FlowCardView | null => (ui.seen[`card:${cardId}`]?.value as FlowCardView | undefined) ?? null

// ---------- the clock ----------

// The core's clock may be off from this one. Whole minutes: what shows a time is drawn again once a minute.
let offset = 0
const tickers = new Set<() => void>()
let ticker: ReturnType<typeof setTimeout> | undefined
export const flowNow = (): number => Date.now() + offset
const minute = (): number => Math.floor(flowNow() / 60_000) * 60_000
const tickLater = (): void => {
  clearTimeout(ticker)
  if (tickers.size) ticker = setTimeout(() => (tickers.forEach((l) => l()), tickLater()), 60_020 - (flowNow() % 60_000))
}
const onMinute = (l: () => void): (() => void) => {
  tickers.add(l)
  if (tickers.size === 1) tickLater()
  return () => {
    tickers.delete(l)
    if (!tickers.size) clearTimeout(ticker)
  }
}
export const useNow = (): number => useSyncExternalStore(onMinute, minute)

function setClock(at: number): void {
  if (Math.abs(at - flowNow()) < 1_500) return // the time the answer took to come, not another clock
  offset = at - Date.now()
  tickers.forEach((l) => l())
  tickLater()
}

// ---------- reading ----------

interface Slot {
  kind: Kind
  id: string
  base: unknown // the last answer, with the writes that came back since
  users: number
  old: boolean
  began: number // the read in flight, by the counter below; 0: none
  tries: number
  timer?: ReturnType<typeof setTimeout>
  due: number
  held?: { value: unknown; began: number } // came during a drag
}
const slots = new Map<string, Slot>()
let counter = 0 // orders reads and writes: which began first, which came back last
let settled = 0 // when the last write came back
let holding = false
let live = 0 // how many lists of boards are open

const READ: { [K in Kind]: (id: string) => Promise<Kinds[K]> } = {
  boards: () => callWithTimeout(READ_MS, 'flowBoards'),
  board: (boardId) => callWithTimeout(READ_MS, 'flowBoard', { boardId }),
  card: (cardId) => callWithTimeout(READ_MS, 'flowCard', { cardId }),
  project: (projectId) => callWithTimeout(READ_MS, 'flowProject', { projectId }),
  plan: (boardId) => callWithTimeout(READ_MS, 'flowPlan', { boardId })
}
const keyOf = (kind: Kind, id: string): string => `${kind}:${id}`
function slotOf(kind: Kind, id: string): Slot {
  const key = keyOf(kind, id)
  return slots.get(key) ?? slots.set(key, { kind, id, base: null, users: 0, old: true, began: 0, tries: 0, due: 0 }).get(key)!
}

// Reads it soon. What nobody looks at is only marked, and read when it is opened.
function ask(s: Slot, wait: number): void {
  s.old = true
  if (!s.users || s.began || mine.has(s.id)) return // the read in flight looks at `old` when it ends
  const due = Date.now() + wait
  if (s.timer !== undefined && s.due <= due) return
  clearTimeout(s.timer)
  s.due = due
  s.timer = setTimeout(() => ((s.timer = undefined), void read(s)), wait)
}

async function read(s: Slot): Promise<void> {
  const began = (s.began = ++counter)
  s.old = false
  try {
    const value = await READ[s.kind](s.id)
    s.tries = 0
    // It left before a write came back: it may not have it, and showing it would undo what the person just did.
    if (settled > began) s.old = true
    else if (holding) s.held = { value, began }
    else accept(s, value)
    s.began = 0
    if (s.old) ask(s, 0)
  } catch (e) {
    const gone = e instanceof RpcRejection && (await isGone(s))
    s.began = 0
    if (gone) return lose(s)
    see(s, { failed: said(e) })
    ask(s, RETRY_MS[Math.min(s.tries++, RETRY_MS.length - 1)]!)
  }
}
const said = (e: unknown): string => (e instanceof Error ? e.message : '')

// The core answers the same for what isn't there and what this person can't see, in words. Asking where it is tells it
// from any other refusal.
async function isGone(s: Slot): Promise<boolean> {
  try {
    // A board that is gone is said by its own read.
    if (s.kind === 'boards' || s.kind === 'plan') return false
    if (s.kind !== 'board') return (await callWithTimeout(READ_MS, 'flowFind', { id: s.id })) === null
    const list = await READ.boards('')
    accept(slotOf('boards', ''), list)
    return !list.boards.some((b) => b.id === s.id)
  } catch {
    return false
  }
}
function lose(s: Slot): void {
  s.base = null
  s.held = undefined
  const { [s.id]: _gone, ...views } = ui.views
  see(s, { value: null, failed: null, gone: s.users > 0 || s.kind === 'board' }, s.kind === 'board' ? { views, gone: s.id } : {})
}

// Gone is said once, to whoever had it open. Opened again it is asked for again: it may be back, or open to this person
// now. Not for a board: that it is gone is what keeps the page from going back to it.
function forgetGone(s: Slot): void {
  const key = keyOf(s.kind, s.id)
  if (s.kind === 'board' || !ui.seen[key]?.gone) return
  const { [key]: _gone, ...seen } = ui.seen
  set({ seen })
}

function accept(s: Slot, value: unknown): void {
  s.base = value
  if (s.kind !== 'boards') setClock((value as FlowBoardView).at)
  show(s)
  if (s.kind === 'board') wakeAtNextMoment()
}

const NOTHING: Seen<never> = { value: null, failed: null, gone: false }
function see(s: Slot, next: Partial<Seen<unknown>>, more: Partial<FlowUi> = {}): void {
  const key = keyOf(s.kind, s.id)
  const was = ui.seen[key] ?? NOTHING
  const now = { ...was, ...next }
  if (shallowEqual(was, now) && !Object.keys(more).length) return
  const boards = s.kind === 'boards' ? { boards: now.value as FlowBoards | null, failed: now.failed } : {}
  set({ seen: { ...ui.seen, [key]: now }, ...boards, ...more })
}
// The last answer with what the person did since on top. Parts that didn't change keep their object, so a card that
// stayed the same isn't drawn again, and an answer with nothing new changes nothing.
function show(s: Slot): void {
  if (s.base === null) return
  const was = (ui.seen[keyOf(s.kind, s.id)] ?? NOTHING).value as { at?: number } | null
  let next = pending.reduce<unknown>((v, p) => patched(p, s, v), s.base) as { at?: number }
  if (was && 'at' in was) next = { ...next, at: was.at }
  let value = share(was, next)
  if (value !== was && s.kind !== 'boards') value = { ...value, at: (s.base as { at: number }).at }
  const board = s.kind === 'board' && value !== ui.views[s.id] ? { views: { ...ui.views, [s.id]: value as FlowBoardView } } : {}
  see(s, { value, failed: null, gone: false }, { ...board, ...(s.kind === 'board' && ui.gone === s.id ? { gone: null } : {}) })
}

// ---------- what makes it read again ----------

const inUse = (): Slot[] => [...slots.values()].filter((s) => s.users > 0)
const isOf = (s: Slot, boardId: string): boolean => (s.kind === 'board' ? s.id === boardId : !s.base || (s.base as FlowCardView).boardId === boardId)
function changed(boardId?: string, wait = SIGNAL_MS): void {
  for (const s of slots.values()) {
    if (s.kind === 'boards') {
      if (live || (boardId && !ui.boards?.boards.some((b) => b.id === boardId))) ask(s, wait)
      else s.old = true
    } else if (!boardId || isOf(s, boardId)) ask(s, wait)
  }
}

let moment: ReturnType<typeof setTimeout> | undefined
function wakeAtNextMoment(): void {
  clearTimeout(moment)
  const s = inUse().find((x) => x.kind === 'board' && x.base)
  const at = s && nextMoment(s.base as FlowBoardView, flowNow())
  if (!s || !at) return
  // At most an hour at a time: a timer can't be set for weeks, and one set before the computer slept is late.
  moment = setTimeout(() => (flowNow() >= at ? changed(s.id, 0) : wakeAtNextMoment()), Math.min(3_600_000, Math.max(MOMENT_MS, at - flowNow() + 500)))
}

let stop: (() => void) | undefined
// Only while a screen of the board is open: with the new board off, nothing here listens or asks.
function listen(): () => void {
  let hiddenAt = 0
  const shown = (): void => {
    if (document.hidden) hiddenAt = Date.now()
    else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) changed(undefined, 0)
  }
  const rules = (): string => JSON.stringify([getState().settings.paused, getState().settings.quietHours])
  let was = getState().settings
  let had = rules()
  document.addEventListener('visibilitychange', shown)
  const offFlow = onFlow((boardId) => changed(boardId))
  const offApp = onApp(() => {
    if (getState().settings === was) return
    was = getState().settings
    if (rules() !== had) ((had = rules()), changed(undefined, 0))
  })
  return () => {
    document.removeEventListener('visibilitychange', shown)
    offFlow()
    offApp()
    clearTimeout(moment)
    holding = false
  }
}

function use(kind: Kind, id: string): () => void {
  const s = slotOf(kind, id)
  if (!inUse().length) stop = listen()
  if (++s.users === 1) ask(s, 0)
  return () => {
    if (--s.users === 0) (clearTimeout(s.timer), (s.timer = undefined), forgetGone(s))
    if (!inUse().length) (stop?.(), (stop = undefined))
  }
}
function useSlot<K extends Kind>(kind: K, id: string | undefined): Seen<Kinds[K]> & { retry: () => void } {
  const seen = useFlow((s) => s.seen[keyOf(kind, id ?? '-')] ?? NOTHING) as Seen<Kinds[K]>
  useEffect(() => (id === undefined ? undefined : use(kind, id)), [kind, id])
  return { ...seen, retry: () => id !== undefined && ((slotOf(kind, id).tries = 0), see(slotOf(kind, id), { failed: null }), ask(slotOf(kind, id), 0)) }
}

export function useBoards(open = false): { boards: FlowBoards | null; failed: string | null; retry: () => void } {
  const { value, failed, retry } = useSlot('boards', '')
  useEffect(() => {
    if (!open) return
    live++
    ask(slotOf('boards', ''), 0)
    return () => void live--
  }, [open])
  return { boards: value, failed, retry }
}
export function useBoard(id: string | undefined): { view: FlowBoardView | null; failed: string | null; retry: () => void } {
  const { value, failed, retry } = useSlot('board', id || undefined)
  return { view: value, failed, retry }
}
export function useCard(id: string): { card: FlowCardView | null; failed: string | null; gone: boolean; retry: () => void } {
  const { value, failed, gone, retry } = useSlot('card', id || undefined)
  return { card: value, failed, gone, retry }
}
export function useProject(id: string): { project: FlowProjectView | null; failed: string | null; gone: boolean; retry: () => void } {
  const { value, failed, gone, retry } = useSlot('project', id || undefined)
  return { project: value, failed, gone, retry }
}

// `boardId` unset: not asked for.
export function usePlan(boardId: string | undefined): { plan: FlowPlanView | null; failed: string | null; retry: () => void } {
  const { value, failed, retry } = useSlot('plan', boardId)
  return { plan: value, failed, retry }
}

// A drag is on: what arrives is kept, and shown when it ends. A drop calls act() first and then lets go, so an answer
// from before it is never shown.
export function holdUpdates(on: boolean): void {
  if (holding === on) return
  holding = on
  if (on) return
  for (const s of slots.values()) {
    const held = s.held
    s.held = undefined
    if (!held) show(s)
    else if (settled > held.began) ask(s, 0)
    else accept(s, held.value)
  }
}

export function useFilters(boardId: string | undefined): [Filters, (f: Filters) => void] {
  const filters = useFlow((s) => (boardId ? s.filters[boardId] : undefined) ?? NO_FILTERS)
  return [filters, (f) => boardId && set({ filters: { ...ui.filters, [boardId]: f } })]
}
export const filtersOn = (f: Filters): number => [f.who, f.project, f.category, f.type].filter(Boolean).length + Object.keys(f.fields).length

// ---------- writing ----------

export interface Act<R> {
  board?: string
  // Shown at once. Each is a function over what is there by then, so two quick changes don't erase each other.
  patch?: (v: FlowBoardView) => FlowBoardView
  tile?: { id: string; to: (t: FlowTile) => FlowTile } // the same card wherever it shows: on the board, open, in its project
  card?: { id: string; to: (c: FlowCardView) => FlowCardView }
  project?: { id: string; to: (p: FlowProjectView) => FlowProjectView }
  removes?: string // the card or project this takes away: its window closes without saying it is gone
  say?: string | ((r: R) => string | undefined)
  undo?: (r: R) => (() => Promise<unknown>) | undefined
  fail?: string // what to say when the core refuses without a word
  quiet?: true // the field shows the error itself (onFail), no toast
  onFail?: (why: string) => void
}
interface Pending { o: Act<never>; done: boolean }
const pending: Pending[] = [] // oldest first
const mine = new Set<string>()
export const removedByMe = (id: string): boolean => mine.has(id)

function patched({ o }: Pending, s: Slot, v: unknown): unknown {
  const tiles = (all: FlowTile[]): FlowTile[] => all.map((t) => (t.id === o.tile!.id ? o.tile!.to(t) : t))
  if (s.kind === 'board') {
    const b = v as FlowBoardView
    const withTile = o.tile ? { ...b, tiles: tiles(b.tiles) } : b
    return o.patch && (!o.board || o.board === s.id) ? o.patch(withTile) : withTile
  }
  if (s.kind === 'card') {
    const c = v as FlowCardView
    const withTile = o.tile?.id === s.id ? { ...c, tile: o.tile.to(c.tile) } : c
    return o.card?.id === s.id ? o.card.to(withTile) : withTile
  }
  if (s.kind === 'project') {
    const p = v as FlowProjectView
    const withTile = o.tile ? { ...p, tiles: tiles(p.tiles) } : p
    return o.project?.id === s.id ? o.project.to(withTile) : withTile
  }
  return v
}
const showAll = (): void => slots.forEach(show)

// Out of the waiting ones: refused, it is as if it never was; else it goes into the answer it was shown over, in the
// order things were done, and stays there until a newer answer comes.
function settle(p: Pending | undefined, kept: boolean): void {
  settled = ++counter
  if (!p) return
  if (kept) p.done = true
  else pending.splice(pending.indexOf(p), 1)
  while (pending[0]?.done) {
    const first = pending.shift()!
    for (const s of slots.values()) if (s.base !== null) s.base = patched(first, s, s.base)
  }
  if (!holding) showAll()
}

const within = <T>(job: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('late')), WRITE_MS)))
  return Promise.race([job, late]).finally(() => clearTimeout(timer))
}

// A field that closes still saves what was typed in it. Refused by then, the field keeps the words for when it opens
// again, and the one notice there is says so too.
let closing = false
export function asItCloses<T>(save: () => T): T {
  closing = true
  try {
    return save()
  } finally {
    closing = false
  }
}

// Every write of the board goes through here. Resolves to the core's answer, or to undefined when it didn't go through:
// by then the person was told.
export async function act<R extends FlowDone | void>(job: () => Promise<R>, o: Act<R> = {}): Promise<R | undefined> {
  const keeps = closing
  const p: Pending | undefined = o.patch || o.tile || o.card || o.project ? { o: o as Act<never>, done: false } : undefined
  if (p) (pending.push(p), showAll())
  let out: R
  try {
    out = await within(job())
  } catch (e) {
    const refused = e instanceof RpcRejection
    // No answer: it may have gone through. What was shown stays until the board is read again, which settles it.
    settle(p, !refused)
    changed(o.board, 0)
    const no = refused ? said(e) || o.fail || L('ui.flow.common.didntWork') : L('ui.flow.common.noAnswer')
    const why = keeps ? `${no} ${L('ui.flow.common.textKept')}` : no
    if (!o.quiet && !getState().coreDown) toast(why)
    o.onFail?.(why)
    return undefined
  }
  settle(p, true)
  if (o.removes) {
    mine.add(o.removes)
    for (const kind of ['card', 'project'] as const) if (slots.has(keyOf(kind, o.removes))) lose(slotOf(kind, o.removes))
  }
  changed(o.board)
  const words = typeof o.say === 'function' ? o.say(out) : o.say
  const back = o.undo?.(out)
  if (words) toast(words, back && { label: L('ui.flow.common.undo'), run: () => void act(back as () => Promise<void>, { board: o.board }) }, true)
  return out
}
