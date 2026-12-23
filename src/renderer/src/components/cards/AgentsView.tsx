// "Com os agentes": the work in the conversations that has no task behind it. What waits on the person comes
// first and is answered right there; the rest is a quiet list.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { liveStep, type BoardCard } from '../../board'
import { navigate, useStore } from '../../store'
import { DelegationActions } from '../DelegationActions'
import type { AgentWait } from './agentsWork'
import { AskBody, seeConversation } from './AskBody'
import { CqIcon, Face } from './ui'
import type { ViewProps } from './viewProps'

const SHOWN = 6

function Wait({ item, open, onToggle, data }: { item: AgentWait; open: boolean; onToggle: () => void; data: ViewProps['data'] }): ReactNode {
  const { card, approval, question } = item
  const agentId = card?.agentId ?? approval?.agentId ?? question?.agentId
  const agent = agentId ? data.first(agentId) : ''
  const title = card?.title ?? question?.text ?? approval?.why ?? ''
  const why = card?.column === 'stuck' ? (card.state === 'paused' ? L('ui.cards.paused') : L('ui.cards.stoppedWithError')) : approval ? L('ui.cards.asksApproval') : L('ui.cards.askedSomething')
  const stuck = card?.column === 'stuck'
  return (
    <li className={`cq-ag-w ${open ? 'is-open' : ''}`}>
      <button className="cq-ag-r" aria-expanded={open} onClick={onToggle}>
        <Face id={agentId} data={data} size={32} />
        <span className="cq-sub-t"><b>{title}</b><small className="is-warn">{agent ? `${agent} · ${why}` : why}</small></span>
        <CqIcon name="chev" />
      </button>
      {/* A request still out can be cancelled here, as on the board. Beside the row, never inside its button. */}
      {card?.delegation?.state === 'open' && <div className="bd cq-bd"><DelegationActions delegation={card.delegation} board /></div>}
      {open && (
        <div className="cq-ag-b">
          <AskBody {...(card ? { card } : {})} {...(approval ? { approval } : {})} {...(question ? { question } : {})} stuck={stuck} data={data} />
          {card && (approval || question || stuck) && <button className="cq-link" onClick={() => seeConversation(card)}>{L('ui.cards.seeConversation')}</button>}
          {!card && question?.conversationId && <button className="cq-link" onClick={() => navigate({ kind: 'conversation', id: question.conversationId!, message: question.id })}>{L('ui.cards.seeConversation')}</button>}
        </div>
      )}
    </li>
  )
}

function Rows({ title, list, data, line }: { title: string; list: BoardCard[]; data: ViewProps['data']; line: (c: BoardCard) => string }): ReactNode {
  const [all, setAll] = useState(false)
  if (!list.length) return null
  return (
    <section className="cq-grp">
      <h4>{title}<span>{list.length}</span></h4>
      <ul className="cq-list">
        {(all ? list : list.slice(0, SHOWN)).map((c) => (
          <li key={c.id}>
            <button className="cq-ag-r" onClick={() => seeConversation(c)}>
              <Face id={c.agentId} data={data} size={32} busy={c.column === 'doing' && c.state === 'working'} />
              <span className="cq-sub-t"><b>{c.title}</b><small>{line(c)}</small></span>
              <CqIcon name="chev" />
            </button>
            {c.delegation?.state === 'open' && <div className="bd cq-bd"><DelegationActions delegation={c.delegation} board /></div>}
          </li>
        ))}
      </ul>
      {!all && list.length > SHOWN && <button className="cq-link" onClick={() => setAll(true)}>{L('ui.cards.seeMore', { n: list.length - SHOWN })}</button>}
    </section>
  )
}

export function AgentsView({ data }: ViewProps): ReactNode {
  const { waiting, doing, done } = data.work
  const loaded = useStore((s) => s.ready)
  const [picked, setPicked] = useState<string | null>(null)
  // The first one is open: the answer is one look away. Answering it opens the next.
  const openKey = picked === '' ? '' : waiting.some((w) => w.key === picked) ? picked : (waiting[0]?.key ?? '')
  if (!loaded)
    return <div className="cq-ag"><div className="cq-skel-list" aria-busy="true" aria-label={L('ui.cards.loading')}><i /><i /><i /></div></div>
  if (!waiting.length && !doing.length && !done.length)
    return (
      <div className="cq-none-found">
        <h2>{L('ui.cards.noAgentWork')}</h2>
        <p className="cq-hint">{L('ui.cards.agentWorkHint')}</p>
      </div>
    )
  const who = (c: BoardCard): string => data.first(c.agentId)
  return (
    <div className="cq-ag">
      {waiting.length > 0 ? (
        <section className="cq-grp">
          <h4>{L('ui.cards.waitsForYouGroup')}<span>{waiting.length}</span></h4>
          <ul className="cq-ag-list">
            {waiting.map((w) => <Wait key={w.key} item={w} open={w.key === openKey} onToggle={() => setPicked(w.key === openKey ? '' : w.key)} data={data} />)}
          </ul>
        </section>
      ) : (
        <p className="cq-empty">{L('ui.cards.nothingWaitsFromAgents')}</p>
      )}
      <Rows title={L('ui.cards.workingNow')} list={doing} data={data} line={(c) => `${who(c)} · ${liveStep(c) ?? (c.waitingOn ? L('ui.cards.waitingForName', { name: c.waitingOn }) : L('ui.cards.waiting'))}`} />
      <Rows title={L('ui.cards.finishedToday')} list={done} data={data} line={who} />
    </div>
  )
}
