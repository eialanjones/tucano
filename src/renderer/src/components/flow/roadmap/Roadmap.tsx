// The roadmap: every project of the board in time or in a list, which of them need someone and why, and what is coming.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { daysTo } from '../../../../../shared/flow/progress'
import { canEdit } from '../../../../../shared/flow/rules'
import type { FlowProjectRow } from '../../../../../shared/flow/view'
import { useNow } from '../../../store/flow'
import { foldText } from '../../WhoPicker'
import { useWho } from '../Face'
import type { RoadmapProps } from '../props'
import { FlIcon } from '../symbols'
import { Btn, Empty, Menu, menuFrom, Pop, Seg, useWidth, type MenuAt } from '../ui'
import { dayOf } from '../when'
import { NextPanel, SOON } from './NextPanel'
import { ProjectList } from './ProjectList'
import { needsSomeone, standing, STATES, type Standing } from './state'
import { Timeline, type Group } from './Timeline'

type By = 'category' | 'lead' | 'state' | 'none'
type Mode = 'time' | 'list'
type Pick = 'open' | 'attention' | 'soon' | 'done'
interface Kept { mode?: Mode; phone?: Mode; by?: By; next?: boolean }

const KEPT = 'flow.roadmap' // how this device likes to see it
const kept = (): Kept => {
  try {
    return (JSON.parse(localStorage.getItem(KEPT) ?? '{}') as Kept | null) ?? {}
  } catch {
    return {}
  }
}

