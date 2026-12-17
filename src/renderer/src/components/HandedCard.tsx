import { memo, useMemo, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { L } from '../../../shared/lang'
import type { Delegation } from '../../../shared/types'
import { agentById, navigate, openThread, repliesOf, useStore } from '../store'
import { safeUrl } from '../links'
import { Icon, ago } from './ui'
import { Face, clock, freshReplies } from './RequestRows'
import { DelegationActions } from './DelegationActions'

// Where a request was asked from (under the reply that handed it on, or under a person's message): the same folded card
// the one asked reads where it came in (RequestRow), so both sides of a request look alike. Folded: who asked whom, how
// it stands, the start of what was asked. Open: the whole of it and the way to the thread where it is worked on.

const LEAD = /^@\S+?, (um pedido|a request):\s*/
const DONE_WHEN = /\n\n\*\*(Pronto quando|Done when):\*\* [^\n]*/
const DUE = /\n\n\*\*(Prazo|By):\*\* [^\n]*\s*$/
const flat = (s: string): string => s.replace(/^\s*[-*•]\s+/gm, '').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()

export type HandedState = { tone: string; text: string } | null

// `state`: how it stands, as the line used to say it (HandedChip). `where`: the channel it is worked in, when not a DM.
export const HandedCard = memo(function HandedCard({ d, state, where }: { d: Delegation; state: HandedState; where?: string }): ReactNode {
  const asker = useStore((s) => agentById(s, d.from))
  const asked = useStore((s) => agentById(s, d.to))
  const root = d.threadId ?? d.rootId
  const replies = useStore((s) => repliesOf(s, d.conversationId, root))
  const you = useStore((s) => s.you)
  const threadOpen = useStore((s) => s.panel?.kind === 'thread' && s.panel.id === root)
  const seen = useStore((s) => s.threadSeen[root] ?? 0)
  const [open, setOpen] = useState(false)

  const body = useMemo(() => {
    const clean = d.text.replace(LEAD, '').replace(DONE_WHEN, '')
    const text = (d.dueAt ? clean.replace(DUE, '') : clean).trim()
    return text || d.text
  }, [d.text, d.dueAt])
  const done = replies.filter((m) => m.author.kind !== 'system' && m.run?.status !== 'working')
  const fresh = threadOpen ? 0 : freshReplies(done, you, seen)
  const askerName = asker?.name ?? L('ui.requestRows.agent')
  const askedName = asked?.name ?? L('ui.requestRows.agent')
  // Still going: its deadline, when it has one; ended: how long ago.
  const when = d.state !== 'open' ? ago(d.endedAt ?? d.createdAt) : d.dueAt ? L('ui.requestRows.dueClock', { clock: clock(d.dueAt) }) : ago(d.createdAt)
  const follow = (): void => {
    navigate({ kind: 'conversation', id: d.conversationId, message: root })
    openThread(root)
  }
  const doneWhen = d.done?.trim()

  return (
    <div className={`request-row handed-card ${open ? 'is-open' : ''}`} data-id={d.id}>
      <button className="request-row__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="request-row__faces" aria-hidden="true">
          <Face agent={asker} size={20} />
          <span className="request-row__arrow">
            <Icon name="chevron" size={11} />
          </span>
          <Face agent={asked} size={20} />
        </span>
        <span className="request-row__main">
          <span className="request-row__who">
            <b>{L('ui.requestRows.askernameAskedAskedname', { askerName, askedName })}</b>
            {where && <span className="msg__time">#{where}</span>}
            {state && (
              <span className={`request-note__state ${state.tone}`}>
                <i />
                {state.text}
              </span>
            )}
          </span>
          <span className="request-row__sum">{flat(body)}</span>
        </span>
        <span className="request-row__side">
          {fresh > 0 && <span className="request-row__new">{fresh === 1 ? L('ui.requestRows.n1New') : L('ui.requestRows.freshNew', { fresh })}</span>}
          <span className="request-row__when">{when}</span>
          <span className="request-row__chev" aria-hidden="true">
            <Icon name="chevron" size={14} />
          </span>
        </span>
      </button>
      <DelegationActions delegation={d} />
      {open && (
        <div className="request-row__body">
          <div className="request-row__text md">
            <Markdown urlTransform={safeUrl} remarkPlugins={[remarkGfm]}>
              {doneWhen ? `${body}\n\n**${L('ui.handedCard.doneWhen')}** ${doneWhen}` : body}
            </Markdown>
          </div>
          <div className="request-row__acts">
            <button className="btn btn--primary btn--sm" onClick={follow}>
              {d.state === 'open' ? L('ui.conversation.followAlong2') : L('ui.conversation.seeTheConversation')}
            </button>
            <span className="request-row__hint">{L('ui.handedCard.askedAt', { clock: clock(d.createdAt) })}</span>
          </div>
        </div>
      )}
    </div>
  )
})
