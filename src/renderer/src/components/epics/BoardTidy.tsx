// The "tidy the Board" card under a Tuca reply (BoardCard in src/shared/types.ts): the tasks an agent
// would close or take off, grouped by why, each with a box the person can untick to keep it. The card
// around it, with Aplicar and Descartar, is Tuca.tsx's.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Agent, BoardAction, BoardItem, BoardCard } from '../../../../shared/types'
import { navigate } from '../../store'
import { Icon } from '../ui'

const GROUPS: { action: BoardAction; title: () => string }[] = [
  { action: 'done', title: () => L('ui.epics.boardTidy.alreadyDone') },
  { action: 'duplicate', title: () => L('ui.epics.boardTidy.repeated') },
  { action: 'drop', title: () => L('ui.epics.boardTidy.noLongerMakeSense') },
  { action: 'reassign', title: () => L('ui.epics.boardTidy.changeWhoDoesIt') }
]

const count = (n: number): string => (n === 1 ? L('ui.epics.boardTidy.n1Task') : L('ui.epics.boardTidy.nTasks', { n }))

// One line, for the receipt and the "apply all" list.
export function boardProposalLabel(p: BoardCard, done: boolean): string {
  const n = done ? p.items.length - (p.skipped?.length ?? 0) - (p.missed?.length ?? 0) : p.items.length
  return done ? L('ui.epics.boardTidy.iTidiedTheBoardCount', { count: count(n) }) : L('ui.epics.boardTidy.tidyTheBoardCount', { count: count(n) })
}

export const boardProposalHead = (p: BoardCard): ReactNode => (
  <>
    <span className="proposal-icon">
      <Icon name="doc" size={18} />
    </span>
    <div className="grow">
      <strong>{L('ui.epics.boardTidy.tidyTheBoard')}</strong>
      <span className="muted small">{L('ui.epics.boardTidy.countToSortOut', { count: count(p.items.length) })}</span>
    </div>
  </>
)

export const boardProposalDone = (): ReactNode => (
  <button className="link" onClick={() => navigate({ kind: 'board' })}>
    {L('ui.epics.boardTidy.seeOnTheBoard')}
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
        {it.action === 'duplicate' && it.keepTitle && <span className="small">{L('ui.epics.boardTidy.staysKeeptitle', { keepTitle: it.keepTitle })}</span>}
        {it.action === 'reassign' && to && (
          <span className="small">
            {locked && !kept ? L('ui.epics.boardTidy.wentFromNoOneToTo', { who, hasWho: who != null, to }) : L('ui.epics.boardTidy.fromNoOneToTo', { who, hasWho: who != null, to })}
          </span>
        )}
        {kept && <span className="muted small">{it.action === 'reassign' ? L('ui.epics.boardTidy.stayedAsItWas') : L('ui.epics.boardTidy.stayedOnTheBoard')}</span>}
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
      {!locked && <p className="hint">{skip.length === p.items.length ? L('ui.epics.boardTidy.tickAtLeastOneTaskToApply') : L('ui.epics.boardTidy.untickWhatShouldStayAsIt')}</p>}
      {p.state === 'applied' && !!p.missed?.length && <p className="hint">{L('ui.epics.boardTidy.countChangedOnTheBoardBefore', { count: count(p.missed.length) })}</p>}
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
