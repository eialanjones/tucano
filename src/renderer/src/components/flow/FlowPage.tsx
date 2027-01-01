// The board's page: which board, the Plano, the Quadro or the Roadmap, and what is open over it. Every screen inside gets the same
// answer of the core and says what it wants; this is who opens and closes them.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { canEdit } from '../../../../shared/flow/rules'
import type { FlowBoardView, FlowHits } from '../../../../shared/flow/view'
import { call } from '../../rpc'
import { toast } from '../../store'
import { filtersOn, holdUpdates, NO_FILTERS, removedByMe, useBoard, useBoards, useCard, useFilters, useProject, type Filters } from '../../store/flow'
import { Archive } from './board/Archive'
import { BoardView } from './board/BoardView'
import { NewCard } from './board/NewCard'
import { CardWindow } from './card/CardWindow'
import { PaceDialog } from './pace/PaceDialog'
import { PlanPage } from './plan/PlanPage'
import { NewProject } from './roadmap/NewProject'
import { ProjectPage } from './roadmap/ProjectPage'
import { Roadmap } from './roadmap/Roadmap'
import { rememberBoard, useRoute } from './route'
import { BoardDialog } from './rules/BoardDialog'
import { RulesPanel } from './rules/RulesPanel'
import { FlIcon } from './symbols'
import { sizeOf, TopBar } from './TopBar'
import { Empty, Failed, Live, MenuHost, useWidth } from './ui'

const SEARCH_MS = 250
// What the core finds beyond what the cards show (descriptions, subtasks, comments, documents). An answer to words that
// changed meanwhile is dropped.
// `now`: what the board is like. It is asked again when that changes, the last answer staying meanwhile.
function useHits(boardId: string | undefined, q: string, now: string): FlowHits | null {
  const [hits, setHits] = useState<{ q: string; found: FlowHits } | null>(null)
  const words = q.trim()
  useEffect(() => {
    if (!boardId || words.length < 2) return setHits(null)
    let alive = true
    const wait = setTimeout(() => void call('flowSearch', { boardId, q: words }).then((found) => alive && setHits({ q: words, found }), () => {}), SEARCH_MS)
    return () => {
      alive = false
      clearTimeout(wait)
    }
  }, [boardId, words, now])
  return hits?.q === words ? hits.found : null
}

// A filter over something that was deleted would leave the board empty with nothing saying why.
function stillThere(f: Filters, v: FlowBoardView): Filters {
  const out: Filters = { ...f, fields: Object.fromEntries(Object.entries(f.fields).filter(([id]) => v.board.fields.some((x) => x.id === id))) }
  if (f.project && f.project !== 'none' && !v.projects.some((p) => p.id === f.project)) delete out.project
  if (f.category && !v.board.categories.some((c) => c.id === f.category)) delete out.category
  if (f.type && f.type !== 'none' && !v.board.types.some((t) => t.id === f.type)) delete out.type
  return out
}

type Over = { kind: 'card'; stageId?: string; projectId?: string } | { kind: 'project'; dates?: { start: string; end: string } } | { kind: 'archive'; q?: string } | { kind: 'board'; edit: boolean } | { kind: 'pace' }

const isNewBoard = (o: Over): boolean => o.kind === 'board' && !o.edit

