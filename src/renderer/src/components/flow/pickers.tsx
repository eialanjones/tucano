// What is picked over and over on a board: someone, a stage, a card, a project, a category, a type, a day. Each is a
// menu opened from a button. The lists of items are exported too, for a menu made outside a component.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { FlowBoardView } from '../../../../shared/flow/view'
import { isPaused } from '../../../../shared/flow/rules'
import { Face, useWho, type Who } from './Face'
import { Menu, menuFrom, type MenuAt, type MenuItem } from './Pop'
import { Glyph, StageMark } from './symbols'

export { DateMenu } from './DateMenu'

interface Base { from: Element; title: string; view: FlowBoardView; onClose: () => void }
interface Choice extends Base { value?: string; none?: string; onPick: (id: string | null) => void }

// The items may change while it is open; where it is doesn't.
function PickMenu({ from, title, items, onClose }: { from: Element; title: string; items: MenuAt['items']; onClose: () => void }): ReactNode {
  const [at] = useState(() => menuFrom(from, title, [], true))
  return <Menu at={{ ...at, items }} onClose={onClose} />
}
const noneItem = (none: string | undefined, value: string | undefined, onPick: (id: null) => void): MenuItem[] => (none ? [{ key: 'none', label: none, checked: !value, icon: <i className="fl-face-none" />, run: () => onPick(null) }] : [])

// ---------- people and agents ----------

export interface WhoOptions { value?: string; only?: 'people' | 'agents'; none?: string; first?: string[]; also?: string[]; hide?: string[] } // also: who is on it already, even without access now
// Who may hold a card here: `first` on top (who works in the stage), then the reader, people, agents.
export function whoItems(v: FlowBoardView, who: (id: string) => Who, o: WhoOptions, onPick: (id: string | null) => void): MenuAt['items'] {
  const working = new Set(v.agents.filter((a) => a.state === 'working').map((a) => a.agentId))
  const ids = [...new Set([...v.workers, ...(o.value ? [o.value] : []), ...(o.also ?? [])])].filter((id) => !o.hide?.includes(id))
  const all = ids.map(who).filter((w) => (o.only === 'people' ? !w.agent : o.only === 'agents' ? w.agent : true))
  const rank = (w: Who): number => (w.me ? 0 : w.agent ? 2 : 1)
  all.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  const row = (w: Who): MenuItem => ({
    key: w.id,
    label: w.me ? L('ui.flow.common.nameYou', { name: w.name }) : w.name,
    ...(working.has(w.id) ? { note: L('ui.flow.common.workingNow') } : {}),
    icon: <Face who={w} size={24} />,
    checked: w.id === o.value,
    run: () => onPick(w.id)
  })
  const top = all.filter((w) => o.first?.includes(w.id))
  const rest = all.filter((w) => !o.first?.includes(w.id))
  return [...noneItem(o.none, o.value, onPick), ...top.map(row), ...(top.length && rest.length ? ['line' as const] : []), ...rest.map(row)]
}
export function WhoMenu({ from, title, view, value, only, none, first, hide, onPick, onClose }: Choice & Pick<WhoOptions, 'only' | 'first' | 'hide'>): ReactNode {
  const who = useWho(view.names)
  return <PickMenu from={from} title={title} items={whoItems(view, who, { value, only, none, first, hide }, onPick)} onClose={onClose} />
}

// ---------- stages ----------

export function stageItems(v: FlowBoardView, value: string | undefined, onPick: (id: string) => void): MenuItem[] {
  const all = v.board.stages
  return all.map((s, i) => {
    const n = v.tiles.filter((t) => t.stageId === s.id).length
    const paused = isPaused(s, v.at)
    const note = s.done ? undefined : [s.limit && n >= s.limit ? L('ui.flow.common.stageFull', { n, limit: s.limit }) : L('ui.flow.common.nCards', { n }), paused && L('ui.flow.common.stagePaused')].filter(Boolean).join(' · ')
    return { key: s.id, label: s.name, ...(note ? { note } : {}), checked: s.id === value, icon: <StageMark index={i} of={all.length} done={s.done} paused={paused} color={s.color} />, run: () => onPick(s.id) }
  })
}
export function StageMenuList({ from, title, view, value, onPick, onClose }: Base & { value?: string; onPick: (id: string) => void }): ReactNode {
  return <PickMenu from={from} title={title} items={stageItems(view, value, onPick)} onClose={onClose} />
}

// ---------- cards ----------

// The open cards of the board, those nearest the end first.
export function CardPicker({ from, title, view, hide, onPick, onClose }: Base & { hide: string[]; onPick: (id: string) => void }): ReactNode {
  const stages = view.board.stages
  const items = stages.flatMap((s, i) => (s.done ? [] : [{ s, i }])).reverse().flatMap(({ s, i }) =>
    view.tiles.filter((t) => t.stageId === s.id && !t.suggestedBy && !hide.includes(t.id)).sort((a, b) => a.position - b.position)
      .map((t): MenuItem => ({ key: t.id, label: t.title, note: s.name, icon: <StageMark index={i} of={stages.length} color={s.color} />, run: () => onPick(t.id) }))
  )
  return <PickMenu from={from} title={title} items={items} onClose={onClose} />
}

// ---------- project, category, type ----------

const Dot = ({ color }: { color: string | undefined }): ReactNode => <i className="fl-dot" style={{ ['--c' as string]: color ?? 'var(--text-3)' }} />

export function ProjectMenu({ from, title, view, value, none, onPick, onClose }: Choice): ReactNode {
  const color = (id: string | undefined): string | undefined => view.board.categories.find((c) => c.id === id)?.color
  const items = view.projects.filter((p) => !p.doneAt || p.id === value).map((p): MenuItem => ({ key: p.id, label: p.name, checked: p.id === value, icon: <Dot color={color(p.categoryId)} />, run: () => onPick(p.id) }))
  return <PickMenu from={from} title={title} items={[...noneItem(none, value, onPick), ...items]} onClose={onClose} />
}
export function CategoryMenu({ from, title, view, value, none, onPick, onClose }: Choice): ReactNode {
  const items = view.board.categories.map((c): MenuItem => ({ key: c.id, label: c.name, checked: c.id === value, icon: <Dot color={c.color} />, run: () => onPick(c.id) }))
  return <PickMenu from={from} title={title} items={[...noneItem(none, value, onPick), ...items]} onClose={onClose} />
}
export function TypeMenu({ from, title, view, value, none, onPick, onClose }: Choice): ReactNode {
  const items = view.board.types.map((t): MenuItem => ({ key: t.id, label: t.name, ...(t.hint ? { note: t.hint } : {}), checked: t.id === value, icon: <Glyph icon={t.icon} size={22} />, run: () => onPick(t.id) }))
  return <PickMenu from={from} title={title} items={[...noneItem(none, value, onPick), ...items]} onClose={onClose} />
}
