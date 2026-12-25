// "Precisa de você · N": what waits on this person, in the order the core ranked it. Each row has one
// button that goes where the thing is, an "OK" that only takes the notice off, and a quiet link to why it reached them.
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { DECISION_TYPES, NEEDS_ANSWER, typeLabel, type AttentionItem, type NoticeType } from '../../../../shared/attention'
import { call } from '../../rpc'
import { agentById, getState, isLeve, navigate, toast, useStore } from '../../store'
import { AgentAvatar, ago, Icon } from '../ui'
import { NoticeWhy } from './NoticeWhy'

const TAG = (t: NoticeType): { label: string; tone: string } => {
  switch (t) {
    case 'approval_risk': return { label: L('ui.attention.needsYou.riskyApproval'), tone: 'risk' }
    case 'approval': return { label: L('ui.attention.needsYou.approval'), tone: 'ask' }
    case 'question': return { label: L('ui.attention.needsYou.question'), tone: 'ask' }
    case 'delivery_for_me': return { label: L('ui.attention.needsYou.delivery'), tone: 'ok' }
    case 'review_for_me': return { label: L('ui.attention.needsYou.toApprove'), tone: 'ok' }
    case 'task_suggested': return { label: L('ui.attention.needsYou.suggestion'), tone: 'ok' }
    case 'raised_hand': return { label: L('ui.attention.needsYou.calledYou'), tone: 'warn' }
    case 'task_waiting': return { label: L('ui.attention.needsYou.stuckTask'), tone: 'warn' }
    case 'task_for_me': return { label: L('ui.attention.needsYou.taskForYou'), tone: 'ask' }
    case 'failed': return { label: L('ui.attention.needsYou.wentWrong'), tone: 'risk' }
    case 'goal_alert': return { label: L('ui.attention.needsYou.goal'), tone: 'warn' }
    case 'account_limit': return { label: L('ui.attention.needsYou.limit'), tone: 'warn' }
    default: return { label: typeLabel(t), tone: 'ask' }
  }
}

const BUTTON = (t: NoticeType): string => {
  switch (t) {
    case 'question': return L('ui.attention.needsYou.answer')
    case 'delivery_for_me': return L('ui.attention.needsYou.check')
    case 'task_suggested': return L('ui.attention.needsYou.accept')
    case 'task_for_me': return L('ui.attention.needsYou.openTheTask')
    case 'approval_risk':
    case 'approval': return L('ui.attention.needsYou.see')
    default: return L('ui.attention.needsYou.open')
  }
}

// The kind prefixes a key may start with (`approval:<id>`, `delivery:<task>:<when>`...). Only these come off.
const KIND_PREFIX = /^(approval|question|doc|skill|delivery|suggest|stuck):/
const bare = (id: string): string => id.replace(KIND_PREFIX, '')
// The ids a row may carry: its own and its ref, each with its kind prefix taken off.
const idsOf = (item: AttentionItem): string[] => [item.id, item.ref, bare(item.id), bare(item.ref)]
// The task a row is about, read from its key: `delivery:<task>:<when>`, `suggest:<task>`, `task_for_me:<task>:<when>`,
// `wait:<task>:...`, `cant:<task>:<when>`, `left:<task>:<when>`, `stuck:<agent>:<task>`. (Its ref is a bare id, not a key.)
const TASK_KEY = /^(?:delivery|suggest|task_for_me|wait|cant|left):([^:]+)|^stuck:[^:]*:([^:]+)/
const taskOf = (item: AttentionItem): string | undefined => {
  const m = TASK_KEY.exec(item.id)
  return (m?.[1] ?? m?.[2]) || undefined
}
// The kinds that may leave the list when opened (the core says which rows really do: noticeSeen).
const LOOK_KINDS: readonly NoticeType[] = ['account_limit', 'goal_alert', 'task_waiting', 'failed']

