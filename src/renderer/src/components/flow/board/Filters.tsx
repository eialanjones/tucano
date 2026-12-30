// What the board shows: who, which project, category and type, and the board's own fields. A row of small buttons, each
// with its menu; on a phone, a sheet. One with nothing to choose isn't there.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FieldValue, FlowField } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowHits } from '../../../../../shared/flow/view'
import { filtersOn, NO_FILTERS, type Filters } from '../../../store/flow'
import { Face, type Who } from '../Face'
import { Glyph } from '../symbols'
import { Btn, Chip, menuFrom, openMenu, Sheet, type MenuItem } from '../ui'
import { canFilter } from './filter'

interface Props {
  view: FlowBoardView
  who: (id: string) => Who
  filters: Filters
  hits: FlowHits | null
  count: number // cards left on the board
  open: boolean
  phone: boolean
  filtered: boolean
  onFilters: (f: Filters) => void
  onOpen: (open: boolean) => void
  onArchive: (q?: string) => void
}
interface One { key: string; name: string; value?: string; color?: string; items: (MenuItem | 'line')[]; clear: () => void }

const Dot = ({ color }: { color?: string }): ReactNode => <i className="fl-dot" style={{ ['--c' as string]: color ?? 'var(--text-3)' }} />
const None = (): ReactNode => <i className="fl-face-none" />

