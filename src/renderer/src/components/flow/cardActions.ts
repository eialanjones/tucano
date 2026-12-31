// Everything a person does to a card, from its front, its menu or its window: shown at once, said once, undone where
// it can be. `v` is the board as it is on screen, `t` the card in it. What each gives back is act()'s answer: undefined
// when it didn't go through (the person was already told).
import { L } from '../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../shared/cards'
import { canEdit, isSettled, nextStage } from '../../../../shared/flow/rules'
import type { FieldValue, FlowBoard, FlowStage } from '../../../../shared/flow/types'
import type { FlowBoardView, FlowCardView, FlowDone, FlowTile } from '../../../../shared/flow/view'
import { call } from '../../rpc'
import { getState, toast, windowless } from '../../store'
import { act, flowNow, flowView, type Act } from '../../store/flow'
import { viewToHash } from '../../address'
import { confirmDialog } from '../Dialogs'
import { whoOf, type Who } from './Face'
import { stageItems, whoItems } from './pickers'
import { openMenu, type MenuAt, type MenuItem } from './Pop'
import { dateWords } from './when'
import { listWords, moveWords, whyWords } from './words'

export { dayOf, dueOf } from './when'

type Done = Promise<FlowDone | undefined>
// null takes it off; what is left out stays. `fields`: only those named change.
export interface CardChange {
  title?: string
  description?: string
  typeId?: string | null
  categoryId?: string | null
  projectId?: string | null
  urgent?: boolean
  dueAt?: number | null
  fields?: Record<string, FieldValue | null>
  people?: string[]
  askedBy?: string
}
const GAP = 60_000 // between two places in a stage, as the core leaves

const whoIn = (v: FlowBoardView): ((id: string) => Who) => whoOf(v.names, getState())
const stageOf = (v: FlowBoardView, id: string | undefined): FlowStage | undefined => v.board.stages.find((s) => s.id === id)
const inStage = (v: FlowBoardView, id: string): FlowTile[] => v.tiles.filter((x) => x.stageId === id).sort((a, b) => a.position - b.position)
const settled = (v: FlowBoardView, t: FlowTile): boolean => isSettled(v.board as FlowBoard, t)
// Without the keys whose value is undefined, so a card changed here looks like one the core sends.
const clean = (t: FlowTile): FlowTile => Object.fromEntries(Object.entries(t).filter(([, x]) => x !== undefined)) as unknown as FlowTile
const tile = (t: FlowTile, to: (now: FlowTile) => Partial<Record<keyof FlowTile, unknown>>): { id: string; to: (now: FlowTile) => FlowTile } => ({ id: t.id, to: (now) => clean({ ...now, ...to(now) } as FlowTile) })
const offBoard = (t: FlowTile) => (b: FlowBoardView): FlowBoardView => ({ ...b, tiles: b.tiles.filter((x) => x.id !== t.id) })
const working = (t: FlowTile): string[] => t.runs?.filter((r) => r.state === 'working').map((r) => r.agentId) ?? []

// ---------- moving ----------

function placeOf(v: FlowBoardView, t: FlowTile, to: string, above?: string, below?: string): number {
  const all = inStage(v, to).filter((x) => x.id !== t.id)
  // With one neighbour only, the other is whoever is on its other side, as in the core.
  const [i, j] = [all.findIndex((x) => x.id === above), all.findIndex((x) => x.id === below)]
  const a = (i >= 0 ? all[i] : j >= 0 ? all[j - 1] : undefined)?.position
  const b = (j >= 0 ? all[j] : i >= 0 ? all[i + 1] : undefined)?.position
  return a !== undefined && b !== undefined ? (a + b) / 2 : a !== undefined ? a + GAP : b !== undefined ? b - GAP : (all.at(-1)?.position ?? 0) + GAP
}
// `above`, `below`: the cards it was dropped between; without them it goes last. In its own stage it only changes places.
function move(v: FlowBoardView, t: FlowTile, to: string, o: { above?: string; below?: string; reason?: string } = {}): Done {
  const same = to === t.stageId
  if (!same) taken.delete(t.id) // the stage it goes to may give it to someone else
  const end = !!stageOf(v, to)?.done
  return act(() => call('flowMoveCard', { cardId: t.id, to, ...o }), {
    board: v.board.id,
    tile: tile(t, () => ({ position: placeOf(v, t, to, o.above, o.below), ...(same ? {} : { stageId: to, stageAt: flowNow(), doneAt: end ? flowNow() : undefined, you: undefined, mine: undefined, why: undefined, runs: t.runs?.filter((r) => r.state === 'working' && !end) }) })),
    ...(same ? {} : { say: (r: FlowDone) => moveWords(r, { view: v, to }), undo: (r: FlowDone) => (r.eventId ? () => call('flowUndoMove', { cardId: t.id, eventId: r.eventId! }) : undefined) })
  })
}