export function FlowPage(): ReactNode {
  const at = useRoute()
  const { boardId, card, project, go, close } = at
  const { view, failed, retry } = useBoard(boardId)
  const { boards } = useBoards()
  const [saved, setFilters] = useFilters(boardId)
  const filters = useMemo(() => (view ? stillThere(saved, view) : saved), [saved, view])
  const hits = useHits(boardId, at.tab === 'board' ? filters.q : '', `${view?.away}:${view?.at}`)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState<string>() // the card opened to say what it still lacks
  const [stageId, setStageId] = useState<string>()
  // A window is of the board it was opened on: on another one it isn't there. Only a new board is of none.
  const [overOn, setOverOn] = useState<{ over: Over; on: string | undefined } | null>(null)
  const over = overOn && (overOn.on === boardId || isNewBoard(overOn.over)) ? overOn.over : null
  const setOver = (o: Over | null): void => setOverOn(o && { over: o, on: boardId })
  const page = useRef<HTMLDivElement>(null)
  const [finding, setFinding] = useState(0)
  const size = sizeOf(useWidth(page))

  useEffect(() => {
    if (view) rememberBoard(view.board.id)
  }, [view?.board.id])
  useEffect(() => {
    setEditing(false)
    setStageId(undefined)
    setFiltersOpen(false)
    setOverOn((w) => (w && isNewBoard(w.over) ? w : null))
  }, [boardId])
  const admin = view?.role === 'admin'
  const edits = !!view && canEdit(view.role)
  useEffect(() => {
    if (view && !admin) setEditing(false)
  }, [view, admin])

  // Leaving in the middle of a drag must not leave the board frozen.
  useEffect(() => () => holdUpdates(false), [])

  // Someone else deleted what is open: it closes, and says so.
  const opened = useCard(card ?? '')
  const shown = useProject(project ?? '')
  useEffect(() => {
    if (!card || !opened.gone) return
    if (!removedByMe(card)) toast(L('ui.flow.card.gone'))
    close()
  }, [card, opened.gone, close])
  useEffect(() => {
    if (!project || !shown.gone) return
    if (!removedByMe(project)) toast(L('ui.flow.project.gone'))
    go({ board: boardId, tab: 'epics' })
  }, [project, shown.gone, go, boardId])

  const road = at.tab === 'road'
  // A board with no plan, and a person who can't start one: the board itself.
  const planning = at.tab === 'plan' && (!view || view.role === 'admin' || (!!view.board.focus && view.board.focus.mode !== 'off'))
  const tab = road ? 'road' : planning ? 'plan' : 'board'
  const make = (): void => setOver(road && !project ? { kind: 'project' } : { kind: 'card', ...(project ? { projectId: project } : {}) })
  const openCard = (id: string, ask = false): void => (setAsking(ask ? id : undefined), go({ board: boardId, ...(road ? { tab: 'epics', epic: project } : planning ? { tab: 'plan' } : {}), card: id }))
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !view) return
    if ((e.target as Element).closest?.('input, textarea, select, [contenteditable="true"]') || document.querySelector('[aria-modal="true"], .fl-pop')) return
    if (e.key === '/' && !planning) (e.preventDefault(), setFinding((n) => n + 1))
    else if (e.key === 'n' && edits && !planning) (e.preventDefault(), make())
    else if (e.key === 'Escape' && editing) (stageId ? setStageId(undefined) : setEditing(false))
  }
  useEffect(() => {
    const press = (e: KeyboardEvent): void => keys.current(e)
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])

  const strip = !view ? undefined : view.now.doing === 'paused' ? L('ui.flow.board.appPaused') : view.quiet ? L('ui.flow.board.quietHours') : undefined
  const body = (): ReactNode => {
    if (at.none) return <Empty title={L('ui.flow.board.noBoard')} {...(boards?.canCreate ? { text: L('ui.flow.board.noBoardMake'), action: { label: L('ui.flow.board.firstBoard'), run: () => setOver({ kind: 'board', edit: false }) } } : { text: L('ui.flow.board.askAccess') })} />
    if (at.failed || (failed && !view)) return <Failed what={L('ui.flow.board.couldntOpen')} retry={() => (at.failed ? at.retry() : retry())} />
    if (!view) return <Loading />
    if (road && project) return <ProjectPage key={project} projectId={project} view={view} onBack={() => go({ board: boardId, tab: 'epics' })} onOpenCard={openCard} onNewCard={(projectId) => setOver({ kind: 'card', projectId })} onSeeBoard={(id) => (setFilters({ ...NO_FILTERS, project: id }), go({ board: boardId }))} />
    if (planning) return <PlanPage key={view.board.id} view={view} onOpenCard={openCard} onOpenProject={(epic) => go({ board: boardId, epic })} />
    if (road) return <Roadmap key={view.board.id} view={view} q={filters.q} onOpen={(epic) => go({ board: boardId, epic })} onNew={(dates) => setOver({ kind: 'project', dates })} />
    return (
      <BoardView
        view={view} filters={filters} hits={hits} onFilters={setFilters} filtersOpen={filtersOpen || (filtersOn(filters) > 0 && size !== 'phone')} onFiltersOpen={setFiltersOpen}
        onOpen={openCard} onNew={(id) => setOver({ kind: 'card', stageId: id })} onArchive={(q) => setOver({ kind: 'archive', q })} onProject={(epic) => go({ board: boardId, epic })}
        editing={editing} stageId={stageId} onStage={(id) => (setStageId(id), setEditing(true))}
      />
    )
  }
  const shut = (): void => setOver(null)
  const of = view?.board.id // another board's is another window: what was being typed closes with it, saved to its own
  return (
    <div className="fl fl-page" ref={page} data-size={size}>
      <TopBar
        view={view} none={at.none} name={boards?.boards.find((b) => b.id === boardId)?.name ?? L('ui.flow.board.board')} tab={tab} inProject={!!project} size={size}
        q={filters.q} finding={finding} onFinding={(on) => setFinding((n) => (on ? n + 1 : 0))} filters={filtersOn(filters)} filtersOpen={filtersOpen} editing={editing}
        onTab={(t) => go({ board: boardId, ...(t === 'road' ? { tab: 'epics' } : t === 'plan' ? { tab: 'plan' } : {}) })} onQ={(q) => setFilters({ ...filters, q })}
        onFilters={() => setFiltersOpen(!filtersOpen)} onEditing={() => (setEditing(!editing), setStageId(undefined))} onNew={make}
        onPick={(id) => go({ board: id, ...(road ? { tab: 'epics' } : planning ? { tab: 'plan' } : {}) })} onNewBoard={() => setOver({ kind: 'board', edit: false })} onEditBoard={() => setOver({ kind: 'board', edit: true })}
        onArchive={() => setOver({ kind: 'archive' })} onPace={() => setOver({ kind: 'pace' })}
      />
      {strip && <p className="fl-strip is-warn" role="status">{strip}</p>}
      {view?.role === 'view' && <p className="fl-strip">{L('ui.flow.board.onlyView')}</p>}
      <div className="fl-main">
        <div className="fl-view" key={tab}>{body()}</div>
        {editing && view && <RulesPanel key={of} view={view} stageId={stageId} onStage={setStageId} onClose={() => (setEditing(false), setStageId(undefined))} />}
      </div>
      {size === 'phone' && edits && !editing && !planning && <button type="button" className="fl-fab" aria-label={road && !project ? L('ui.flow.board.newProject') : L('ui.flow.board.newCard')} onClick={make}><FlIcon name="plus" size={24} /></button>}
      {view && over?.kind === 'archive' && <Archive key={of} boardId={view.board.id} view={view} q={over.q} onOpen={openCard} onClose={shut} />}
      {card && <CardWindow key={card} cardId={card} view={view} stepId={at.step} asking={asking === card} onClose={close} onOpen={(id) => openCard(id)} />}
      {view && over?.kind === 'card' && <NewCard key={of} view={view} from={over.projectId ? NO_FILTERS : filters} stageId={over.stageId} projectId={over.projectId} onClose={shut} onDone={(id, open) => (shut(), open && openCard(id))} />}
      {view && over?.kind === 'project' && <NewProject key={of} view={view} dates={over.dates} onClose={shut} onDone={(epic) => (shut(), go({ board: boardId, epic }))} />}
      {view && over?.kind === 'pace' && <PaceDialog key={of} view={view} onClose={shut} />}
      {over?.kind === 'board' && <BoardDialog key={over.edit ? of : 'new'} {...(over.edit && view ? { board: view } : {})} onClose={shut} onDone={(id) => (shut(), id !== boardId && go({ board: id }))} />}
      <MenuHost />
      <Live />
    </div>
  )
}

// The shape of a board, before it comes.
function Loading(): ReactNode {
  return (
    <div className="fl-loading" role="status" aria-label={L('ui.flow.common.loading')}>
      {[3, 2, 3, 2, 1].map((n, i) => <div key={i}><b />{Array.from({ length: n }, (_, k) => <i key={k} />)}</div>)}
    </div>
  )
}