// About a task that stays on the board when the notice goes: the toast says so.
const ON_BOARD: readonly NoticeType[] = ['delivery_for_me', 'task_for_me', 'task_waiting']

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
    case 'task_for_me': {
      const id = taskOf(item)
      return navigate(id ? { kind: 'board', task: id } : { kind: 'board' })
    }
    case 'review_for_me':
      return navigate({ kind: 'skills' })
    case 'account_limit':
      return navigate({ kind: 'usage' })
    case 'goal_alert':
      return navigate({ kind: 'board' })
    default: {
      // A stuck wait: the choice (one more day, or back to To do) is on the task's card.
      const stuckTask = /^wait:[^:]+:stuck:/.test(item.id) ? taskOf(item) : undefined
      if (stuckTask) return navigate({ kind: 'board', task: stuckTask })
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
  const heading = (skipCards && !all?.some(listedAsCards) ? undefined : title) ?? L('ui.attention.needsYou.needsYou')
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
          toast(L('ui.attention.needsYou.taskAcceptedItIsOnYourList'))
        },
        () => toast(L('ui.attention.needsYou.iCouldntAcceptItItMayAlready'))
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
          toast(L('ui.attention.needsYou.suggestionDismissed'))
        },
        () => toast(L('ui.attention.needsYou.iCouldntDismissItTryAgain'))
      )
      .finally(() => setBusy(null))
  }
  const back = (keys: string[]): void => setGone((g) => new Set([...g].filter((id) => !keys.includes(id))))
  // What left the list, with "Desfazer" on the toast.
  const offerUndo = (keys: string[], text: string): void =>
    toast(text, {
      label: L('ui.attention.needsYou.undo'),
      run: () => {
        call('restoreDismissed', { keys }).then(
          () => back(keys),
          () => toast(L('ui.attention.needsYou.iCouldntBringThemBack'))
        )
      }
    })
  // "OK": seen, and only the notice goes. A delivery or a task it was about stays on the board.
  const ok = (n: AttentionItem): void => {
    if (busy) return
    setBusy(n.id)
    // Gone before the answer: the new list may come first, and hiding the row after it would also hide the item if it is asked again.
    setGone((g) => new Set(g).add(n.id))
    call('dismissNeed', { key: n.id })
      .then(
        (took) => {
          // false: it was already handled somewhere else, so there is nothing to undo.
          if (took) offerUndo([n.id], L(ON_BOARD.includes(n.type) ? 'ui.attention.needsYou.dismissedStaysOnBoard' : 'ui.attention.needsYou.dismissedOne'))
        },
        () => {
          back([n.id])
          toast(L('ui.attention.needsYou.iCouldntDismissItTryAgain'))
        }
      )
      .finally(() => setBusy(null))
  }
  // What has nothing to do but look (a limit, a goal, a wait...): opening it takes it off the list, until
  // it comes back. The core decides which rows those are; the row only leaves here once it took it.
  const go = (n: AttentionItem): void => {
    if (LOOK_KINDS.includes(n.type)) {
      call('noticeSeen', { key: n.id }).then(
        (took) => {
          if (took) setGone((g) => new Set(g).add(n.id))
        },
        () => {}
      )
    }
    open(n)
  }
  // "Dispensar o que não é decisão": what only asks to look leaves at once, with "Desfazer" on the toast.
  const lookOnly = needs.filter((n) => !DECISION_TYPES.includes(n.type) && n.type !== 'task_for_me' && !/^wait:[^:]+:stuck:/.test(n.id)).length
  const dismissAll = (): void => {
    if (busy) return
    setBusy('all')
    call('dismissNonDecisions')
      .then(
        (keys) => {
          if (keys.length === 0) return
          setGone((g) => new Set([...g, ...keys]))
          offerUndo(keys, L('ui.attention.needsYou.nDismissed', { n: keys.length }))
        },
        () => toast(L('ui.attention.needsYou.iCouldntDismissItTryAgain'))
      )
      .finally(() => setBusy(null))
  }
  const shown = more ? needs : needs.slice(0, FIRST)
  return (
    <section className="att-needs" aria-label={heading}>
      <div className="att-needs__head">
        <div className="att-needs__title">
          <h2>{needs.length > 0 ? `${heading} · ${needs.length}` : heading}</h2>
          {lookOnly > 0 && (
            <button className="btn btn--sm" disabled={busy === 'all'} onClick={dismissAll}>
              {busy === 'all' ? L('ui.attention.needsYou.dismissing') : L('ui.attention.needsYou.dismissLookOnly', { n: lookOnly })}
            </button>
          )}
        </div>
        {lookOnly > 0 && <p className="att-needs__hint">{L('ui.attention.needsYou.dismissHint')}</p>}
        {needs.length > 0 && !skipCards && <p>{L('ui.attention.needsYou.mostUrgentFirst')}</p>}
      </div>
      {needs.length === 0 ? (
        <p className="att-needs__empty">{L('ui.attention.needsYou.nothingWaitingForYou')}</p>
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
                    {L('ui.attention.needsYou.whyDidIGetThis')}
                  </button>
                )}
              </div>
              <div className="att-need__acts">
                {n.type === 'task_suggested' && (
                  <button className="btn btn--sm" disabled={busy === n.id} onClick={() => notNow(n)}>
                    {L('ui.attention.needsYou.notNow')}
                  </button>
                )}
                {!NEEDS_ANSWER.includes(n.type) && (
                  <button className="btn btn--sm" title={L('ui.attention.needsYou.okTitle')} disabled={busy === n.id} onClick={() => ok(n)}>
                    {L('ui.attention.needsYou.ok')}
                  </button>
                )}
                <button className="btn btn--sm btn--primary" disabled={busy === n.id} onClick={() => (n.type === 'task_suggested' ? accept(n) : go(n))}>
                  {BUTTON(n.type)}
                </button>
              </div>
            </div>
          )
        })
      )}
      {needs.length > FIRST && !more && (
        <button className="link" onClick={() => setMore(true)}>
          {L('ui.attention.needsYou.showMore')}
        </button>
      )}
      {why && <NoticeWhy id={why} onClose={() => setWhy(null)} />}
    </section>
  )
}