// ---------- who has it ----------

// An agent at work stops when the card changes hands: asked first, once, wherever it was pressed.
async function mayChange(v: FlowBoardView, t: FlowTile, to?: string): Promise<boolean> {
  const busy = working(t).filter((id) => id !== to)
  if (!busy.length) return true
  const agent = listWords(busy.map((id) => whoIn(v)(id).name))
  return confirmDialog({ title: L('ui.flow.card.agentWorking', { agent }), body: L('ui.flow.card.changeStops', { agent }), confirm: L('ui.flow.card.change') })
}
const handed = (t: FlowTile, lead: string | undefined) => tile(t, (now) => ({ lead, people: now.people.filter((x) => x !== lead), why: undefined, runs: now.runs?.filter((r) => r.agentId === lead) }))
const backTo = (t: FlowTile, was: string | undefined) => () => (was ? () => (taken.delete(t.id), call('flowGiveCard', { cardId: t.id, to: was })) : () => (taken.delete(t.id), call('flowDropLead', { cardId: t.id })))

// Two people may take the same card at once. The core keeps the last one, and to the other it would only look as if
// their own name had vanished.
const taken = new Set<string>()
const SETTLE_MS = 4_000
function watch(v: FlowBoardView, id: string, you: string): void {
  taken.add(id)
  setTimeout(() => {
    const lead = flowView(v.board.id)?.tiles.find((x) => x.id === id)?.lead
    if (taken.delete(id) && lead && lead !== you) toast(L('ui.flow.card.takenToo', { name: whoIn(v)(lead).name }))
  }, SETTLE_MS)
}
async function take(v: FlowBoardView, t: FlowTile): Done {
  const { you } = getState()
  if (!(await mayChange(v, t, you))) return undefined
  const out = await act(() => call('flowTakeCard', { cardId: t.id }), { board: v.board.id, tile: handed(t, you), say: L('ui.flow.card.taken'), undo: backTo(t, t.lead) })
  if (out) watch(v, t.id, you)
  return out
}
async function drop(v: FlowBoardView, t: FlowTile): Done {
  if (!(await mayChange(v, t))) return undefined
  taken.delete(t.id)
  return act(() => call('flowDropLead', { cardId: t.id }), { board: v.board.id, tile: handed(t, undefined), say: L('ui.flow.card.dropped'), ...(t.lead ? { undo: backTo(t, t.lead) } : {}) })
}
async function give(v: FlowBoardView, t: FlowTile, to: string): Done {
  if (to === getState().you) return take(v, t)
  if (to === t.lead || !(await mayChange(v, t, to))) return undefined
  taken.delete(t.id)
  return act(() => call('flowGiveCard', { cardId: t.id, to }), { board: v.board.id, tile: handed(t, to), say: L('ui.flow.card.given', { name: whoIn(v)(to).name }), undo: backTo(t, t.lead) })
}

// ---------- its facts ----------

