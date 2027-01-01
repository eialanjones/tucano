// The board page: the five views of the same cards, search and filters, and the card open on top.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Task } from '../../../../shared/types'
import { navigate, toast, useStore } from '../../store'
import { isPageBehind } from '../../window-over'
import { DeliveryPanel } from '../epics/DeliveryPanel'
import { AgentsView } from './AgentsView'
import { BoardView, type Filters } from './BoardView'
import { CardModal } from './CardModal'
import { NewCard } from './NewCard'
import { cardOfOne, holderOf, type CardView } from './model'
import { PaceButton } from './pace/PaceButton'
import { ProjectsView } from './ProjectsView'
import { StatsView } from './StatsView'
import { TeamView } from './TeamView'
import { CqIcon } from './ui'
import { useCards } from './useCards'

export type CardsTab = 'board' | 'projects' | 'team' | 'stats' | 'agents'

export function CardsPage(): ReactNode {
  const view = useStore((s) => s.view)
  const asked = view?.kind === 'board' ? view : undefined
  const data = useCards()
  const b = data.board
  const [tab, setTab] = useState<CardsTab>(asked?.tab === 'epics' ? 'projects' : 'board')
  const [filters, setFilters] = useState<Filters>({ q: '', project: '', who: '' })
  // The open card is remembered by one of its tasks too: a card of one gets its real id while it is open.
  const [open, setOpen] = useState<{ key: string; task?: string; talk?: boolean } | null>(null)
  // A done task the board doesn't list, opened from a link: shown as a card of one while it is open.
  const [orphan, setOrphan] = useState<CardView | null>(null)
  const [row, setRow] = useState<string | null>(null)
  const [creating, setCreating] = useState<{ project: string } | null>(null)
  const [deciding, setDeciding] = useState<Task | null>(null)
  const search = useRef<HTMLInputElement>(null)

  const show = useCallback((v: CardView, task?: string): void => {
    setOpen({ key: v.key, ...((task ?? v.tasks[0]?.id) ? { task: task ?? v.tasks[0]!.id } : {}) })
    setRow(task ?? null)
  }, [])
  const current = b && open ? (b.views.find((v) => v.key === open.key) ?? b.views.find((v) => v.tasks.some((t) => t.id === open.task)) ?? (orphan?.key === open.key ? orphan : undefined)) : undefined
  useEffect(() => {
    // Follow the card to its new id, and close it when it is gone.
    if (current && open && current.key !== open.key) setOpen({ ...open, key: current.key })
  }, [current, open])

  // Links into the board: a task opens its card, "projects" opens that view.
  useEffect(() => {
    if (asked?.tab === 'epics') setTab('projects')
  }, [asked?.tab, asked?.epic])
  useEffect(() => {
    if (!b || !asked?.task) return
    const found = b.views.find((v) => v.tasks.some((t) => t.id === asked.task))
    const task = found ? undefined : b.all.find((t) => t.id === asked.task)
    const card = found ?? (task ? cardOfOne(task, b.you) : undefined)
    if (card) {
      setTab('board')
      if (!found) setOrphan(card)
      show(card, asked.task)
    } else toast(L('ui.personTask.notHereAnymore'))
    navigate({ kind: 'board', ...(asked.tab ? { tab: asked.tab } : {}), ...(asked.epic ? { epic: asked.epic } : {}) })
  }, [b, asked, show])

  // A question's "open the card", from the conversation.
  useEffect(() => {
    if (!b || !asked?.card) return
    const found = b.views.find((v) => v.card?.id === asked.card)
    if (found) {
      setTab('board')
      setOpen({ key: found.key, ...(found.tasks[0] ? { task: found.tasks[0].id } : {}), talk: true })
      setRow(null)
    } else toast(L('ui.cards.cardNotHereAnymore'))
    navigate({ kind: 'board' })
  }, [b, asked])

  useEffect(() => {
    const keys = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || current || creating || isPageBehind() || (e.target as Element).closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      if (e.key === 'n') (e.preventDefault(), setCreating({ project: filters.project }))
      else if (e.key === '/') (e.preventDefault(), search.current?.focus())
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [current, creating, filters.project])

  const whoList = useMemo(() => {
    if (!b) return []
    const ids = new Set(b.views.flatMap((v) => v.tasks.filter((t) => t.state !== 'done').flatMap((t) => holderOf(b, t) ?? [])))
    ids.delete(b.you)
    return [...(b.you ? [b.you] : []), ...[...ids].sort((x, y) => data.name(x).localeCompare(data.name(y)))]
  }, [b, data])
  const waiting = data.work.waiting.length
  const openCount = b?.views.filter((v) => v.column !== 'done').length ?? 0
  const filtered = !!(filters.q || filters.project || filters.who)
  const tabs: [CardsTab, string][] = [['board', L('ui.cards.tabBoard')], ['projects', L('ui.cards.tabProjects')], ['team', L('ui.cards.tabTeam')], ['stats', L('ui.cards.tabNumbers')], ['agents', L('ui.cards.tabWithAgents')]]
  const clear = (): void => setFilters({ q: '', project: '', who: '' })
  const pick = (key: keyof Filters, value: string): void => setFilters({ ...filters, [key]: value })
  const part = { b: b!, data, filters, onOpen: show }

  return (
    <div className="cq cq-page">
      <header className="cq-head">
        <div>
          <h1>{L('ui.cards.boardTitle')}</h1>
          <p>{b ? L('ui.cards.openCards', { n: openCount }) : L('ui.cards.loading')}</p>
        </div>
        <span className="cq-gap" />
        {b && <PaceButton data={data} />}
        <button className="cq-btn is-ink cq-new" disabled={!b} onClick={() => setCreating({ project: filters.project })}><CqIcon name="plus" />{L('ui.cards.newCard')}</button>
      </header>
      <nav className="cq-tabs" aria-label={L('ui.cards.views')}>
        {tabs.map(([id, name]) => (
          <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => (setTab(id), view?.kind === 'board' && view.tab && navigate({ kind: 'board' }))}>
            {name}
            {id === 'agents' && waiting > 0 && <b className="cq-count" aria-label={L('ui.cards.nWaitYou', { n: waiting })}>{waiting}</b>}
          </button>
        ))}
      </nav>
      {(tab === 'board' || tab === 'projects') && (
        <div className="cq-filters">
          <label className="cq-field">
            <CqIcon name="search" />
            <input ref={search} type="search" value={filters.q} placeholder={L('ui.cards.search')} aria-label={L('ui.cards.search')} onChange={(e) => pick('q', e.target.value)} />
          </label>
          <select value={filters.project} aria-label={L('ui.cards.project')} onChange={(e) => pick('project', e.target.value)}>
            <option value="">{L('ui.cards.allProjects')}</option>
            {data.epics.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
          <select value={filters.who} aria-label={L('ui.cards.whoDoesIt')} onChange={(e) => pick('who', e.target.value)}>
            <option value="">{L('ui.cards.everyone')}</option>
            {whoList.map((id) => <option key={id} value={id}>{id === b!.you ? L('ui.cards.you') : data.name(id)}</option>)}
          </select>
          {filtered && <button className="cq-link" onClick={clear}>{L('ui.cards.clear')}</button>}
        </div>
      )}
      {tab === 'board' && b && waiting > 0 && (
        <button className="cq-ag-line" onClick={() => setTab('agents')}>
          <span>{L('ui.cards.agentsWaitLine', { n: waiting })}</span>
          <b>{L('ui.cards.see')}</b>
        </button>
      )}
      <main className="cq-main">
        {!b ? (
          data.failed ? (
            <div className="cq-none-found" role="alert">
              <h2>{L('ui.cards.couldntLoadBoard')}</h2>
              <button className="cq-btn is-ink" onClick={data.retry}>{L('ui.cards.tryAgain')}</button>
            </div>
          ) : (
            <div className="cq-cols" aria-busy="true" aria-label={L('ui.cards.loading')}>
              {[0, 1, 2, 3, 4].map((i) => <section key={i} className="cq-col cq-skel"><i /><i />{i % 2 === 0 && <i />}</section>)}
            </div>
          )
        ) : tab === 'board' ? (
          <BoardView b={b} data={data} filters={filters} onOpen={show} onNew={() => setCreating({ project: filters.project })} onClear={clear} />
        ) : tab === 'projects' ? (
          <ProjectsView {...part} epicId={asked?.epic} onClear={clear} onNew={(project) => setCreating({ project })} onSeeBoard={(project) => (setFilters({ q: '', project, who: '' }), setTab('board'))} />
        ) : tab === 'team' ? (
          <TeamView {...part} />
        ) : tab === 'stats' ? (
          <StatsView {...part} />
        ) : (
          <AgentsView {...part} />
        )}
      </main>
      {b && current && !deciding && <CardModal key={open!.task ?? open!.key} b={b} v={current} data={data} openRow={row} setOpenRow={setRow} onOpen={show} onClose={() => setOpen(null)} onDecide={setDeciding} talkFirst={!!open!.talk} />}
      {b && creating && <NewCard b={b} data={data} project={creating.project} onClose={() => setCreating(null)} onDone={(id) => setOpen({ key: id })} />}
      {b && deciding && (
        <div className="bd cq-bd cq-deciding">
          <DeliveryPanel t={b.all.find((t) => t.id === deciding.id) ?? deciding} allTasks={b.all} epic={data.epics.find((e) => e.id === deciding.epicId)} agents={data.agents} onClose={() => setDeciding(null)} />
        </div>
      )}
    </div>
  )
}
