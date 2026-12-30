// What is done to a whole stage, the same from its ⋯ on the board and from its panel.
import { L } from '../../../../../shared/lang'
import type { FlowStage } from '../../../../../shared/flow/types'
import type { FlowBoardView } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { flowNow } from '../../../store/flow'
import { confirmDialog } from '../../Dialogs'
import { Icon } from '../../ui'
import { stageItems } from '../pickers'
import { COLORS } from '../symbols'
import { openMenu, type MenuAt, type MenuItem } from '../ui'
import { clockWords } from '../when'
import { freeName, patchStage, same, type Done, type SaveOptions, type Seen, type Send } from './save'

export type Save = (key: string, send: Send, to: (b: Seen) => Seen, o?: SaveOptions) => Done
export const cardsIn = (v: FlowBoardView, id: string): number => v.tiles.filter((t) => t.stageId === id).length

// ---------- pause ----------

const HOUR = 3_600_000
const tomorrowAt8 = (): number => new Date(new Date(flowNow()).setHours(32, 0, 0, 0)).getTime()
export const pauseFor = (): { key: string; label: string; until: () => number | null }[] => [
  { key: '1', label: L('ui.flow.rules.anHour'), until: () => flowNow() + HOUR },
  { key: '3', label: L('ui.flow.rules.threeHours'), until: () => flowNow() + 3 * HOUR },
  { key: 'day', label: L('ui.flow.rules.untilTomorrow', { when: clockWords(tomorrowAt8(), flowNow()) }), until: tomorrowAt8 },
  { key: 'open', label: L('ui.flow.rules.untilIResume'), until: () => null }
]
export const pause = (save: Save, s: FlowStage, until: number | null): Done =>
  save(`${s.id}.pause`, (on) => call('flowPauseStage', { ...on, stageId: s.id, paused: true, until }), patchStage(s.id, { paused: { at: flowNow(), until } }))
export const resume = (save: Save, s: FlowStage): Done => save(`${s.id}.pause`, (on) => call('flowPauseStage', { ...on, stageId: s.id, paused: false }), patchStage(s.id, { paused: undefined }))

// ---------- order, one more, one less ----------

export function order(save: Save, ids: string[]): Done {
  return save('stages', (on) => call('flowOrderStages', { ...on, stageIds: ids }), (b) => ({ ...b, stages: [...b.stages].sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id)) }))
}
// One place to the side. The end never leaves its place.
export function step(v: FlowBoardView, save: Save, id: string, way: -1 | 1): Done | undefined {
  const ids = v.board.stages.filter((s) => !s.done).map((s) => s.id)
  const i = ids.indexOf(id)
  if (i < 0 || !ids[i + way]) return undefined
  ids.splice(i + way, 0, ...ids.splice(i, 1))
  return order(save, [...ids, ...v.board.stages.filter((s) => s.done).map((s) => s.id)])
}
// The first color no stage wears yet, so the new one is told apart.
const freeColor = (v: FlowBoardView): string => COLORS.find((c) => !v.board.stages.some((s) => s.color === c)) ?? COLORS[4]
const next = (v: FlowBoardView, id: string): string | undefined => v.board.stages[v.board.stages.findIndex((s) => s.id === id) + 1]?.id
export const addStage = (v: FlowBoardView, save: Save, name: string, before?: string): Done => save('newStage', (on) => call('flowAddStage', { ...on, name, color: freeColor(v), ...(before ? { before } : {}) }), same)
export const addBeside = (v: FlowBoardView, save: Save, s: FlowStage): Done => addStage(v, save, freeName(L('ui.flow.board.newStage'), v.board.stages), next(v, s.id))
// The same rules beside it. Where new cards come in stays one place, and someone who left the board isn't taken along:
// the core would refuse them.
export function duplicate(v: FlowBoardView, save: Save, s: FlowStage): Done {
  const { guide, exit, need, limit, hold, each } = s
  const people = s.people.filter((id) => v.workers.includes(id))
  const rest = { guide, exit, need, limit, hold, each, people, ...(s.ok ? { ok: true } : {}), ...(s.other ? { other: true } : {}), ...(s.assign && people.length === 1 ? { assign: true } : {}) }
  return save('newStage', (on) => call('flowAddStage', { ...on, name: freeName(L('ui.flow.common.copyOf', { name: s.name }), v.board.stages), color: s.color, before: next(v, s.id), ...rest }), same)
}