const orOff = <T>(x: T | null | undefined): T | undefined => x ?? undefined
function changed(now: FlowTile, c: CardChange): Partial<Record<keyof FlowTile, unknown>> {
  const vals = c.fields && Object.fromEntries(Object.entries({ ...now.vals, ...c.fields }).filter(([, x]) => x !== null))
  return {
    ...(c.title !== undefined ? { title: c.title } : {}),
    ...('typeId' in c ? { typeId: orOff(c.typeId) } : {}),
    ...('categoryId' in c ? { categoryId: orOff(c.categoryId) } : {}),
    ...('projectId' in c ? { projectId: orOff(c.projectId) } : {}),
    ...('dueAt' in c ? { dueAt: orOff(c.dueAt) } : {}),
    ...('urgent' in c ? { urgent: c.urgent || undefined } : {}),
    ...('description' in c ? { draft: undefined } : {}),
    ...(vals ? { vals: Object.keys(vals).length ? vals : undefined } : {}),
    ...(c.people ? { people: c.people } : {}),
    ...(c.askedBy ? { askedBy: c.askedBy } : {})
  }
}
// What the same change would have to say to put things back.
const before = (t: FlowTile, c: CardChange): CardChange => ({
  ...(c.title !== undefined ? { title: t.title } : {}),
  ...('typeId' in c ? { typeId: t.typeId ?? null } : {}),
  ...('categoryId' in c ? { categoryId: t.categoryId ?? null } : {}),
  ...('projectId' in c ? { projectId: t.projectId ?? null } : {}),
  ...('dueAt' in c ? { dueAt: t.dueAt ?? null } : {}),
  ...('urgent' in c ? { urgent: !!t.urgent } : {}),
  ...(c.fields ? { fields: Object.fromEntries(Object.keys(c.fields).map((k) => [k, t.vals?.[k] ?? null])) } : {}),
  ...(c.people ? { people: t.people } : {}),
  ...(c.askedBy ? { askedBy: t.askedBy } : {})
})
function editWords(v: FlowBoardView, c: CardChange): string {
  if ('dueAt' in c) return c.dueAt ? L('ui.flow.card.dueSet', { day: dateWords(c.dueAt, flowNow()) }) : L('ui.flow.card.dueOff')
  if ('urgent' in c) return c.urgent ? L('ui.flow.card.urgentOn') : L('ui.flow.card.urgentOff')
  if ('projectId' in c) return c.projectId ? L('ui.flow.card.projectSet', { name: v.projects.find((p) => p.id === c.projectId)?.name ?? '' }) : L('ui.flow.card.projectOff')
  if ('categoryId' in c) return L('ui.flow.card.categorySet')
  if ('typeId' in c) return L('ui.flow.card.typeSet')
  return L('ui.flow.card.changed')
}
// `say`: for a change made away from its field (a menu, a drop), which nobody would see otherwise; it can be undone from
// the notice. A field that shows its own change says nothing. `base`: the description when its writing began, so it isn't
// saved over someone else's newer one.
function edit(v: FlowBoardView, t: FlowTile, c: CardChange, o: { say?: boolean; base?: string } & Pick<Act<FlowDone>, 'quiet' | 'onFail'> = {}): Done {
  const { say, base, ...rest } = o
  return act(() => call('flowEditCard', { cardId: t.id, ...c, ...(base !== undefined ? { base } : {}) }), {
    ...rest,
    board: v.board.id,
    tile: tile(t, (now) => changed(now, c)),
    ...(c.description !== undefined ? { card: { id: t.id, to: (x: FlowCardView) => ({ ...x, description: c.description }) } } : {}),
    ...(say ? { say: editWords(v, c), ...(c.description === undefined ? { undo: () => () => call('flowEditCard', { cardId: t.id, ...before(t, c) }) } : {}) } : {})
  })
}

