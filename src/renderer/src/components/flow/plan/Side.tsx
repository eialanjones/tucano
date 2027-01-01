// The side of the plan: what waits for a person, what could be cleaned up, what goes ahead or has a day, what was spent
// and the planner. A number and one sentence each; the list opens on asking.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowPlanView } from '../../../../../shared/flow/view'
import { navigate } from '../../../store'
import { useNow } from '../../../store/flow'
import { tokens } from '../../ui'
import { spentWords } from '../spent'
import { agoWords, dayWords } from '../when'
import { CardList, type Rows } from './CardRow'
import { CleanDialog, FreeDialog, ListDialog } from './PlanDialogs'

type Open = 'waiting' | 'clean' | 'ahead' | 'dated' | 'asks' | 'allowed' | 'free'

function Box({ title, big, text, see, onSee, children }: { title: string; big?: string; text?: string; see?: string; onSee?: () => void; children?: ReactNode }): ReactNode {
  return (
    <section className="fl-pl-box">
      <h3>{title}</h3>
      {big && <p className="fl-pl-big">{big}</p>}
      {text && <p>{text}</p>}
      {see && <button type="button" className="fl-link" onClick={onSee}>{see}</button>}
      {children}
    </section>
  )
}

export function plannerWords(p: FlowPlanView['planner']): string {
  if (p.state === 'none') return L('ui.flow.plan.plannerNone')
  if (p.state === 'working') return L('ui.flow.plan.plannerWorking')
  if (p.state === 'asking') return L('ui.flow.plan.plannerAsking')
  if (p.state === 'failed') return L('ui.flow.plan.plannerFailed')
  return L('ui.flow.plan.plannerIdle')
}

export function Side({ x, data }: { x: Rows; data: FlowPlanView }): ReactNode {
  const now = useNow()
  const [open, setOpen] = useState<Open>()
  const { waiting, cleanUp, ahead, dated, asks, allowed, planner, plan } = data
  const shut = (): void => setOpen(undefined)
  const openCard: Rows = { ...x, onOpen: (id) => (shut(), x.onOpen(id)) }
  const see = (n: number): string => L('ui.flow.plan.see', { n })
  const asked = new Map(waiting.map((w) => {
    const who = w.who ? x.who(w.who) : undefined
    const name = who && (who.me ? L('ui.flow.common.you') : who.name)
    return [w.cardId, [name && L('ui.flow.why.withPerson', { who: name }), w.what].filter(Boolean).join(': ') || L('ui.flow.why.suggested')]
  }))
  const days = new Map(dated.map((d) => [d.cardId, [d.until && L('ui.flow.plan.backOn', { day: dayWords(d.until, now) }), d.why].filter(Boolean).join(' · ')]))
  const spent = spentWords(data.tokens, data.tokensSince, now)
  return (
    <aside className="fl-pl-side">
      {waiting.length > 0 && <Box title={L('ui.flow.plan.waiting')} big={String(waiting.length)} text={L('ui.flow.plan.waitingText')} see={see(waiting.length)} onSee={() => setOpen('waiting')} />}
      {cleanUp.length > 0 && <Box title={L('ui.flow.plan.clean')} big={String(cleanUp.length)} text={L('ui.flow.plan.cleanText')} see={see(cleanUp.length)} onSee={() => setOpen('clean')} />}
      {ahead.length > 0 && <Box title={L('ui.flow.plan.ahead')} big={String(ahead.length)} text={L('ui.flow.plan.aheadText')} see={see(ahead.length)} onSee={() => setOpen('ahead')} />}
      {dated.length > 0 && <Box title={L('ui.flow.plan.dated')} big={String(dated.length)} text={L('ui.flow.plan.datedText')} see={see(dated.length)} onSee={() => setOpen('dated')} />}
      {allowed.length > 0 && <Box title={L('ui.flow.plan.allowed')} big={String(allowed.length)} text={L('ui.flow.plan.allowedText')} see={see(allowed.length)} onSee={() => setOpen('allowed')} />}
      <Box title={L('ui.flow.plan.spent')} big={tokens(data.tokens)} text={spent.note} />
      <Box title={L('ui.flow.plan.planner')} text={plannerWords(planner)}>
        {planner.at && <p className="fl-hint">{[agoWords(planner.at, now), planner.why].filter(Boolean).join(' · ')}</p>}
        {asks.length > 0 && <button type="button" className="fl-link" onClick={() => setOpen('asks')}>{L('ui.flow.plan.questions', { n: asks.length })}</button>}
        {data.role === 'admin' && planner.state !== 'none' && <button type="button" className="fl-link" onClick={() => setOpen('free')}>{data.free.length ? L('ui.flow.plan.freeSome', { n: data.free.length }) : L('ui.flow.plan.freeTitle')}</button>}
        {planner.conversationId && <button type="button" className="fl-link" onClick={() => navigate({ kind: 'conversation', id: planner.conversationId! })}>{L('ui.flow.card.openTalk')}</button>}
      </Box>
      {open === 'waiting' && <ListDialog title={L('ui.flow.plan.waiting')} onClose={shut}><CardList x={openCard} ids={waiting.map((w) => w.cardId)} notes={asked} /></ListDialog>}
      {open === 'ahead' && <ListDialog title={L('ui.flow.plan.ahead')} note={L('ui.flow.plan.aheadText')} onClose={shut}><CardList x={openCard} ids={ahead} /></ListDialog>}
      {open === 'dated' && <ListDialog title={L('ui.flow.plan.dated')} note={L('ui.flow.plan.datedText')} onClose={shut}><CardList x={openCard} ids={dated.map((d) => d.cardId)} notes={days} /></ListDialog>}
      {open === 'asks' && (
        <ListDialog title={L('ui.flow.plan.questionsTitle')} onClose={shut}>
          <ul className="fl-pl-clean">{asks.map((a, i) => <li key={i}><b>{a.text}</b><p className="fl-hint">{a.answer ?? L('ui.flow.plan.noAnswerYet')}</p></li>)}</ul>
        </ListDialog>
      )}
      {open === 'allowed' && (
        <ListDialog title={L('ui.flow.plan.allowed')} note={L('ui.flow.plan.allowedText')} onClose={shut}>
          <ul className="fl-pl-clean">
            {allowed.map((a, i) => (
              <li key={i}>
                <b>{a.what}</b>
                <p className="fl-hint">{[x.tiles.get(a.cardId)?.title, a.by && L('ui.flow.plan.allowedBy', { who: x.who(a.by).name })].filter(Boolean).join(' · ')}</p>
              </li>
            ))}
          </ul>
        </ListDialog>
      )}
      {open === 'free' && <FreeDialog data={data} onClose={shut} />}
      {open === 'clean' && plan && <CleanDialog x={x} planId={plan.id} items={cleanUp} admin={data.role === 'admin'} onClose={shut} />}
    </aside>
  )
}
