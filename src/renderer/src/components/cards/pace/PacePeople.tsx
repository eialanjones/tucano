// Who gets tasks from the app, at what pace each, who checks what they hand in, and whether the head changes the pace.
import type { ReactNode } from 'react'
import type { BoardPlan, Pace } from '../../../../../shared/board-hours'
import { bossOf } from '../../../../../shared/org'
import type { Agent } from '../../../store'
import { Face } from '../ui'
import type { CardsData } from '../useCards'
import { Check, Pick } from './fields'

export interface Crew {
  gets: string[]
  checks: string | null
  shares: string | null
}
const PACES: [Pace | 'board', string][] = [['board', 'Segue o quadro'], ['normal', 'Sempre Normal'], ['fast', 'Sempre Acelerado']]

// The head above whoever gets tasks: the only agent that may change the pace.
function headOf(team: Agent[], gets: string[]): Agent | undefined {
  let at = team.find((a) => gets.includes(a.id))
  for (let i = 0, up = at && bossOf(team, at); up && i < team.length; i++, up = bossOf(team, at!)) at = up
  return at && team.some((a) => a.id !== at!.id && bossOf(team, a)) ? at : undefined
}

export function PacePeople({ plan, data, crew, change, setCrew }: { plan: BoardPlan; data: CardsData; crew: Crew; change: (p: Partial<BoardPlan>) => void; setCrew: (c: Crew) => void }): ReactNode {
  const { team } = data
  const checker = crew.checks && team.some((a) => a.id === crew.checks) ? crew.checks : null
  const free = team.filter((a) => a.id !== crew.checks && a.id !== crew.shares)
  const list = [...free.filter((a) => crew.gets.includes(a.id)), ...free.filter((a) => !crew.gets.includes(a.id))]
  const head = headOf(team, crew.gets)
  const toggle = (id: string, on: boolean): void => setCrew({ ...crew, gets: on ? [...crew.gets, id] : crew.gets.filter((x) => x !== id) })
  const own = (id: string, v: Pace | 'board'): void => {
    const { [id]: _, ...rest } = plan.own
    change({ own: v === 'board' ? rest : { ...rest, [id]: v } })
  }
  const others = team.filter((a) => !crew.gets.includes(a.id))
  return (
    <>
      <h3>Quem confere as entregas</h3>
      <div className="cq-rows">
        <div className="cq-row"><div><b>Quem confere</b><small>{checker ? `Só chega a você o que ${data.name(checker)} mandar.` : 'Toda entrega espera o seu OK.'}</small></div><Pick label="Quem confere" value={checker ?? ''} options={[['', 'Eu mesmo'], ...others.filter((a) => a.id !== crew.shares).map((a): [string, string] => [a.id, a.name])]} onPick={(id) => setCrew({ ...crew, checks: id || null, ...(id ? {} : { shares: null }) })} /></div>
        {checker && <div className="cq-row"><div><b>Quem divide</b><small>Fica com as entregas de sites e apps.</small></div><Pick label="Quem divide" value={crew.shares ?? ''} options={[['', 'Ninguém'], ...others.filter((a) => a.id !== checker).map((a): [string, string] => [a.id, a.name])]} onPick={(id) => setCrew({ ...crew, shares: id || null })} /></div>}
        {head && <Check on={plan.head} label={`${head.name} pode mudar o ritmo`} note="Entre Normal e Acelerado, até o próximo horário. Parar é só com você." onPick={(on) => change({ head: on })} />}
      </div>
      <h3>Quem recebe tarefas <span>{crew.gets.length} de {free.length}</span></h3>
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