function linking(v: FlowBoardView, t: FlowTile, afterId: string, linked: boolean): Done {
  const other = v.tiles.find((x) => x.id === afterId)
  const ref = other && { id: other.id, title: other.title, stageId: other.stageId }
  return act(() => call('flowLinkCards', { cardId: t.id, afterId, linked }), {
    board: v.board.id,
    tile: tile(t, (now) => {
      const left = (now.after ?? []).filter((x) => x !== afterId)
      const after = linked ? [...left, afterId] : left
      return { after: after.length ? after : undefined, ...(linked ? {} : { why: undefined }) }
    }),
    card: { id: t.id, to: (c) => ({ ...c, before: [...c.before.filter((x) => x.id !== afterId), ...(linked && ref ? [ref] : [])] }) }
  })
}

// ---------- putting away ----------

function archive(v: FlowBoardView, t: FlowTile, on = true): Done {
  return act(() => call('flowArchiveCard', { cardId: t.id, archived: on }), {
    board: v.board.id,
    ...(on ? { patch: (b: FlowBoardView) => ({ ...offBoard(t)(b), away: b.away + 1 }), undo: () => () => call('flowArchiveCard', { cardId: t.id, archived: false }) } : {}),
    say: on ? L('ui.flow.card.archived') : L('ui.flow.card.broughtBack')
  })
}
// Its window closes by itself.
async function remove(v: FlowBoardView, t: FlowTile): Done {
  if (!(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: t.title }), body: L('ui.flow.common.cantUndo'), confirm: L('ui.flow.common.delete'), danger: true }))) return undefined
  return act(() => call('flowDeleteCard', { cardId: t.id }), { board: v.board.id, patch: offBoard(t), removes: t.id, say: L('ui.flow.common.wasDeleted', { name: t.title }) })
}

// ---------- agents ----------

// Asked by hand, it goes over the hours and the pace; what still holds it comes back as `block`, said in words.
async function start(v: FlowBoardView, t: FlowTile, agentId?: string): Done {
  const who = whoIn(v)
  const agent = agentId ?? agentFor(v, t)
  const out = await act(() => call('flowStart', { cardId: t.id, ...(agentId ? { agentId } : {}) }), {
    board: v.board.id,
    say: (r) => (r.block ? undefined : agent ? L('ui.flow.card.starting', { agent: who(agent).name }) : L('ui.flow.card.startingSoon'))
  })
  if (out?.block) toast(whyWords(out.block, { view: v, tile: t, who, ...(agent ? { run: { agentId: agent, state: 'held' } } : {}) }))
  return out
}
function stop(v: FlowBoardView, t: FlowTile): Done {
  return act(() => call('flowStop', { cardId: t.id }), { board: v.board.id }) // the card says it is stopped, on its front and in its window
}
// The one that would start it: who has it, else who is next, else the only one who works in its stage.
function agentFor(v: FlowBoardView, t: FlowTile): string | undefined {
  const who = whoIn(v)
  if (t.lead) return who(t.lead).agent ? t.lead : undefined
  const at = stageOf(v, t.stageId)
  const here = (at?.start ? nextStage(v.board as FlowBoard, t.stageId) : at)?.people.filter((id) => who(id).agent) ?? []
  return t.runs?.[0]?.agentId ?? (isStopped(t) ? t.whyAgent : undefined) ?? (here.length === 1 ? here[0] : undefined)
}

// A person stopped the work on it: no agent goes on until one is told to.
export const isStopped = (t: FlowTile): boolean => !!t.runs?.some((r) => r.stuck === 'stopped') || (t.why?.why === 'stuck' && t.why.how === 'stopped')

// ---------- answers ----------