export function Roadmap({ view, q, onOpen, onNew }: RoadmapProps): ReactNode {
  const page = useRef<HTMLDivElement>(null)
  const width = useWidth(page)
  const [phone, tight, beside] = [width < 760, width < 1100, width >= 1180]
  const now = useNow()
  const today = dayOf(now)
  const who = useWho(view.names)
  const edits = canEdit(view.role)
  const [prefs, setPrefs] = useState(kept)
  const [pick, setPick] = useState<Pick>('open')
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [next, setNext] = useState<Element | null>(null) // where there is no room beside, it opens from its button
  const keep = (o: Kept): void => {
    const all = { ...prefs, ...o }
    setPrefs(all)
    try {
      localStorage.setItem(KEPT, JSON.stringify(all))
    } catch {
      /* it lasts while the page is open */
    }
  }
  // With no dates at all the timeline is bare ground, and the projects seem to be gone: it opens on the list. Said once,
  // on the way in, so giving a project its dates doesn't change the page under one's hands.
  const [asked, setAsked] = useState<Mode | undefined>(() => (view.projects.some((p) => !p.doneAt && p.start && p.end) ? undefined : 'list'))
  const mode = phone ? (prefs.phone ?? 'list') : (asked ?? prefs.mode ?? 'time')
  const by = prefs.by ?? 'none'
  const side = beside && (prefs.next ?? true)

  // ---------- which ones ----------
  const words = foldText(q.trim())
  const category = (p: FlowProjectRow): string => view.board.categories.find((c) => c.id === p.categoryId)?.name ?? ''
  const found = words ? view.projects.filter((p) => foldText(`${p.name} ${category(p)} ${p.lead ? who(p.lead).name : ''}`).includes(words) || view.tiles.some((t) => t.projectId === p.id && foldText(t.title).includes(words))) : view.projects
  const all = found.map((p) => ({ p, s: standing(p, view.projects, now) }))
  const tests: Record<Pick, (x: { p: FlowProjectRow; s: Standing }) => boolean> = {
    open: ({ p }) => !p.doneAt,
    attention: ({ s }) => needsSomeone(s),
    soon: ({ p }) => !p.doneAt && !!p.end && p.end >= today && daysTo(today, p.end) <= SOON,
    done: ({ p }) => !!p.doneAt
  }
  const picks: [Pick, string][] = [['open', L('ui.flow.road.open')], ['attention', L('ui.flow.road.attention')], ['soon', L('ui.flow.road.soon', { n: SOON })], ['done', L('ui.flow.road.done')]]
  const count = (k: Pick): number => all.filter(tests[k]).length

  // By where they begin, so what comes after is lower. The order holds while one looks: a bar let go on another day
  // stays in its row, and only picking other projects sorts them again.
  const order = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] })
  const key = `${view.board.id} ${pick} ${by}`
  const start = (a: FlowProjectRow, b: FlowProjectRow): number => (a.start ?? '9').localeCompare(b.start ?? '9') || (a.end ?? '9').localeCompare(b.end ?? '9') || a.position - b.position
  const picked = all.filter(tests[pick])
  if (order.current.key !== key) order.current = { key, ids: [] }
  const had = order.current.ids
  order.current.ids = [...had, ...view.projects.filter((p) => !had.includes(p.id) && picked.some((x) => x.p.id === p.id)).sort(start).map((p) => p.id)]
  const place = new Map(order.current.ids.map((id, i) => [id, i]))
  const list = [...picked].sort((a, b) => place.get(a.p.id)! - place.get(b.p.id)!)

  const time = mode === 'time'
  const undated = time ? list.filter(({ p }) => !p.doneAt && !(p.start && p.end)).map((x) => x.p) : []
  const placed = list.filter((x) => !undated.includes(x.p))
  const groups = ((): Group[] => {
    if (by === 'none') return placed.length ? [{ key: 'all', name: '', items: placed.map((x) => x.p) }] : []
    const of = (test: (x: { p: FlowProjectRow; s: Standing }) => boolean): FlowProjectRow[] => placed.filter(test).map((x) => x.p)
    const made: Group[] =
      by === 'category'
        ? [...view.board.categories.map((c) => ({ key: c.id, name: c.name, color: c.color, items: of(({ p }) => p.categoryId === c.id) })), { key: '-', name: L('ui.flow.new.noCategory'), items: of(({ p }) => !category(p)) }]
        : by === 'lead'
          ? [...[...new Set(placed.flatMap(({ p }) => (p.lead ? [p.lead] : [])))].map(who).sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name)).map((w) => ({ key: w.id, name: w.me ? L('ui.flow.common.nameYou', { name: w.name }) : w.name, items: of(({ p }) => p.lead === w.id) })), { key: '-', name: L('ui.flow.filter.noOwner'), items: of(({ p }) => !p.lead) }]
          : STATES.map((k) => ({ key: k, name: k === 'future' ? L('ui.flow.road.notYet') : (placed.find((x) => x.s.key === k)?.s.label ?? ''), items: of(({ s }) => s.key === k) }))
    return made.filter((g) => g.items.length)
  })()

  const bys: [By, string][] = [['none', L('ui.flow.road.byNone')], ['category', L('ui.flow.filter.category')], ['lead', L('ui.flow.new.owner')], ['state', L('ui.flow.road.state')]]
  const grouping = (
    <button type="button" className="fl-rm-by" aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => setMenu(menuFrom(e.currentTarget, L('ui.flow.road.groupBy'), bys.map(([k, label]) => ({ key: k, label, checked: k === by, run: () => keep({ by: k }) }))))}>
      <span>{by === 'none' ? L('ui.flow.road.group') : bys.find(([k]) => k === by)![1]}</span><FlIcon name="down" size={14} />
    </button>
  )

  const first = !view.projects.length
  if (first)
    return (
      <div className="fl-rm" ref={page}>
        <Empty title={L('ui.flow.road.emptyTitle')} text={L('ui.flow.road.emptyText')} {...(edits ? { action: { label: L('ui.flow.road.createFirst'), run: () => onNew() } } : {})} />
      </div>
    )
  const nothing = list.length ? undefined : (
    <div className="fl-rm-none" role="status">
      {words ? L('ui.flow.road.noneNamed', { q: q.trim() }) : pick === 'attention' ? <><b>{L('ui.flow.road.noneAttention')}</b> {L('ui.flow.road.goodSign')}</> : L('ui.flow.road.nothingHere')}
    </div>
  )
  return (
    <div className={`fl-rm ${phone ? 'is-phone' : ''}`} ref={page}>
      <div className="fl-rm-main">
        <div className="fl-rm-head">
          <div className="fl-rm-picks" role="group" aria-label={L('ui.flow.road.which')}>
            {picks.map(([k, name]) => {
              const n = count(k)
              return <button key={k} type="button" aria-pressed={pick === k} className={k === 'attention' && n ? 'is-warn' : undefined} onClick={() => setPick(k)}><b>{n}</b>{name}</button>
            })}
          </div>
          <div className="fl-rm-tools">
            {!time && !phone && grouping}
            <Seg label={L('ui.flow.road.howToSee')} value={mode} options={[['time', L('ui.flow.road.timeline')], ['list', L('ui.flow.road.list')]]} onChange={(m) => (setAsked(m), keep(phone ? { phone: m } : { mode: m }))} />
            <Btn kind={side ? 'plain' : 'quiet'} open={side || !!next} run={(el) => (beside ? keep({ next: !side }) : setNext(el))}>{L('ui.flow.road.upNext')}</Btn>
          </div>
        </div>
        {time ? (
          <Timeline key={view.board.id} view={view} groups={groups} undated={undated} named={by !== 'none'} now={now} who={who} edits={edits} phone={phone} tight={tight} corner={grouping} empty={nothing} onOpen={onOpen} onNew={onNew} />
        ) : nothing ?? <ProjectList view={view} groups={groups} named={by !== 'none'} now={now} who={who} onOpen={onOpen} />}
      </div>
      {side && <aside className="fl-rm-side" aria-label={L('ui.flow.road.upNext')}><NextPanel view={view} now={now} onOpen={onOpen} onAll={() => setPick('attention')} /></aside>}
      {next && !beside && <Pop from={next} label={L('ui.flow.road.upNext')} onClose={() => setNext(null)}><NextPanel view={view} now={now} onOpen={(id) => (setNext(null), onOpen(id))} onAll={() => (setNext(null), setPick('attention'))} /></Pop>}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
