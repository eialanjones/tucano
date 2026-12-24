// Who answers what is written in a card's conversation: the button above the field, and the list "@" opens in it.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Agent } from '../../store'
import { CqIcon, Face, Menu, menuFrom, type MenuAt } from './ui'
import type { CardsData } from './useCards'

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// The "@word" being typed right before the caret.
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret))
  return m ? { start: m.index + m[1]!.length, query: m[2]! } : null
}

export const mentionHits = (team: Agent[], query: string): Agent[] => team.filter((a) => fold(a.handle).startsWith(fold(query)) || fold(a.name).startsWith(fold(query)))

export function MentionList({ id, hits, sel, data, onPick }: { id: string; hits: Agent[]; sel: number; data: CardsData; onPick: (a: Agent) => void }): ReactNode {
  return (
    <div className="cq-at" id={id} role="listbox" aria-label={L('ui.cards.whoAnswers')}>
      {hits.map((a, i) => (
        <button
          key={a.id}
          id={`${id}-${i}`}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={i === sel}
          ref={i === sel ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(a)}
        >
          <Face id={a.id} data={data} size={22} />
          <span>
            <b>{a.name}</b>
            {a.role && <small>{a.role}</small>}
          </span>
        </button>
      ))}
    </div>
  )
}

export function WhoAnswers({ agentId, data, onPick }: { agentId: string | undefined; data: CardsData; onPick: (a: Agent) => void }): ReactNode {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  if (!data.team.length) return <p className="cq-who-none">{L('ui.cards.noAgentsToAnswer')}</p>
  const open = (el: Element): void =>
    setMenu(
      menuFrom(
        el,
        L('ui.cards.whoAnswers'),
        data.team.map((a) => ({ key: a.id, label: a.name, ...(a.role ? { note: a.role } : {}), checked: a.id === agentId, icon: <Face id={a.id} data={data} size={24} />, run: () => onPick(a) }))
      )
    )
  return (
    <>
      <button type="button" className={`cq-who ${agentId ? '' : 'is-none'}`} aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => open(e.currentTarget)}>
        <Face id={agentId} data={data} size={20} />
        <span>{agentId ? L('ui.cards.whoAnswersName', { name: data.first(agentId) }) : L('ui.cards.chooseWhoAnswers')}</span>
        <CqIcon name="chev" size={13} />
      </button>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </>
  )
}