// Approved, the core may stop it earlier than asked, where someone else has to check: the notice waits for the card to
// be read again and names the stage it is really in.
async function answer(v: FlowBoardView, t: FlowTile, ok: boolean, reason?: string): Done {
  const to = t.you?.to ?? nextStage(v.board as FlowBoard, t.stageId)?.id ?? t.stageId
  const out = await act(() => call('flowAnswerCard', { cardId: t.id, ok, ...(reason ? { reason } : {}) }), {
    board: v.board.id,
    ...(ok ? { tile: tile(t, () => ({ stageId: to, stageAt: flowNow(), position: placeOf(v, t, to), you: undefined, mine: undefined, why: undefined, doneAt: stageOf(v, to)?.done ? flowNow() : undefined })) } : {}),
    ...(ok ? {} : { say: t.lead ? L('ui.flow.card.sentBackTo', { name: whoIn(v)(t.lead).name }) : L('ui.flow.card.sentBack') })
  })
  if (out && ok) void call('flowCard', { cardId: t.id }).then((c) => c.tile.stageId, () => undefined).then((at) => toast(moveWords(out, { view: v, to: at, ok: true }), undefined, true))
  return out
}
function answerSuggestion(v: FlowBoardView, t: FlowTile, yes: boolean): Done {
  return act(() => call('flowAnswerSuggestion', { cardId: t.id, yes }), {
    board: v.board.id,
    ...(yes ? { tile: tile(t, () => ({ suggestedBy: undefined, why: undefined })) } : { patch: offBoard(t), undo: () => () => call('flowArchiveCard', { cardId: t.id, archived: false }) }),
    ...(yes ? {} : { say: L('ui.flow.card.suggestionNo') })
  })
}

// The same facts and the subtasks still open, with nobody on it: the new card's id comes in `id`. What the board would
// refuse by now (someone who left it, an option taken out) stays behind instead of holding all of it.
function duplicate(v: FlowBoardView, t: FlowTile): Done {
  const copy = async (): Promise<FlowDone> => {
    const c = await call('flowCard', { cardId: t.id })
    const { tile: x } = c
    const who = whoOf({ ...v.names, ...c.names }, getState())
    const fits = (id: string, val: FieldValue): boolean => {
      const f = v.board.fields.find((y) => y.id === id)
      return !!f && (f.kind === 'choice' ? f.options.includes(String(val)) : f.kind !== 'person' || (!who(String(val)).gone && !who(String(val)).agent))
    }
    const vals = Object.fromEntries(Object.entries(x.vals ?? {}).filter(([id, val]) => fits(id, val)))
    const room = MAX_CARD_TITLE - L('ui.flow.common.copyOf', { name: '' }).length
    const steps = c.steps.filter((s) => !s.doneAt).map((s) => ({ title: s.title, ...(s.notes ? { notes: s.notes } : {}), ...(s.who && v.workers.includes(s.who) ? { who: s.who } : {}), ...(s.stageId ? { stageId: s.stageId } : {}), ...(s.dueAt ? { dueAt: s.dueAt } : {}), ...(s.ok ? { ok: true } : {}) }))
    return call('flowCreateCard', {
      boardId: v.board.id, title: L('ui.flow.common.copyOf', { name: x.title.slice(0, room).trim() }), stageId: x.stageId,
      ...(c.description ? { description: c.description } : {}), ...(x.typeId ? { typeId: x.typeId } : {}), ...(x.categoryId ? { categoryId: x.categoryId } : {}), ...(x.projectId ? { projectId: x.projectId } : {}),
      ...(x.urgent ? { urgent: true } : {}), ...(x.dueAt ? { dueAt: x.dueAt } : {}), ...(Object.keys(vals).length ? { fields: vals } : {}), ...(steps.length ? { steps } : {})
    })
  }
  return act(copy, { board: v.board.id }) // the copy opens, with its name
}

export const card = { move, take, drop, give, edit, archive, remove, start, stop, answer, answerSuggestion, link: (v: FlowBoardView, t: FlowTile, afterId: string) => linking(v, t, afterId, true), unlink: (v: FlowBoardView, t: FlowTile, afterId: string) => linking(v, t, afterId, false), duplicate }

// ---------- the menus ----------

// In place of the menu it was picked from, or from a key: `at` is where.
export const openMove = (v: FlowBoardView, t: FlowTile, at: MenuAt): void =>
  openMenu({ ...at, title: L('ui.flow.card.moveTo'), search: true, items: stageItems(v, t.stageId, (id) => id !== t.stageId && void move(v, t, id)) })
