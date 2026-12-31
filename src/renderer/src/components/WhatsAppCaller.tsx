// One caller allowed to ask by voice (WhatsAppCalls.tsx): how far they reach and, for someone of the team, which
// person of this Tucano they are.
import { useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { CallLookup } from '../../../shared/calls'
import type { WhatsAppChat } from '../../../shared/whatsapp'
import { useStore } from '../store'
import { confirmDialog } from './Dialogs'
import { Select } from './Select'
import { Icon } from './ui'
import { ChatWho, phoneText } from './WhatsAppParts'

export type Reach = 'own' | 'change' | 'all'

interface Props {
  l: CallLookup
  chat: WhatsAppChat | undefined
  name: string
  unanswered: boolean
  onReach: (reach: Reach) => void
  onPerson: (personId: string) => void // '': nobody
  onRemove: () => void
}

export function Caller({ l, chat, name, unanswered, onReach, onPerson, onRemove }: Props): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.people.find((p) => p.id === s.you))
  // The core holds the same line: the owner links anyone, another admin only themselves.
  const offered = people.filter((p) => p.id === l.personId || p.id === you?.id || you?.role === 'owner')
  const linked = offered.find((p) => p.id === l.personId)?.id ?? ''
  const [asked, setAsked] = useState(0) // the field goes back to what is kept when the person says no
  const link = async (personId: string): Promise<void> => {
    const person = people.find((p) => p.id === personId)
    if (personId === linked) return
    const ok = !person || (await confirmDialog({ title: L('ui.calls.personConfirmTitle', { name, person: person.name }), body: L('ui.calls.personConfirmBody', { name, person: person.name }), confirm: L('ui.calls.lookupsConfirm') }))
    if (ok) onPerson(personId)
    else setAsked((n) => n + 1)
  }
  return (
    <li className="wa-chat">
      <div className="wa-chat__who">
        <ChatWho chat={chat} />
        <div className="grow">
          <strong className="wa-chat__name">{name}</strong>
          {chat?.phone && <div className="muted small">{phoneText(chat.phone)}</div>}
          {l.own && <div className="muted small">{L('ui.calls.lookupsOwnHint')}</div>}
          {unanswered && <div className="small wa-calls__nobody">{L('ui.calls.lookupsNotAnswered')}</div>}
        </div>
      </div>
      <div className="wa-chat__ctl">
        <div className="wa-select">
          <Select
            aria-label={L('ui.calls.lookupsWhat', { name })}
            value={!l.own ? 'all' : l.change ? 'change' : 'own'}
            onChange={(v) => onReach(v as Reach)}
            options={[{ value: 'own', label: L('ui.calls.lookupsOwn') }, { value: 'change', label: L('ui.calls.lookupsChange') }, { value: 'all', label: L('ui.calls.lookupsAll') }]}
          />
        </div>
        {!l.own && (
          <div className="wa-calls__answerer">
            <span className="muted small">{L('ui.calls.person')}</span>
            <div className="wa-select">
              <Select
                key={asked}
                aria-label={L('ui.calls.personOf', { name })}
                value={linked}
                onChange={(v) => void link(v ?? '')}
                options={[{ value: '', label: L('ui.calls.personNone') }, ...offered.map((p) => ({ value: p.id, label: p.name }))]}
              />
            </div>
          </div>
        )}
        <button type="button" className="icon-btn icon-btn--sm" title={L('ui.calls.lookupsRemove', { name })} aria-label={L('ui.calls.lookupsRemove', { name })} onClick={onRemove}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </li>
  )
}
