// "Projetos": the projects at the side, one open beside them. Goals live in their own entry of the same list.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { epicPriority } from '../../../../shared/cards'
import { loadGoals, navigate, useStore } from '../../store'
import { EpicPanel } from '../epics/EpicPanel'
import { EpicsPage } from '../epics/EpicsPage'
import { fold, holderOf, matches, projectColor } from './model'
import { ProjectDetail, ProjectIcon } from './ProjectDetail'
import { projectData, type ProjectData } from './projectData'
import { CqIcon, PRIORITY_NAMES, PriorityIcon } from './ui'
import type { ViewProps } from './viewProps'

const GOALS = 'goals'

function say(p: ProjectData): { text: string; warn?: boolean } {
  if (p.you) return { text: L('ui.cards.nWithYou', { n: p.you }), warn: true }
  if (p.tasks.length && p.done === p.tasks.length) return { text: L('ui.cards.allDone') }
  if (p.doing) return { text: L('ui.cards.nInProgress', { n: p.doing }) }
  return { text: L('ui.cards.cardCount', { n: p.cards.length }) }
}

function Row({ p, on, onPick }: { p: ProjectData; on: boolean; onPick: () => void }): ReactNode {
  const s = say(p)
  const priority = epicPriority(p.epic)
  return (
    <li>
      <button aria-current={on ? 'true' : undefined} onClick={onPick}>
        <ProjectIcon color={projectColor(p.epic.id)} />
        <span className="cq-pj-t">
          <b>
            <span>{p.epic.title}</span>
            {priority !== 2 && <span className={`cq-pri is-p${priority}`} title={L('ui.cards.priorityName', { name: PRIORITY_NAMES()[priority]! })}><PriorityIcon p={priority} /></span>}
          </b>
          <small className={s.warn ? 'is-warn' : ''}>{s.text}</small>
        </span>
        {p.tasks.length > 0 && <span className="cq-pj-pct">{Math.round((100 * p.done) / p.tasks.length)}%</span>}
      </button>
    </li>
  )
}

export function ProjectsView({ b, data, filters, onOpen, epicId, onNew, onSeeBoard, onClear }: ViewProps & { epicId?: string | undefined; onNew: (epicId: string) => void; onSeeBoard: (epicId: string) => void; onClear: () => void }): ReactNode {
  const goals = useStore((s) => s.goals)
  const cards = useStore((s) => s.cards?.cards)
  // null: nothing picked yet (a narrow screen shows the list; a wide one, the first project).
  const [picked, setPicked] = useState<string | null>(epicId ?? null)
  const [panel, setPanel] = useState<{ id?: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const load = (): void => {
    setFailed(false)
    void loadGoals().then((ok) => setFailed(!ok))
  }
  useEffect(load, [])
  // A link to a project (from a goal or a card) opens it once.
  useEffect(() => {
    if (!epicId) return
    setPicked(epicId)
    onClear() // a filter must not hide what was asked for
    navigate({ kind: 'board' })
  }, [epicId])

  const all = useMemo(() => projectData(b, data.epics, cards ?? []), [b, data.epics, cards])
  const shown = all.filter(
    (p) =>
      (!filters.project || p.epic.id === filters.project) &&
      (!filters.q || fold(p.epic.title).includes(fold(filters.q)) || p.cards.some((v) => matches(b, v, filters.q, '', '', data.name))) &&
      (!filters.who || p.tasks.some((t) => t.state !== 'done' && holderOf(b, t) === filters.who))
  )
  const open = shown.filter((p) => p.epic.state !== 'done')
  const closed = shown.filter((p) => p.epic.state === 'done')
  const current = picked === GOALS ? undefined : (shown.find((p) => p.epic.id === picked) ?? open[0] ?? closed[0])

  if (!goals)
    return failed ? (
      <div className="cq-none-found" role="alert">
        <h2>{L('ui.cards.couldntLoadProjects')}</h2>
        <button className="cq-btn is-ink" onClick={load}>{L('ui.cards.tryAgain')}</button>
      </div>
    ) : (
      <div className="cq-pj"><div className="cq-skel-list" aria-busy="true" aria-label={L('ui.cards.loading')}><i /><i /><i /></div></div>
    )

  const groups: [string, ProjectData[]][] = [
    [L('ui.cards.needsYou'), open.filter((p) => p.you)],
    [open.some((p) => p.you) ? L('ui.cards.theOthers') : L('ui.cards.tabProjects'), open.filter((p) => !p.you)]
  ]
  const row = (p: ProjectData): ReactNode => <Row key={p.epic.id} p={p} on={current?.epic.id === p.epic.id} onPick={() => setPicked(p.epic.id)} />
  const edited = panel?.id ? data.epics.find((e) => e.id === panel.id) : undefined
  return (
    <div className={`cq-pj ${picked ? 'is-picked' : ''}`}>
      <nav className="cq-pj-nav" aria-label={L('ui.cards.tabProjects')}>
        {groups.map(([title, list]) => list.length > 0 && (
          <section key={title}>
            <h4>{title}</h4>
            <ul>{list.map(row)}</ul>
          </section>
        ))}
        {closed.length > 0 && (
          <section>
            <button className="cq-fold" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><CqIcon name="chev" />{L('ui.cards.doneProjects', { n: closed.length })}</button>
            {showDone && <ul>{closed.map(row)}</ul>}
          </section>
        )}
        <button className="cq-fold" onClick={() => setPanel({})}><CqIcon name="plus" />{L('ui.cards.newProject')}</button>
        <button className="cq-fold" aria-current={picked === GOALS ? 'true' : undefined} onClick={() => setPicked(GOALS)}><CqIcon name="check" />{L('ui.cards.goals')}</button>
      </nav>
      <div className={`cq-pj-d ${picked === GOALS ? 'is-goals' : ''}`}>
        {picked === GOALS ? (
          <>
            <button className="cq-link cq-back" onClick={() => setPicked(null)}><CqIcon name="chev" />{L('ui.cards.tabProjects')}</button>
            <EpicsPage embedded />
          </>
        ) : current ? (
          <ProjectDetail key={current.epic.id} p={current} q={filters.q} color={projectColor(current.epic.id)} b={b} data={data} onOpen={onOpen} onNew={() => onNew(current.epic.id)} onSeeBoard={() => onSeeBoard(current.epic.id)} onEdit={() => setPanel({ id: current.epic.id })} onBack={() => setPicked(null)} />
        ) : (
          <div className="cq-none-found">
            <h2>{all.length ? L('ui.cards.noProjectWithFilter') : L('ui.cards.noProjectsYet')}</h2>
            {!all.length && <p className="cq-hint">{L('ui.cards.projectHint')}</p>}
            {!all.length && <button className="cq-btn is-ink" onClick={() => setPanel({})}>{L('ui.cards.newProject')}</button>}
          </div>
        )}
      </div>
      {panel && (
        <div className="bd cq-bd cq-deciding">
          <EpicPanel {...(edited ? { epic: edited } : {})} goal={goals.goals.find((g) => g.id === edited?.goalId)} team={data.team} onClose={() => setPanel(null)} onSaved={(e) => (setPanel(null), setPicked(e.id), panel.id ? undefined : onClear(), void loadGoals())} onRemoved={() => (setPanel(null), setPicked(null), void loadGoals())} />
        </div>
      )}
    </div>
  )
}