// Its cards go somewhere first: where is picked, the next one offered, and then it is asked once.
export const onlyStart = (v: FlowBoardView, s: FlowStage): boolean => !!s.start && v.board.stages.filter((x) => x.start).length === 1
export function removeStage(v: FlowBoardView, save: Save, s: FlowStage, at: MenuAt, then: () => void): void {
  const n = cardsIn(v, s.id)
  const others = v.board.stages.filter((x) => x.id !== s.id)
  const after = next(v, s.id) ?? others[0]!.id
  const go = async (to: string): Promise<void> => {
    const there = v.board.stages.find((x) => x.id === to)!
    const body = !n ? L('ui.flow.rules.stageEmpty') : there.done ? L('ui.flow.rules.cardsFinish', { n, stage: there.name }) : L('ui.flow.rules.cardsMove', { n, stage: there.name })
    if (!(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: s.name }), body, confirm: L('ui.flow.rules.deleteStage'), danger: true }))) return
    const out = await save(`${s.id}.remove`, (on) => call('flowRemoveStage', { ...on, stageId: s.id, to }), (b) => ({ ...b, stages: b.stages.filter((x) => x.id !== s.id) }), {
      view: (b) => ({ ...b, tiles: b.tiles.map((t) => (t.stageId === s.id ? { ...t, stageId: to } : t)) }),
      say: L('ui.flow.common.wasDeleted', { name: s.name })
    })
    if (out) then()
  }
  if (!n) return void go(after)
  const items = stageItems(v, after, (to) => void go(to)).filter((i) => i.key !== s.id).map((i): MenuItem => (v.board.stages.find((x) => x.id === i.key)?.done ? { ...i, note: L('ui.flow.rules.endsThem') } : i))
  openMenu({ ...at, title: L('ui.flow.rules.whereTo', { n }), items, search: false })
}

// ---------- its menu ----------

export function stageMenu(v: FlowBoardView, save: Save, s: FlowStage, now: number, o: { rename: () => void; edit: () => void; made: (id: string) => void }): MenuAt['items'] {
  const open = v.board.stages.filter((x) => !x.done)
  const i = open.findIndex((x) => x.id === s.id)
  const paused = !!s.paused && (s.paused.until === null || s.paused.until > now)
  const to = async (job: Done): Promise<void> => {
    const id = (await job)?.id
    if (id) o.made(id)
  }
  const top: MenuAt['items'] = [
    { key: 'rename', label: L('ui.flow.rules.rename'), icon: <Icon name="edit" size={17} />, run: o.rename },
    { key: 'edit', label: L('ui.flow.rules.customizeStage'), icon: <Icon name="gear" size={17} />, run: o.edit }
  ]
  if (s.done) return top
  return [
    ...top,
    paused
      ? { key: 'resume', label: L('ui.flow.board.resume'), icon: <Icon name="play" size={16} />, run: () => void resume(save, s) }
      : { key: 'pause', label: L('ui.flow.rules.pause'), icon: <Icon name="pause" size={17} />, run: (at) => openMenu({ ...at, title: L('ui.flow.rules.pauseStage', { stage: s.name }), items: pauseFor().map((p) => ({ key: p.key, label: p.label, run: () => void pause(save, s, p.until()) })) }) },
    'line',
    { key: 'left', label: L('ui.flow.rules.moveLeft'), icon: <Icon name="back" size={17} />, ...(i < 1 ? { disabled: L('ui.flow.rules.isFirst') } : {}), run: () => void step(v, save, s.id, -1) },
    { key: 'right', label: L('ui.flow.rules.moveRight'), icon: <Icon name="forward" size={17} />, ...(i === open.length - 1 ? { disabled: L('ui.flow.rules.endIsLast') } : {}), run: () => void step(v, save, s.id, 1) },
    { key: 'beside', label: L('ui.flow.rules.newBeside'), icon: <Icon name="plus" size={17} />, run: () => void to(addBeside(v, save, s)) },
    { key: 'copy', label: L('ui.flow.common.duplicate'), icon: <Icon name="copy" size={17} />, run: () => void to(duplicate(v, save, s)) },
    'line',
    { key: 'remove', label: L('ui.flow.rules.deleteStage'), icon: <Icon name="trash" size={17} />, danger: true, ...(onlyStart(v, s) ? { disabled: L('ui.flow.rules.markOtherStart') } : {}), run: (at) => removeStage(v, save, s, at, () => {}) }
  ]
}

// A stage just made without a name of its own: the panel opens on it with the name ready to be written over.
let toName: string | undefined
export const nameNext = (id: string): void => void (toName = id)
export function takeToName(): string | undefined {
  const id = toName
  toName = undefined
  return id
}
