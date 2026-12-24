// A task only the person can do, with the place already known: the button opens it right here, the steps beside it.
// PROTOTYPE: texts are still in the code and the place is read from the notes; the real one gets fields of its own.
import { useEffect, type ReactNode } from 'react'
import type { Task } from '../../../../shared/types'
import { browserAction, browserOf, browserWhose, useStore } from '../../store'
import { BrowserStage } from '../Panel'
import { usePersonTask, PersonActions } from '../PersonTask'
import { call } from '../../rpc'
import { CqIcon, Face } from './ui'
import type { CardsData } from './useCards'

export interface Guide {
  agentId: string
  conversationId: string
  site: string
  why: string
  after: string
  steps: string[]
}

export function guideOf(t: Task): Guide | undefined {
  const url = /^Onde: (https:\/\/\S+)$/m.exec(t.notes ?? '')?.[1]
  const steps = [...(t.notes ?? '').matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]!)
  if (!url || !steps.length || !t.createdBy || !t.conversationId) return undefined
  const [why = '', after = ''] = (/^Por quê: (.+)$/m.exec(t.notes ?? '')?.[1] ?? '').split(/(?<=\.) (?=Depois)/)
  const host = new URL(url).hostname.replace(/^(login|www|app)\./, '')
  return { agentId: t.createdBy, conversationId: t.conversationId, site: host === 'sendgrid.com' ? 'SendGrid' : host, why, after, steps }
}

export function GuideBox({ t, g, data, onOpen }: { t: Task; g: Guide; data: CardsData; onOpen: () => void }): ReactNode {
  const name = data.agents.get(g.agentId)?.name ?? ''
  return (
    <section className="cq-you cq-guide-box" aria-label={`${name} precisa de você`}>
      <div className="cq-you-h">
        <Face id={g.agentId} data={data} size={28} />
        <b>{name} precisa de você por um instante</b>
      </div>
      <p className="cq-you-t">{g.why}</p>
      <button className="cq-btn is-ink cq-guide-go" onClick={onOpen}>
        <CqIcon name="page" size={18} />
        Abrir o {g.site} aqui
      </button>
      <p className="cq-guide-hint">São {g.steps.length} passos, e eles ficam na tela enquanto você faz.</p>
      <div className="bd cq-bd cq-guide-less"><PersonActions key={t.id} t={t} /></div>
    </section>
  )
}

export function GuideStage({ t, g, data, onBack, onDone }: { t: Task; g: Guide; data: CardsData; onBack: () => void; onDone: () => void }): ReactNode {
  const name = data.agents.get(g.agentId)?.name ?? ''
  const whose = useStore((s) => browserWhose(s, browserOf(s, g.agentId, g.conversationId)))
  const open = useStore((s) => !!browserOf(s, g.agentId, g.conversationId)?.url)
  const { busy, run } = usePersonTask(t)
  // The person is in control while this is on screen, and hands it back on the way out.
  useEffect(() => {
    if (!open) return
    browserAction(g.agentId, 'show', whose)
    return () => browserAction(g.agentId, 'hide', whose)
  }, [open, g.agentId, whose])
  return (
    <div className="cq-guide">
      <aside className="cq-guide-steps">
        <button className="cq-link" onClick={onBack}>Voltar ao cartão</button>
        <h3>Faça estes passos ao lado</h3>
        <ol>{g.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <span className="cq-gap" />
        <p className="cq-guide-after">{g.after.replace(/^Depois disso eu /, `Depois disso, ${name} segue sozinho: `).replace('confiro', 'confere').replace('revogo', 'revoga').replace('encerro', 'encerra')}</p>
        <button className="cq-btn is-ink cq-guide-go" disabled={busy} onClick={() => void run(() => call('myTaskDone', { taskId: t.id }), `Pronto. ${name} já pode continuar.`, 'Não deu pra devolver. Tente de novo.').then((ok) => ok && onDone())}>
          Pronto, devolver ao {name}
        </button>
      </aside>
      <div className="cq-guide-screen">
        <BrowserStage agentId={g.agentId} conversationId={g.conversationId} />
      </div>
    </div>
  )
}
