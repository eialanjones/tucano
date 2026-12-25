// The board's hours and pace: when the team works, what each pace does, and who is in it. Nothing changes until saved.
import { useState, type ReactNode } from 'react'
import { clashes, weekMinutes, type BoardPlan } from '../../../../../shared/board-hours'
import { toast, updateSettings, useStore } from '../../../store'
import { Modal } from '../../Modal'
import { CqIcon } from '../ui'
import type { CardsData } from '../useCards'
import { PacePeople, type Crew } from './PacePeople'
import { PaceRules } from './PaceRules'
import { PaceWeek } from './PaceWeek'
import { savePlan, setBase, type PaceNow } from './usePace'
import { NAMES, span } from './words'

type Part = 'when' | 'pace' | 'who'
const PARTS: [Part, string][] = [['when', 'Horário'], ['pace', 'Ritmo'], ['who', 'Quem participa']]

export function PaceDialog({ p, data, onClose }: { p: PaceNow; data: CardsData; onClose: () => void }): ReactNode {
  const settings = useStore((s) => s.settings)
  const batchNow = settings.boardBatch !== false
  const first: { plan: BoardPlan; base: 'normal' | 'fast'; crew: Crew; batch: boolean } = {
    plan: p.plan,
    base: p.base === 'normal' ? 'normal' : 'fast',
    crew: { gets: settings.rhythmAgents ?? [], checks: settings.rhythmReviewer ?? null, shares: settings.rhythmSiteReviewer ?? null },
    batch: batchNow
  }
  const [was] = useState(first)
  const [now, setNow] = useState(first)
  const [part, setPart] = useState<Part>('when')
  const { plan } = now
  const change = (patch: Partial<BoardPlan>): void => setNow((n) => ({ ...n, plan: { ...n.plan, ...patch } }))
  const wrong = plan.mode === 'week' ? clashes(plan.week) : new Set<number>()
  const total = weekMinutes(plan.week)
  const fast = weekMinutes(plan.week, 'fast')
  const problem = wrong.size ? 'Dois períodos se cruzam. Ajuste para salvar.' : plan.mode === 'week' && !total ? 'Marque pelo menos um período.' : !now.crew.gets.length ? 'Escolha pelo menos um agente.' : ''
  const dirty = JSON.stringify(now) !== JSON.stringify(was)
  const sum = plan.mode === 'always' ? `${NAMES[now.base]}, a qualquer hora` : `${span(total)} por semana${fast && fast < total ? `, ${span(fast)} em Acelerado` : fast ? ', em Acelerado' : ', em Normal'}`
  const save = (): void => {
    savePlan(plan)
    if (p.base !== 'stop' && now.base !== p.base) setBase(now.base)
    updateSettings({ rhythmAgents: now.crew.gets, rhythmReviewer: now.crew.checks, rhythmSiteReviewer: now.crew.shares, boardBatch: now.batch })
    toast(p.base === 'stop' ? 'Salvo. O quadro continua parado até você escolher um ritmo.' : 'Pronto. O quadro já segue o novo ritmo.')
    onClose()
  }
  return (
    <Modal usage="board_card_ask" title="Horário e ritmo do quadro" variant="form" onClose={onClose} className="cq-pace-dlg">
      <div className="cq cq-pd">
        <header className="cq-pd-h">
          <h2>Horário e ritmo</h2>
          <button type="button" className="cq-icon" aria-label="Fechar" onClick={onClose}><CqIcon name="x" /></button>
        </header>
        <nav className="cq-tabs" aria-label="Partes">
          {PARTS.map(([id, name]) => <button key={id} type="button" aria-current={part === id ? 'page' : undefined} onClick={() => setPart(id)}>{name}</button>)}
        </nav>
        <div className="cq-pd-b" key={part}>
          {part === 'when' ? (
            <PaceWeek plan={plan} base={now.base} wrong={wrong} at={p.at} change={change} setBase={(base) => setNow((n) => ({ ...n, base }))} />
          ) : part === 'pace' ? (
            <PaceRules plan={plan} batch={now.batch} agents={now.crew.gets.length} change={change} setBatch={(batch) => setNow((n) => ({ ...n, batch }))} />
          ) : (
            <PacePeople plan={plan} data={data} crew={now.crew} change={change} setCrew={(crew) => setNow((n) => ({ ...n, crew }))} />
          )}
        </div>
        <footer className="cq-pd-f">
          <p className={problem ? 'is-warn' : ''} role="status">{problem || sum}</p>
          <span className="cq-gap" />
          <button type="button" className="cq-btn is-ghost" onClick={onClose}>Cancelar</button>
          <button type="button" className="cq-btn is-ink" disabled={!!problem || !dirty} onClick={save}>Salvar</button>
        </footer>
      </div>
    </Modal>
  )
}
