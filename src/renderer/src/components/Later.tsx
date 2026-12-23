// The line shown where something is still on its way (opening-rest.ts), so it never reads as empty or gone.
import type { ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { OpeningPart } from '../../../shared/rpc'
import { loadPart, type LaterStatus } from '../opening-rest'
import { useStore } from '../store'

export function Waiting({ status, text, retry, className = 'muted small' }: { status: LaterStatus | undefined; text: string; retry: () => void; className?: string }): ReactNode {
  if (!status) return null
  return (
    <p className={className} role="status">
      {status === 'failed' ? (
        <>
          {L('ui.later.couldNotLoad')}{' '}
          <button className="link" onClick={retry}>
            {L('ui.conversation.tryAgain')}
          </button>
        </>
      ) : (
        text
      )}
    </p>
  )
}

export function Later({ part, className }: { part: OpeningPart; className?: string }): ReactNode {
  const status = useStore((s) => s.later[part])
  const text = part === 'memories' ? L('ui.later.loadingMemories') : part === 'artifacts' ? L('ui.later.loadingFiles') : L('ui.later.loading')
  return <Waiting status={status} text={text} retry={() => void loadPart(part)} {...(className ? { className } : {})} />
}
