// "Precisa de você · N": what waits on this person, in the order the core ranked it. Each row has one
// button that goes where the thing is, and a quiet link to why it reached them.
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { typeLabel, type AttentionItem, type NoticeType } from '../../../../shared/attention'
import { call } from '../../rpc'
import { agentById, getState, isLeve, navigate, toast, useStore } from '../../store'
import { AgentAvatar, ago, Icon } from '../ui'
import { NoticeWhy } from './NoticeWhy'

const TAG = (t: NoticeType): { label: string; tone: string } => {
  switch (t) {
    case 'approval_risk': return { label: L('Aprovação de risco', 'Risky approval'), tone: 'risk' }
    case 'approval': return { label: L('Aprovação', 'Approval'), tone: 'ask' }
    case 'question': return { label: L('Pergunta', 'Question'), tone: 'ask' }
    case 'delivery_for_me': return { label: L('Entrega', 'Delivery'), tone: 'ok' }
    case 'review_for_me': return { label: L('Para aprovar', 'To approve'), tone: 'ok' }
    case 'task_suggested': return { label: L('Sugestão', 'Suggestion'), tone: 'ok' }
    case 'raised_hand': return { label: L('Chamou você', 'Called you'), tone: 'warn' }
    case 'task_waiting': return { label: L('Tarefa travada', 'Stuck task'), tone: 'warn' }
    case 'task_for_me': return { label: L('Tarefa para você', 'Task for you'), tone: 'ask' }
    case 'failed': return { label: L('Deu errado', 'Went wrong'), tone: 'risk' }
    case 'goal_alert': return { label: L('Meta', 'Goal'), tone: 'warn' }
    case 'account_limit': return { label: L('Limite', 'Limit'), tone: 'warn' }
    default: return { label: typeLabel(t), tone: 'ask' }
  }
}

const BUTTON = (t: NoticeType): string => {
  switch (t) {
    case 'question': return L('Responder', 'Answer')
    case 'delivery_for_me': return L('Conferir', 'Check')
    case 'task_suggested': return L('Aceitar', 'Accept')
    case 'task_for_me': return L('Abrir a tarefa', 'Open the task')
    case 'approval_risk':
    case 'approval': return L('Ver', 'See')
    default: return L('Abrir', 'Open')
  }
}

// The kind prefixes a key may start with (`approval:<id>`, `delivery:<task>:<when>`...). Only these come off.
const KIND_PREFIX = /^(approval|question|doc|skill|delivery|suggest|stuck):/
const bare = (id: string): string => id.replace(KIND_PREFIX, '')
// The ids a row may carry: its own and its ref, each with its kind prefix taken off.
const idsOf = (item: AttentionItem): string[] => [item.id, item.ref, bare(item.id), bare(item.ref)]
// The task a row is about: `<task>:<when>` for a delivery, `stuck:<kind>:<task>` for a stuck one.
const taskOf = (item: AttentionItem): string | undefined => {
  const parts = item.ref.split(':')
  return parts[0] === 'stuck' ? parts[2] : parts[1]
}

// How many rows show before "Ver mais".
const FIRST = 5

// Goes where the thing is, with the app's own navigation.
function open(item: AttentionItem): void {
  const s = getState()
  const ids = idsOf(item)
  switch (item.type) {
    case 'approval_risk':
    case 'approval': {
      const a = s.approvals.find((x) => ids.includes(x.id))
      if (a && isLeve(s)) return navigate({ kind: 'decide', id: a.id })
      const conversationId = item.conversationId ?? a?.conversationId
      return navigate(conversationId ? { kind: 'conversation', id: conversationId } : { kind: 'approvals' })
    }
    case 'question': {
      const q = s.inbox.questions.find((x) => ids.includes(x.id))
      if (q && isLeve(s)) return navigate({ kind: 'pergunta', id: q.id })
      const conversationId = item.conversationId ?? q?.conversationId
      return navigate(conversationId ? { kind: 'conversation', id: conversationId } : { kind: 'approvals' })
    }
    case 'delivery_for_me': {
      const id = taskOf(item)
      return navigate(id ? { kind: 'board', task: id } : { kind: 'board' })
    }
    case 'task_suggested':
    case 'task_for_me':
      return navigate({ kind: 'board' })
    case 'review_for_me':
      return navigate({ kind: 'skills' })
    case 'account_limit':
      return navigate({ kind: 'usage' })
    case 'goal_alert':
      return navigate({ kind: 'board' })
    default: {
      if (item.conversationId) return navigate({ kind: 'conversation', id: item.conversationId })
      const id = taskOf(item)
      return navigate(item.type === 'failed' && id ? { kind: 'board', task: id } : { kind: 'board' })
    }
  }
}

function Face({ agentId }: { agentId: string | undefined }): ReactNode {
  const agent = useStore((s) => (agentId ? agentById(s, agentId) : undefined))
  if (agent) return <AgentAvatar agent={agent} size={34} />
  return (
    <span className="att-face">
      <Icon name="bell" size={16} />
    </span>
  )
}