export function openGive(v: FlowBoardView, t: FlowTile, at: MenuAt): void {
  const s = stageOf(v, t.stageId)
  const { you } = getState()
  openMenu({ ...at, title: L('ui.flow.card.giveTo'), search: true, items: whoItems(v, whoIn(v), { value: t.lead, first: s?.people, ...(t.lead === you ? {} : { hide: [you] }) }, (id) => id && void give(v, t, id)) })
}

export function copyLink(hash: string | undefined): void {
  void navigator.clipboard.writeText(`${location.origin}${location.pathname}${hash ?? ''}`).then(() => toast(L('ui.flow.common.linkCopied'), undefined, true), () => toast(L('ui.flow.common.didntWork')))
}

// `open` gets the id to open: this card's, or its copy's. Made when the menu opens, never per card drawn.
export function cardMenu(t: FlowTile, v: FlowBoardView, o: { open?: (id: string) => void; place?: 'tile' | 'window' } = {}): MenuAt['items'] {
  const { you } = getState()
  const window = o.place === 'window'
  const edits = canEdit(v.role)
  const items: (MenuItem | 'line' | false | undefined)[] = [!window && !!o.open && { key: 'open', label: L('ui.flow.common.open'), run: () => o.open!(t.id) }]
  const link = windowless() && { key: 'link', label: L('ui.flow.common.copyLink'), run: () => copyLink(viewToHash({ kind: 'board', card: t.id }, true)) }
  if (!edits) return [...items, link].filter((x) => !!x)
  if (!settled(v, t) && !t.suggestedBy) {
    const agent = agentFor(v, t)
    const run = t.runs?.find((r) => r.agentId === agent)
    if (working(t).length) items.push({ key: 'stop', label: L('ui.flow.card.stop'), run: () => void stop(v, t) })
    else if (agent) {
      // Only what starting by hand doesn't go over: a pause of the stage, what comes first, whose card it is.
      const holds = run?.state === 'held' && run.why && !['hours', 'stopped', 'team_full', 'quiet'].includes(run.why.why) ? run.why : undefined
      items.push({ key: 'start', label: isStopped(t) ? L('ui.flow.card.carryOn') : run?.state === 'stuck' ? L('ui.flow.card.goOn') : L('ui.flow.card.start'), ...(holds ? { disabled: whyWords(holds, { view: v, tile: t, who: whoIn(v), run }) } : {}), run: () => void start(v, t, agent) })
    }
  }
  if (t.suggestedBy) items.push('line', { key: 'accept', label: L('ui.flow.card.accept'), run: () => void answerSuggestion(v, t, true) }, { key: 'dismiss', label: L('ui.flow.card.dismiss'), run: () => void answerSuggestion(v, t, false) })
  items.push('line')
  if (!settled(v, t)) items.push(t.lead === you ? { key: 'drop', label: L('ui.flow.card.letGo'), run: () => void drop(v, t) } : { key: 'take', label: L('ui.flow.card.take'), run: () => void take(v, t) }, { key: 'give', label: L('ui.flow.card.giveTo'), run: (at) => openGive(v, t, at) })
  items.push({ key: 'move', label: L('ui.flow.card.moveTo'), run: (at) => openMove(v, t, at) }, 'line')
  if (!settled(v, t)) items.push({ key: 'urgent', label: t.urgent ? L('ui.flow.card.notUrgent') : L('ui.flow.card.markUrgent'), run: () => void edit(v, t, { urgent: !t.urgent }, { say: true }) })
  items.push({ key: 'copy', label: L('ui.flow.common.duplicate'), run: () => void duplicate(v, t).then((r) => r?.id && o.open?.(r.id)) }, link, { key: 'archive', label: L('ui.flow.common.archive'), run: () => void archive(v, t) })
  if (window && v.role === 'admin') items.push({ key: 'delete', label: L('ui.flow.common.delete'), danger: true, run: () => void remove(v, t) })
  // No line first, last, or after another.
  return items.filter((x) => !!x).filter((x, i, all) => x !== 'line' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'line'))
}
