// The "tidy the Board" card under a Tuca reply (BoardCard in src/shared/types.ts): the tasks an agent
// would close or take off, grouped by why, each with a box the person can untick to keep it. The card
// around it, with Aplicar and Descartar, is Tuca.tsx's.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Agent, BoardAction, BoardItem, BoardCard } from '../../../../shared/types'
import { navigate } from '../../store'
import { Icon } from '../ui'

const GROUPS: { action: BoardAction; title: () => string }[] = [
  { action: 'done', title: () => L('Já feitas', 'Already done') },
  { action: 'duplicate', title: () => L('Repetidas', 'Repeated') },
  { action: 'drop', title: () => L('Sem sentido', 'No longer make sense') },
  { action: 'reassign', title: () => L('Trocar quem faz', 'Change who does it') }
]

const count = (n: number): string => (n === 1 ? L('1 tarefa', '1 task') : L(`${n} tarefas`, `${n} tasks`))

// One line, for the receipt and the "apply all" list.
export function boardProposalLabel(p: BoardCard, done: boolean): string {
  const n = done ? p.items.length - (p.skipped?.length ?? 0) - (p.missed?.length ?? 0) : p.items.length
  return done ? L(`Arrumei o Quadro: ${count(n)}`, `I tidied the Board: ${count(n)}`) : L(`Arrumar o Quadro: ${count(n)}`, `Tidy the Board: ${count(n)}`)
}

export const boardProposalHead = (p: BoardCard): ReactNode => (
  <>
    <span className="proposal-icon">
      <Icon name="doc" size={18} />
    </span>
    <div className="grow">
      <strong>{L('Arrumar o Quadro', 'Tidy the Board')}</strong>
      <span className="muted small">{L(`${count(p.items.length)} para arrumar`, `${count(p.items.length)} to sort out`)}</span>
    </div>
  </>
)

export const boardProposalDone = (): ReactNode => (
  <button className="link" onClick={() => navigate({ kind: 'board' })}>
    {L('Ver no Quadro', 'See on the board')}
  </button>
)

function Row({ it, kept, locked, checked, toggle, agentOf }: { it: BoardItem; kept: boolean; locked: boolean; checked: boolean; toggle: () => void; agentOf: (id: string) => Agent | undefined }): ReactNode {
  const proof = it.proof?.trim()
  const who = it.agentId ? agentOf(it.agentId)?.name : undefined
  const to = it.toAgentId ? (agentOf(it.toAgentId)?.name ?? it.toAgentName) : undefined
  return (
    <label className={`bt-item ${kept ? 'is-kept' : ''}`}>
      <input type="checkbox" checked={checked} disabled={locked} onChange={toggle} />
      <span className="bt-text">
        <b>{it.title}</b>
        <span className="muted small">{it.why}</span>
        {proof && (/^https?:\/\//i.test(proof) ? (
          <a className="small" href={proof} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            {proof}
          </a>
        ) : (
          <span className="muted small">{proof}</span>
        ))}
        {it.action === 'duplicate' && it.keepTitle && <span className="small">{L(`fica: ${it.keepTitle}`, `stays: ${it.keepTitle}`)}</span>}
        {it.action === 'reassign' && to && (
          <span className="small">
            {locked && !kept ? L(`passou de ${who ?? 'ninguém'} para ${to}`, `went from ${who ?? 'no one'} to ${to}`) : L(`de ${who ?? 'ninguém'} para ${to}`, `from ${who ?? 'no one'} to ${to}`)}
          </span>
        )}
        {kept && <span className="muted small">{it.action === 'reassign' ? L('ficou como estava', 'stayed as it was') : L('ficou no Quadro', 'stayed on the Board')}</span>}
      </span>
      {who && it.action !== 'reassign' && <span className="bt-tag muted small">{who}</span>}
    </label>
  )
}

export function BoardTidyBody({ p, skip, setSkip, agentOf }: { p: BoardCard; skip: string[]; setSkip: (s: string[]) => void; agentOf: (id: string) => Agent | undefined }): ReactNode {
  const locked = !!p.state
  const left = new Set([...(p.skipped ?? []), ...(p.missed ?? [])])
  const flip = (id: string): void => setSkip(skip.includes(id) ? skip.filter((x) => x !== id) : [...skip, id])
  return (
    <div className="bt">
      {!locked && <p className="hint">{skip.length === p.items.length ? L('Marque ao menos uma tarefa para aplicar.', 'Tick at least one task to apply.') : L('Desmarque o que deve ficar como está.', 'Untick what should stay as it is.')}</p>}
      {p.state === 'applied' && !!p.missed?.length && <p className="hint">{L(`${count(p.missed.length)} mudou no Quadro antes de você aplicar e ficou como estava.`, `${count(p.missed.length)} changed on the Board before you applied and stayed as it was.`)}</p>}
      {GROUPS.map(({ action, title }) => {
        const items = p.items.filter((i) => i.action === action)
        if (!items.length) return null
        return (
          <div key={action} className="bt-group">
            <div className="bt-title">{title()}</div>
            {items.map((it) => {
              // Dismissed or undone: nothing happened, so nothing shows as ticked.
              const kept = p.state === 'applied' ? left.has(it.taskId) : locked
              return <Row key={it.taskId} it={it} kept={kept} locked={locked} checked={locked ? !kept : !skip.includes(it.taskId)} toggle={() => flip(it.taskId)} agentOf={agentOf} />
            })}
          </div>
        )
      })}
    </div>
  )
}