// The kinds the Inbox page already shows below as full cards (approvals, questions, documents to approve): its
// list leaves them out, so each waiting thing is seen once.
export const listedAsCards = (n: AttentionItem): boolean => /^(approval|question|doc):/.test(n.id)

// `title`: the heading; `skipCards`: leave out what the page shows as cards itself (and its subtitle).
export function NeedsYou({ hideWhenEmpty, title, skipCards }: { hideWhenEmpty?: boolean; title?: string; skipCards?: boolean }): ReactNode {
  const all = useStore((s) => s.inbox.needs)
  const [gone, setGone] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [why, setWhy] = useState<string | null>(null)
  // A row hidden here is forgotten once the core's list no longer has it, so the same item coming back later shows.
  useEffect(() => {
    setGone((g) => {
      const live = new Set((all ?? []).map((n) => n.id))
      const kept = [...g].filter((id) => live.has(id))
      return kept.length === g.size ? g : new Set(kept)
    })
  }, [all])
  const needs = (skipCards ? all?.filter((n) => !listedAsCards(n)) : all)?.filter((n) => !gone.has(n.id))
  // "Também" only makes sense when the page shows other waiting things above this list.
  const heading = (skipCards && !all?.some(listedAsCards) ? undefined : title) ?? L('Precisa de você', 'Needs you')
  if (!needs || (needs.length === 0 && hideWhenEmpty)) return null
  // Accepting a suggested task happens right here: one call at a time, and the row leaves at once on success.
  const accept = (n: AttentionItem): void => {
    if (busy) return
    const id = taskOf(n)
    if (!id) return navigate({ kind: 'board' })
    setBusy(n.id)
    call('acceptTask', { id })
      .then(
        () => {
          setGone((g) => new Set(g).add(n.id))
          toast(L('Tarefa aceita. Está na sua lista.', 'Task accepted. It is on your list.'))
        },
        () => toast(L('Não consegui aceitar. Ela pode já ter sido resolvida.', "I couldn't accept it. It may already be settled."))
      )
      .finally(() => setBusy(null))
  }
  // "Agora não" on a suggestion takes it off the board, the same as dismissing it there.
  const notNow = (n: AttentionItem): void => {
    const id = taskOf(n)
    if (busy || !id) return
    setBusy(n.id)
    call('removeTask', { id })
      .then(
        () => {
          setGone((g) => new Set(g).add(n.id))
          toast(L('Sugestão dispensada.', 'Suggestion dismissed.'))
        },
        () => toast(L('Não consegui dispensar. Tente de novo.', "I couldn't dismiss it. Try again."))
      )
      .finally(() => setBusy(null))
  }
  // An account limit or a goal alert has nothing to do but look: opening it takes it off the list (until it comes back).
  const go = (n: AttentionItem): void => {
    if (n.type === 'account_limit' || n.type === 'goal_alert') {
      setGone((g) => new Set(g).add(n.id))
      // If the core didn't take it, the row comes back rather than hiding something still open.
      call('noticeSeen', { key: n.id }).catch(() =>
        setGone((g) => {
          const next = new Set(g)
          next.delete(n.id)
          return next
        })
      )
    }
    open(n)
  }
  const shown = more ? needs : needs.slice(0, FIRST)
  return (
    <section className="att-needs" aria-label={heading}>
      <div className="att-needs__head">
        <h2>{needs.length > 0 ? `${heading} · ${needs.length}` : heading}</h2>
        {needs.length > 0 && !skipCards && <p>{L('O mais urgente primeiro.', 'Most urgent first.')}</p>}
      </div>
      {needs.length === 0 ? (
        <p className="att-needs__empty">{L('Nada esperando você.', 'Nothing waiting for you.')}</p>
      ) : (
        shown.map((n) => {
          const tag = TAG(n.type)
          const line = n.why ?? n.detail
          return (
            <div key={n.id} className="att-need">
              <Face agentId={n.agentId} />
              <div className="att-need__text">
                <span className={`att-tag att-tag--${tag.tone}`}>{tag.label}</span>
                <b>{n.title}</b>
                <span className="att-need__line">{[line, ago(n.at)].filter(Boolean).join(' · ')}</span>
                {n.noticeId && (
                  <button className="link att-need__why" onClick={() => setWhy(n.noticeId ?? null)}>
                    {L('Por que recebi isto?', 'Why did I get this?')}
                  </button>
                )}
              </div>
              {n.type === 'task_suggested' && (
                <button className="btn btn--sm" disabled={busy === n.id} onClick={() => notNow(n)}>
                  {L('Agora não', 'Not now')}
                </button>
              )}
              <button className="btn btn--sm btn--primary" disabled={busy === n.id} onClick={() => (n.type === 'task_suggested' ? accept(n) : go(n))}>
                {BUTTON(n.type)}
              </button>
            </div>
          )
        })
      )}
      {needs.length > FIRST && !more && (
        <button className="link" onClick={() => setMore(true)}>
          {L('Ver mais', 'Show more')}
        </button>
      )}
      {why && <NoticeWhy id={why} onClose={() => setWhy(null)} />}
    </section>
  )
}
