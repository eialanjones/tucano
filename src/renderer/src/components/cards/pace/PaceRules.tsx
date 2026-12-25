// What each pace does, side by side, with its numbers open to change; and what no pace changes.
import type { ReactNode } from 'react'
import { SPEEDS, type BoardPlan, type Pace, type Speed } from '../../../../../shared/board-hours'
import { CqIcon } from '../ui'
import { Check, Pick } from './fields'
import { NAMES, PaceSign, span } from './words'

const NEXT: [number, string][] = [[0, 'Em até 1 min'], ...[5, 10, 20, 30, 60, 120].map((m): [number, string] => [m, `${span(m)} depois`])]
const NUDGE: [number, string][] = [2, 5, 10, 20, 30, 60].map((m) => [m, `Depois de ${span(m)}`])
const BRAKE: [number, string][] = [50, 60, 70, 80, 90].map((n) => [n, `${n}%`])
const SAME = ['Revisão, testes e o seu OK', 'Uma tarefa por agente de cada vez', 'O jeito de falar com clientes', 'Conversas, rotinas e ligações']

export function PaceRules({ plan, batch, agents, change, setBatch }: { plan: BoardPlan; batch: boolean; agents: number; change: (p: Partial<BoardPlan>) => void; setBatch: (on: boolean) => void }): ReactNode {
  const set = (pace: Pace, patch: Partial<Speed>): void => change({ speeds: { ...plan.speeds, [pace]: { ...plan.speeds[pace], ...patch } } })
  const max: [number, string][] = [[0, `Todos (${agents})`], ...Array.from({ length: Math.max(0, agents - 1) }, (_, i): [number, string] => [i + 1, i ? `Até ${i + 1}` : 'Só 1'])]
  const rows: [string, string, (p: Pace) => ReactNode][] = [
    ['Próxima tarefa', 'Depois que o agente termina', (p) => <Pick strong label={`Próxima tarefa, ${NAMES[p]}`} value={plan.speeds[p].next} options={NEXT} onPick={(next) => set(p, { next })} />],
    ['Cobrar tarefa parada', 'Quando ninguém mexe nela', (p) => <Pick strong label={`Cobrar tarefa parada, ${NAMES[p]}`} value={plan.speeds[p].nudge} options={NUDGE} onPick={(nudge) => set(p, { nudge })} />],
    ['Agentes ao mesmo tempo', 'Quantos podem trabalhar juntos', (p) => <Pick strong label={`Agentes ao mesmo tempo, ${NAMES[p]}`} value={plan.speeds[p].max} options={max} onPick={(n) => set(p, { max: n })} />],
    ['Passar adiante', 'Entregar ao próximo do time', (p) => <span className="cq-cmp-t">{p === 'fast' ? 'Assim que termina a parte dele' : 'No fluxo comum'}</span>],
    ['Uso da cota', 'Quanto do plano de IA gasta', (p) => <span className="cq-cmp-t">{p === 'fast' ? 'Maior' : 'Menor'}</span>]
  ]
  const changed = JSON.stringify(plan.speeds) !== JSON.stringify(SPEEDS)
  return (
    <>
      <div className="cq-pd-t"><h3>O que muda em cada ritmo</h3>{changed && <button type="button" className="cq-link" onClick={() => change({ speeds: SPEEDS })}>Voltar ao padrão</button>}</div>
      <div className="cq-cmp" role="table" aria-label="O que muda em cada ritmo">
        <div role="row" className="cq-cmp-h">
          <span role="columnheader" />
          <span role="columnheader"><PaceSign of="normal" />Normal</span>
          <span role="columnheader" className="is-fast"><PaceSign of="fast" />Acelerado</span>
        </div>
        {rows.map(([name, note, cell]) => (
          <div role="row" key={name}>
            <span role="rowheader"><b>{name}</b><small>{note}</small></span>
            <span role="cell" data-l="Normal">{cell('normal')}</span>
            <span role="cell" data-l="Acelerado" className="is-fast">{cell('fast')}</span>
          </div>
        ))}
      </div>
      <h3>Não muda em nenhum ritmo</h3>
      <ul className="cq-same">{SAME.map((s) => <li key={s}><CqIcon name="lock" size={14} />{s}</li>)}</ul>
      <h3>Limites</h3>
      <div className="cq-rows">
        <Check on={plan.brake !== null} label="Freio da cota" note={plan.brake === null ? 'Volta ao Normal sozinho quando a cota estiver acabando.' : `Passa para Normal quando a cota de 5 horas chegar a ${plan.brake}%.`} onPick={(on) => change({ brake: on ? 80 : null })} />
        {plan.brake !== null && <div className="cq-row is-sub"><span><b>Frear em</b></span><Pick label="Frear em" value={plan.brake} options={BRAKE} onPick={(brake) => change({ brake })} /></div>}
        <Check on={batch} label="Várias tarefas do mesmo card de uma vez" note="O agente pega as tarefas livres do card juntas." onPick={setBatch} />
      </div>
    </>
  )
}
