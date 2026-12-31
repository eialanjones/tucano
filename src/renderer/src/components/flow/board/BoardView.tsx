// The Quadro: the stages side by side, with their cards. It hears every press on a card, carries the ones that are
// dragged, and keeps the focus on the card it was on.
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { canEdit } from '../../../../../shared/flow/rules'
import type { FlowTile } from '../../../../../shared/flow/view'
import { useStore } from '../../../store'
import { flowView, NO_FILTERS } from '../../../store/flow'
import { share } from '../../../store/flow-share'
import { card, cardMenu, openMove } from '../cardActions'
import { useAttach } from '../Docs'
import { useWho, type Who } from '../Face'
import type { BoardViewProps } from '../props'
import { sizeOf } from '../TopBar'
import { announce, menuFrom, openMenu, useWidth } from '../ui'
import { whyWords } from '../words'
import { Banner } from './Banner'
import { byStage, matcher, neighbours } from './filter'
import { FilterBar } from './Filters'
import { Hint } from './Hint'
import { arrive } from './motion'
import { NewStage } from './NewStage'
import { PAGE, Stage } from './Stage'
import { StageTabs } from './StageTabs'
import type { TileCtx } from './Tile'
import { useBoardDrag } from './useBoardDrag'
import { useBoardKeys, type Keys } from './useBoardKeys'

// Another board is another screen: what was open, picked or typed on one doesn't follow to the next.
export function BoardView(p: BoardViewProps): ReactNode {
  return <Quadro key={p.view.board.id} {...p} />
}

// Everyone quoted on the board, the same object while nobody's name changed: an agent that starts or stops changes the
// app's list, and shouldn't have every card drawn again.
function usePeople(names: BoardViewProps['view']['names']): (id: string) => Who {
  const fresh = useWho(names)
  const kept = useRef<Record<string, Who>>({})
  const people = share(kept.current, Object.fromEntries(Object.keys(names).map((id) => [id, fresh(id)])))
  kept.current = people
  const other = useRef(fresh)
  other.current = fresh
  return useCallback((id) => people[id] ?? other.current(id), [people])
}

