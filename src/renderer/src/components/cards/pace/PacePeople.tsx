// Who gets tasks from the app, at what pace each, who checks what they hand in, and whether the head changes the pace.
import { useState, type ReactNode } from 'react'
import type { BoardPlan, Pace } from '../../../../../shared/board-hours'
import type { BoardChecker, CheckPart } from '../../../../../shared/board-now'
import { L } from '../../../../../shared/lang'
import { bossOf } from '../../../../../shared/org'
import { useStore, type Agent } from '../../../store'
import { CqIcon, Face, Menu, menuFrom, type MenuAt } from '../ui'
import type { CardsData } from '../useCards'
import { Check, Pick } from './fields'

export interface Crew {
  gets: string[]
  checks: BoardChecker[]
}
const PARTS = (): [CheckPart, string][] => [['all', L('ui.cards.pace.checksAll')], ['backend', L('ui.cards.pace.checksBackend')], ['sites', L('ui.cards.pace.checksSites')]]
const PACES = (): [Pace | 'board', string][] => [['board', L('ui.cards.pace.followsBoard')], ['normal', L('ui.cards.pace.alwaysNormal')], ['fast', L('ui.cards.pace.alwaysFast')]]

// The head above whoever gets tasks: the only agent that may change the pace.
function headOf(team: Agent[], gets: string[]): Agent | undefined {
  let at = team.find((a) => gets.includes(a.id))
  for (let i = 0, up = at && bossOf(team, at); up && i < team.length; i++, up = bossOf(team, at!)) at = up
  return at && team.some((a) => a.id !== at!.id && bossOf(team, a)) ? at : undefined
}

export function PacePeople({ plan, data, crew, change, setCrew }: { plan: BoardPlan; data: CardsData; crew: Crew; change: (p: Partial<BoardPlan>) => void; setCrew: (c: Crew) => void }): ReactNode {
  const { team } = data
  const tasks = useStore((x) => x.tasks)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const checks = crew.checks.filter((c) => team.some((a) => a.id === c.id))
  const gets = team.filter((a) => crew.gets.includes(a.id)).length
  const setChecks = (next: BoardChecker[]): void => setCrew({ ...crew, checks: next })
  const queue = (id: string): number => (tasks ?? []).filter((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === id).length
  const covers = (part: CheckPart): boolean => checks.some((c) => c.part === 'all' || c.part === part)
  const gap = !checks.length ? '' : !covers('backend') ? L('ui.cards.pace.gapBackend') : !covers('sites') ? L('ui.cards.pace.gapSites') : ''
  const list = [...team.filter((a) => crew.gets.includes(a.id)), ...team.filter((a) => !crew.gets.includes(a.id))]
  const head = headOf(team, crew.gets)
  const toggle = (id: string, on: boolean): void => setCrew({ ...crew, gets: on ? [...crew.gets, id] : crew.gets.filter((x) => x !== id) })
  const own = (id: string, v: Pace | 'board'): void => {
    const { [id]: _, ...rest } = plan.own
    change({ own: v === 'board' ? rest : { ...rest, [id]: v } })
  }
  // Those who work beside a checker first: they know the work.
  const areas = new Set(team.filter((a) => checks.some((c) => c.id === a.id)).map((a) => bossOf(team, a)?.id).filter(Boolean))
  const near = (a: Agent): boolean => areas.has(a.id) || areas.has(bossOf(team, a)?.id)
  const rest = team.filter((a) => !checks.some((c) => c.id === a.id))
  const helpers = [...rest.filter(near), ...rest.filter((a) => !near(a))]
  const add = (el: Element): void =>
    setMenu(menuFrom(el, L('ui.cards.pace.whoHelps'), helpers.map((a) => ({
      key: a.id,
      label: a.name,
      note: crew.gets.includes(a.id) ? L('ui.cards.pace.alsoGetsTasks', { role: a.role }) : a.role,
      icon: <Face id={a.id} data={data} size={28} />,
      run: () => setChecks([...crew.checks, { id: a.id, part: 'all' }])
    }))))
  return (
    <>
      <h3>{L('ui.cards.pace.whoChecks')} {checks.length > 0 && <span>{checks.length}</span>}</h3>
      <p className="cq-hint">
        {!checks.length ? L('ui.cards.pace.noChecker') : checks.length === 1 ? L('ui.cards.pace.oneChecker') : L('ui.cards.pace.manyCheckers')}
      </p>
      <ul className="cq-rows cq-crew">
        {checks.map((c) => {
          const n = queue(c.id)
          return (
            <li key={c.id} className="cq-row">
              <Face id={c.id} data={data} size={34} />
              <div><b>{data.name(c.id)}</b><small>{n ? L('ui.cards.pace.inLine', { n }) : L('ui.cards.pace.lineEmpty')}</small></div>
              <Pick label={L('ui.cards.pace.whatChecks', { name: data.name(c.id) })} value={c.part} options={PARTS()} onPick={(part) => setChecks(crew.checks.map((x) => (x.id === c.id ? { ...x, part } : x)))} />
              <button type="button" className="cq-icon" aria-label={L('ui.cards.pace.removeName', { name: data.name(c.id) })} title={L('ui.cards.pace.remove')} onClick={() => setChecks(crew.checks.filter((x) => x.id !== c.id))}><CqIcon name="x" size={15} /></button>
            </li>
          )
        })}
        {checks.length < team.length && <li><button type="button" className="cq-row cq-row-add" onClick={(e) => add(e.currentTarget)}><CqIcon name="plus" /><span>{checks.length ? L('ui.cards.pace.addOne') : L('ui.cards.pace.pickChecker')}</span></button></li>}
      </ul>
      {gap && <p className="cq-hint is-warn" role="status">{gap}</p>}
      {checks.some((c) => crew.gets.includes(c.id)) && <p className="cq-hint">{L('ui.cards.pace.ownWork')}</p>}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {head && <Check on={plan.head} label={L('ui.cards.pace.headMayChange', { name: head.name })} note={L('ui.cards.pace.headNote')} onPick={(on) => change({ head: on })} />}
      <h3>{L('ui.cards.pace.whoGetsTasks')} <span>{L('ui.cards.pace.ofTotal', { n: gets, total: team.length })}</span></h3>
      <ul className="cq-rows cq-crew">
        {list.map((a) => {
          const on = crew.gets.includes(a.id)
          return (
            <li key={a.id} className={`cq-row ${on ? '' : 'is-out'}`}>
              <Face id={a.id} data={data} size={34} />
              <div><b>{a.name}</b><small>{a.role}</small></div>
              {on && <Pick label={L('ui.cards.pace.paceOf', { name: a.name })} value={plan.own[a.id] ?? 'board'} options={PACES()} onPick={(v) => own(a.id, v)} />}
              <button type="button" className="cq-switch" role="switch" aria-checked={on} aria-label={L('ui.cards.pace.getsTasks', { name: a.name })} onClick={() => toggle(a.id, !on)}><i aria-hidden="true" /></button>
            </li>
          )
        })}
      </ul>
    </>
  )
}