// Who holds something here, the ones with most of it first.
function holders(v: FlowBoardView): string[] {
  const n = new Map<string, number>()
  for (const t of v.tiles) for (const id of new Set([t.lead, ...t.people, ...(t.helpers ?? [])])) if (id) n.set(id, (n.get(id) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}

function filtersOf({ view: v, who, filters: f, onFilters }: Props): One[] {
  const set = (o: Partial<Filters>): void => onFilters({ ...f, ...o })
  const row = (key: string, label: string, value: string | undefined, pick: (k: string) => void, icon?: ReactNode): MenuItem => ({ key, label, checked: key === value, ...(icon ? { icon } : {}), run: () => pick(key) })
  const out: One[] = []

  const people = holders(v).map(who).filter((w) => !w.me)
  const pickWho = (who: string): void => set({ who })
  const whoRows = (agent: boolean): MenuItem[] => people.filter((w) => w.agent === agent).map((w) => row(w.id, w.name, f.who, pickWho, <Face who={w} size={24} />))
  const [persons, agents] = [whoRows(false), whoRows(true)]
  out.push({
    key: 'who', name: L('ui.flow.filter.who'), clear: () => set({ who: undefined }),
    ...(f.who ? { value: f.who === 'you' ? L('ui.flow.tile.withYou') : f.who === 'none' ? L('ui.flow.filter.noOwner') : who(f.who).name } : {}),
    items: [row('you', L('ui.flow.tile.withYou'), f.who, pickWho, <Face who={who(YOU(v, who))} size={24} />), row('none', L('ui.flow.filter.noOwner'), f.who, pickWho, <None />), ...(persons.length ? ['line' as const, ...persons] : []), ...(agents.length ? ['line' as const, ...agents] : [])]
  })

  const colorOf = (id: string | undefined): string | undefined => v.board.categories.find((c) => c.id === id)?.color
  const project = v.projects.find((p) => p.id === f.project)
  // Finished ones only while a card of theirs is still on the board.
  const projects = v.projects.filter((p) => !p.doneAt || p.id === f.project || v.tiles.some((t) => t.projectId === p.id))
  const pickProject = (id: string): void => set({ project: id })
  if (projects.length)
    out.push({
      key: 'project', name: L('ui.flow.filter.project'), clear: () => set({ project: undefined }),
      ...(f.project ? { value: project?.name ?? L('ui.flow.filter.noProject') } : {}), ...(project ? { color: colorOf(project.categoryId) ?? 'var(--text-3)' } : {}),
      items: [...projects.map((p) => row(p.id, p.name, f.project, pickProject, <Dot color={colorOf(p.categoryId)} />)), 'line', row('none', L('ui.flow.filter.noProject'), f.project, pickProject)]
    })

  const category = v.board.categories.find((c) => c.id === f.category)
  if (v.board.categories.length)
    out.push({ key: 'category', name: L('ui.flow.filter.category'), clear: () => set({ category: undefined }), ...(category ? { value: category.name, color: category.color } : {}), items: v.board.categories.map((c) => row(c.id, c.name, f.category, (id) => set({ category: id }), <Dot color={c.color} />)) })

  if (v.board.types.length)
    out.push({
      key: 'type', name: L('ui.flow.filter.type'), clear: () => set({ type: undefined }),
      ...(f.type ? { value: v.board.types.find((t) => t.id === f.type)?.name ?? L('ui.flow.filter.noType') } : {}),
      items: [...v.board.types.map((t) => row(t.id, t.name, f.type, (id) => set({ type: id }), <Glyph icon={t.icon} size={22} />)), 'line', row('none', L('ui.flow.filter.noType'), f.type, (id) => set({ type: id }))]
    })

  for (const field of v.board.fields.filter(canFilter)) {
    const values = valuesOf(field, v)
    if (!values.length) continue
    const now = f.fields[field.id]
    const words = (x: FieldValue): string => (field.kind === 'person' ? who(String(x)).name : typeof x === 'boolean' ? (x ? L('ui.flow.common.yes') : L('ui.flow.common.no')) : String(x))
    const pick = (x: FieldValue | 'none' | undefined): void => {
      const { [field.id]: _, ...rest } = f.fields
      set({ fields: x === undefined ? rest : { ...rest, [field.id]: x } })
    }
    out.push({
      key: field.id, name: field.name, clear: () => pick(undefined),
      ...(now !== undefined ? { value: `${field.name}: ${now === 'none' ? L('ui.flow.filter.notFilled') : words(now)}` } : {}),
      items: [...values.map((x): MenuItem => ({ key: String(x), label: words(x), checked: x === now, ...(field.kind === 'person' ? { icon: <Face who={who(String(x))} size={24} /> } : {}), run: () => pick(x) })), 'line', { key: 'none', label: L('ui.flow.filter.notFilled'), checked: now === 'none', run: () => pick('none') }]
    })
  }
  return out
}
const valuesOf = (f: FlowField, v: FlowBoardView): FieldValue[] => (f.kind === 'choice' ? f.options : f.kind === 'yesno' ? [true, false] : [...new Set(v.tiles.flatMap((t) => t.vals?.[f.id] ?? []))])
const YOU = (v: FlowBoardView, who: (id: string) => Who): string => Object.keys(v.names).find((id) => who(id).me) ?? ''

// With nothing left, the board says so in the middle, with its own way out: it isn't said twice.
export function FilterBar(p: Props): ReactNode {
  const { filters, hits, count, open, phone, filtered, onFilters, onOpen, onArchive } = p
  const on = filtersOn(filters)
  if (!open && !filtered) return null
  const chips = open ? filtersOf(p).map((o) => (
    <Chip key={o.key} on={o.value !== undefined} color={o.color} onClick={(el) => openMenu(menuFrom(el, o.name, o.items, true))} {...(o.value !== undefined ? { onClear: o.clear } : {})}>{o.value ?? o.name}</Chip>
  )) : null
  const clear = (): void => onFilters(NO_FILTERS)
  const q = filters.q.trim()
  const summary = (
    <>
      {count > 0 && <span className="fl-filter-n" role="status">{L('ui.flow.common.nCards', { n: count })}</span>}
      {q && !!hits?.away && <button type="button" className="fl-link" onClick={() => onArchive(q)}>{L('ui.flow.filter.inArchive', { n: hits.away })}</button>}
    </>
  )
  return (
    <>
      {(filtered || !phone) && (
        <div className="fl-filters" role="group" aria-label={L('ui.flow.filter.filters')}>
          {!phone && chips}
          {phone && on > 0 && <Btn small run={() => onOpen(true)}>{L('ui.flow.board.filtersOn', { n: on })}</Btn>}
          <span className="fl-gap" />
          {filtered && summary}
          {filtered && count > 0 && <Btn small kind="quiet" run={clear}>{L('ui.flow.filter.clear')}</Btn>}
        </div>
      )}
      {phone && open && (
        <Sheet label={L('ui.flow.filter.filters')} onClose={() => onOpen(false)}>
          <div className="fl-filter-sheet">
            <h2>{L('ui.flow.filter.filters')}</h2>
            <div className="fl-chips">{chips}</div>
            <footer>
              {on > 0 && <Btn kind="quiet" run={() => onFilters({ ...NO_FILTERS, q: filters.q })}>{L('ui.flow.filter.clear')}</Btn>}
              <Btn kind="main" run={() => onOpen(false)}>{L('ui.flow.filter.see', { n: count })}</Btn>
            </footer>
          </div>
        </Sheet>
      )}
    </>
  )
}
