// The card of request_webhook (src/core/webhook-tools.ts): a colleague asks to be woken by an outside service. All of
// what will run is here in plain words, before the yes. The address and the password are never on it.
import type { ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Approval } from '../../../shared/types'
import { agentById, isLeve, navigate, personById, useStore } from '../store'
import { Icon } from './ui'

const arg = (approval: Approval, key: string): string => (typeof approval.args[key] === 'string' ? (approval.args[key] as string) : '')

export function WebhookBody({ approval }: { approval: Approval }): ReactNode {
  const name = useStore((s) => agentById(s, approval.agentId)?.name ?? L('ui.conversation.agent'))
  const you = useStore((s) => s.you)
  const asker = useStore((s) => personById(s, approval.requestedBy)?.name ?? L('ui.conversation.whoeverAsked'))
  // It answers in the DM of whoever asked when there is no conversa, or it is a DM, or it isn't visible here and isn't a channel (#).
  const dm = useStore((s) => {
    const id = arg(approval, 'conversa')
    const c = id ? s.conversations.find((x) => x.id === id) : undefined
    return !id || c?.kind === 'dm' || (!c && !arg(approval, 'onde').startsWith('#'))
  })
  // In the DM of whoever asked, and it is me reading: "your conversation with …".
  const mine = dm && approval.requestedBy === you
  return (
    <div className="approval__alert">
      <p className="approval__lead">{L('ui.webhookApproval.aCallFromOutsideWillWake', { name })}</p>
      {approval.why && <p className="approval__why">{approval.why}</p>}
      <dl>
        <div>
          <dt>{L('ui.webhookApproval.whoWillCallAccordingTo', { name })}</dt>
          <dd>{arg(approval, 'quem_vai_chamar')}</dd>
        </div>
        <div>
          <dt>{L('ui.webhookApproval.whatNameDoesWhenCalled', { name })}</dt>
          <dd className="approval__request" tabIndex={0}>
            {arg(approval, 'pedido')}
          </dd>
        </div>
        <div>
          <dt>{L('ui.webhookApproval.whereItAnswers')}</dt>
          <dd>{mine ? L('ui.webhookApproval.yourConversationWith', { name }) : arg(approval, 'onde')}</dd>
        </div>
        <div>
          <dt>{L('ui.webhookApproval.keptInTheVaultOnlyFor', { name })}</dt>
          <dd>
            <code>{arg(approval, 'chave_endereco')}</code> <code>{arg(approval, 'chave_senha')}</code>
          </dd>
        </div>
      </dl>
      <p className="approval__caution">
        <Icon name="lock" size={14} />
        <span>
          {L('ui.webhookApproval.whoeverHasTheAddressAndPassword', { name })}{' '}
          {approval.requestedBy === you
            ? L('ui.webhookApproval.youCanTurnItOffInRoutines')
            : dm
              ? L('ui.webhookApproval.onlyPersonTurnsItOffInRoutines', { person: asker })
              : L('ui.webhookApproval.personOrAnAdminThereTurnsItOff', { person: asker })}
        </span>
      </p>
    </div>
  )
}

// After the yes went through: the routine it made, while it is still there and this person sees it.
export function WebhookRoutineLink({ approval }: { approval: Approval }): ReactNode {
  const id = useStore((s) => s.routines.find((r) => r.agentId === approval.agentId && r.name === arg(approval, 'nome') && r.trigger?.kind === 'webhook')?.id)
  const leve = useStore(isLeve)
  if (approval.state !== 'approved' || approval.result !== 'done' || !id) return null
  return (
    <button className="link approval__open" onClick={() => navigate(leve ? { kind: 'rotina', id } : { kind: 'routines' })}>
      {L('ui.webhookApproval.openTheRoutine')}
    </button>
  )
}
