// Who gets tasks from the app, at what pace each, who checks what they hand in, and whether the head changes the pace.
import { useState, type ReactNode } from 'react'
import type { BoardPlan, Pace } from '../../../../../shared/board-hours'
import { bossOf } from '../../../../../shared/org'
import { useStore, type Agent } from '../../../store'
import { CqIcon, Face, Menu, menuFrom, type MenuAt } from '../ui'
import type { CardsData } from '../useCards'
import { Check, Pick } from './fields'

// What one of them checks. Work with no code in it goes to any of them.
export type Part = 'all' | 'backend' | 'sites'
export interface Checker {
  id: string
  part: Part
}
export interface Crew {
  gets: string[]
  checks: Checker[]
}
const PARTS: [Part, string][] = [['all', 'Confere tudo'], ['backend', 'Só backend'], ['sites', 'Só sites e apps']]
const PACES: [Pace | 'board', string][] = [['board', 'Segue o quadro'], ['normal', 'Sempre Normal'], ['fast', 'Sempre Acelerado']]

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
  const setChecks = (next: Checker[]): void => setCrew({ ...crew, checks: next })
  const queue = (id: string): number => (tasks ?? []).filter((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === id).length
  const covers = (part: Part): boolean => checks.some((c) => c.part === 'all' || c.part === part)
  const gap = !checks.length ? '' : !covers('backend') ? 'backend' : !covers('sites') ? 'sites e apps' : ''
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
    setMenu(menuFrom(el, 'Quem vai ajudar a conferir?', helpers.map((a) => ({
      key: a.id,
      label: a.name,
      note: crew.gets.includes(a.id) ? `${a.role} · também recebe tarefas` : a.role,
      icon: <Face id={a.id} data={data} size={28} />,
      run: () => setChecks([...checks, { id: a.id, part: 'all' }])
    }))))
  return (
    <>
      <h3>Quem confere as entregas {checks.length > 0 && <span>{checks.length}</span>}</h3>
      <p className="cq-hint">
        {!checks.length ? 'Ninguém confere antes: toda entrega espera o seu OK.' : checks.length === 1 ? 'Olha as entregas antes de elas chegarem a você. Juntou muita coisa? Adicione mais alguém.' : 'Cada entrega passa por um deles antes de chegar a você. Se mais de um puder conferir, vai para quem tem menos na fila.'}
      </p>
      <ul className="cq-rows cq-crew">
        {checks.map((c) => {
          const n = queue(c.id)
          return (
            <li key={c.id} className="cq-row">
              <Face id={c.id} data={data} size={34} />
              <div><b>{data.name(c.id)}</b><small>{n ? `${n} na fila agora` : 'Fila vazia'}</small></div>
              <Pick label={`O que ${data.name(c.id)} confere`} value={c.part} options={PARTS} onPick={(part) => setChecks(checks.map((x) => (x.id === c.id ? { ...x, part } : x)))} />
              <button type="button" className="cq-icon" aria-label={`Tirar ${data.name(c.id)}`} title="Tirar" onClick={() => setChecks(checks.filter((x) => x.id !== c.id))}><CqIcon name="x" size={15} /></button>
            </li>
          )
        })}
        {checks.length < team.length && <li><button type="button" className="cq-row cq-row-add" onClick={(e) => add(e.currentTarget)}><CqIcon name="plus" /><span>{checks.length ? 'Adicionar mais um' : 'Escolher quem confere'}</span></button></li>}
      </ul>
      {gap && <p className="cq-hint is-warn" role="status">Ninguém confere {gap}: essas entregas vêm direto para você.</p>}
      {checks.some((c) => crew.gets.includes(c.id)) && <p className="cq-hint">Ninguém confere o próprio trabalho: ele vai para outro da lista ou para você.</p>}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {head && <Check on={plan.head} label={`${head.name} pode mudar o ritmo`} note="Entre Normal e Acelerado, até o próximo horário. Parar é só com você." onPick={(on) => change({ head: on })} />}
      <h3>Quem recebe tarefas <span>{crew.gets.length} de {team.length}</span></h3>
      <ul className="cq-rows cq-crew">
        {list.map((a) => {
          const on = crew.gets.includes(a.id)
          return (
            <li key={a.id} className={`cq-row ${on ? '' : 'is-out'}`}>
              <Face id={a.id} data={data} size={34} />
              <div><b>{a.name}</b><small>{a.role}</small></div>
              {on && <Pick label={`Ritmo de ${a.name}`} value={plan.own[a.id] ?? 'board'} options={PACES} onPick={(v) => own(a.id, v)} />}
              <button type="button" className="cq-switch" role="switch" aria-checked={on} aria-label={`${a.name} recebe tarefas`} onClick={() => toggle(a.id, !on)}><i aria-hidden="true" /></button>
            </li>
          )
        })}
      </ul>
    </>
  )
}