function Quadro({ view, filters, hits, onFilters, filtersOpen, onFiltersOpen, onOpen, onNew, onArchive, onProject, editing, stageId, onStage }: BoardViewProps): ReactNode {
  const { board } = view
  const you = useStore((s) => s.you)
  const edits = canEdit(view.role)
  const admin = view.role === 'admin'
  const page = useRef<HTMLElement | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const phone = sizeOf(useWidth(page)) === 'phone'
  const [more, setMore] = useState<Record<string, number>>({})
  const [active, setActive] = useState<string>()
  const attach = useAttach()

  const who = usePeople(view.names)
  const x = useMemo((): TileCtx => ({ who, edits, types: new Map(board.types.map((t) => [t.id, t])), shown: board.fields.filter((f) => f.show) }), [who, edits, board.types, board.fields])
  const all = useMemo(() => byStage(view), [view])
  const matches = useMemo(() => matcher(view, filters, hits, you), [view, filters, hits, you])
  const filtered = !!filters.q.trim() || !!filters.who || !!filters.project || !!filters.category || !!filters.type || Object.keys(filters.fields).length > 0
  const shown = useMemo(() => new Map([...all].map(([id, tiles]) => [id, filtered ? tiles.filter(matches) : tiles])), [all, filtered, matches])
  const count = [...shown.values()].reduce((n, t) => n + t.length, 0)
  // The card someone is on is always drawn, wherever a move left it.
  const limitOf = (id: string): number => Math.max(PAGE + (more[id] ?? 0), (shown.get(id)?.findIndex((t) => t.id === active) ?? -1) + 1)
  const inSight = active !== undefined && [...shown.values()].some((l) => l.some((t) => t.id === active))
  const tab = inSight ? active : [...shown.values()].find((l) => l.length)?.[0]?.id

  // What the handlers below look at: the board as it is by then, not as it was drawn.
  const now = useRef({ view, all, shown, onOpen, onNew })
  now.current = { view, all, shown, onOpen, onNew }
  const fresh = (): typeof view => flowView(board.id) ?? now.current.view
  const tileOf = (id: string | undefined): FlowTile | undefined => fresh().tiles.find((t) => t.id === id)
  const said = (id: string): void => {
    const v = fresh()
    const t = v.tiles.find((y) => y.id === id)
    const list = t && byStage(v).get(t.stageId)
    if (t && list) announce(L('ui.flow.board.movedTo', { title: t.title, stage: v.board.stages.find((s) => s.id === t.stageId)?.name ?? '', i: list.findIndex((y) => y.id === id) + 1, n: list.length }))
  }
  // `over` and `under` are what is drawn around the place; the core hears of the whole stage.
  const moveTo = (id: string, to: string, over?: string, under?: string): boolean => {
    const v = fresh()
    const t = v.tiles.find((y) => y.id === id)
    const stage = v.board.stages.find((s) => s.id === to)
    if (!t || !stage || (stage.done && t.stageId === to)) return false
    const near = stage.done ? {} : neighbours(byStage(v).get(to) ?? [], t, over, under)
    if (near === null && t.stageId === to) return false
    setActive(id)
    void card.move(v, t, to, near ?? {})
    said(id)
    return true
  }

  useBoardDrag(box, edits, (d) => moveTo(d.id, d.to, d.over, d.under))
  const keys: Keys = {
    active: tab,
    onActive: setActive,
    onMenu: (id, from) => {
      const t = tileOf(id)
      if (t && edits) openMove(fresh(), t, menuFrom(from, t.title, []))
    },
    onMove: (id, way) => {
      const t = tileOf(id)
      if (!t || !edits) return
      if (way === 'left' || way === 'right') {
        const i = board.stages.findIndex((s) => s.id === t.stageId) + (way === 'left' ? -1 : 1)
        if (board.stages[i]) moveTo(id, board.stages[i].id)
        return
      }
      const list = now.current.shown.get(t.stageId) ?? []
      const i = list.findIndex((y) => y.id === id)
      const moved = way === 'up' ? i > 0 && moveTo(id, t.stageId, list[i - 2]?.id, list[i - 1]!.id) : i < list.length - 1 && moveTo(id, t.stageId, list[i + 1]!.id, list[i + 2]?.id)
      if (!moved) said(id) // as far as it goes: said, so the key doesn't seem dead
    }
  }
  useBoardKeys(box, keys, view)

  // A card that changed stage by any other hand (an agent, a colleague, a menu) lights up where it is now.
  const where = useRef<Map<string, string> | null>(null)
  useLayoutEffect(() => {
    const was = where.current
    where.current = new Map(view.tiles.map((t) => [t.id, t.stageId]))
    if (!was) return
    const came = view.tiles.filter((t) => was.get(t.id) !== t.stageId)
    if (came.length > 8) return // the board was away for a while: nothing to point at
    for (const t of came) {
      const el = box.current?.querySelector<HTMLElement>(`[data-tile="${CSS.escape(t.id)}"]`)
      if (el && !document.querySelector('.fl-tile.is-ghost')) arrive(el)
    }
  }, [view.tiles])

  const menuOf = (id: string, at: Parameters<typeof openMenu>[0]): void => {
    const t = tileOf(id)
    if (!t) return
    setActive(id)
    openMenu({ ...at, title: t.title, items: cardMenu(t, fresh(), { open: (to) => now.current.onOpen(to) }) })
  }
  const press = (e: MouseEvent): void => {
    const b = (e.target as Element).closest<HTMLElement>('[data-act]')
    const t = tileOf(b?.closest<HTMLElement>('[data-tile]')?.dataset.tile)
    if (!b || !t) return
    if (b.dataset.act === 'menu') return menuOf(t.id, menuFrom(b, t.title, []))
    setActive(t.id)
    if (b.dataset.act === 'open' || b.dataset.act === 'notyet') return onOpen(t.id, b.dataset.act === 'notyet')
    // The one pressed waits for the answer, and isn't pressed twice.
    if (b.getAttribute('aria-busy')) return
    b.setAttribute('aria-busy', 'true')
    void (b.dataset.act === 'approve' ? card.answer(fresh(), t, true) : card.take(fresh(), t)).finally(() => b.removeAttribute('aria-busy'))
  }
  const context = (e: MouseEvent): void => {
    const id = (e.target as Element).closest<HTMLElement>('[data-tile]')?.dataset.tile
    if (!id || (e.target as Element).closest('input, textarea')) return
    e.preventDefault()
    menuOf(id, { x: e.clientX, y: e.clientY, title: '', items: [] })
  }

  // A file let go over a card hangs on it. Anywhere else on the board it does nothing: the page would open it.
  const [over, setOver] = useState<string>()
  const files = (e: DragEvent): string | undefined => {
    if (!e.dataTransfer.types.includes('Files')) return undefined
    e.preventDefault()
    const id = edits ? (e.target as Element).closest<HTMLElement>('[data-tile]')?.dataset.tile : undefined
    e.dataTransfer.dropEffect = id ? 'copy' : 'none'
    return id
  }
  const dropped = (e: DragEvent): void => {
    const id = files(e)
    setOver(undefined)
    if (id && e.dataTransfer.files.length) void attach.send({ cardId: id }, [...e.dataTransfer.files])
  }

  const why = useCallback((id: string): string | undefined => {
    const v = flowView(board.id)
    const t = v?.tiles.find((y) => y.id === id)
    if (!v || !t) return undefined
    const held = t.runs?.find((r) => r.state === 'held' || r.state === 'stuck')
    if (held?.why || held?.state === 'stuck') return whyWords(held.why ?? { why: 'stuck' }, { view: v, tile: t, who, run: held })
    return t.why && !t.mine && t.why.why !== 'done' ? whyWords(t.why, { view: v, tile: t, who }) : undefined
  }, [board.id, who])

  const project = filters.project && filters.project !== 'none' ? view.projects.find((y) => y.id === filters.project) : undefined
  const clear = (): void => onFilters(NO_FILTERS)
  const target = over && tileOf(over)
  return (
    <div className="fl-quadro" ref={(el) => void (page.current = el?.closest<HTMLElement>('.fl-page') ?? el)}>
      <FilterBar view={view} who={who} filters={filters} hits={hits} count={count} open={filtersOpen} phone={phone} filtered={filtered} onFilters={onFilters} onOpen={onFiltersOpen} onArchive={onArchive} />
      {project && <Banner view={view} project={project} onOpen={() => onProject(project.id)} onClear={() => onFilters({ ...filters, project: undefined })} />}
      {phone && <StageTabs box={box} stages={board.stages} counts={all} shown={shown} />}
      <div className={`fl-stages ${editing ? 'is-editing' : ''}`} ref={box} onClick={press} onContextMenu={context} onDragOver={(e) => setOver(files(e))} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(undefined)} onDrop={dropped}>
        {board.stages.map((s, i) => (
          <StageSlot key={s.id} gap={editing && admin && i > 0 ? <NewStage view={view} before={s.id} last={!!s.done} onMade={onStage} /> : null}>
            <Stage
              view={view} stage={s} index={i} all={all.get(s.id) ?? []} shown={shown.get(s.id) ?? []} limit={limitOf(s.id)} filtered={filtered} nothing={!count} empty={!view.tiles.length} x={x} tab={tab}
              edits={edits} admin={admin} editing={editing} picked={editing && stageId === s.id} onNew={() => onNew(s.id)} onPick={() => onStage(s.id)} onMore={() => setMore({ ...more, [s.id]: limitOf(s.id) })}
            />
          </StageSlot>
        ))}
      </div>
      <Hint box={box} why={why} />
      {(target || attach.sending.length > 0) && (
        <div className="fl-dropping" role="status">
          {target ? <p>{L('ui.flow.board.dropToAttach', { title: target.title })}</p> : attach.sending.map((name, i) => <p key={`${name}-${i}`} className="fl-sending"><span>{L('ui.flow.doc.sending', { name })}</span><i /></p>)}
        </div>
      )}
      {filtered && !count && <div className="fl-nothing" role="status"><p>{L('ui.flow.filter.nothing')}</p><button type="button" className="fl-btn is-plain" onClick={clear}>{L('ui.flow.filter.clear')}</button></div>}
    </div>
  )
}
const StageSlot = ({ gap, children }: { gap: ReactNode; children: ReactNode }): ReactNode => <>{gap}{children}</>
