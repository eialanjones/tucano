// What waits on the reader, the one colored box of the card: an ok, a question, a part only they can do. One thing at a
// time; if there is more, each is a line under it. Someone else's ok, which the reader may also give, has no color.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { nextStage } from '../../../../../shared/flow/rules'
import type { FlowBoard } from '../../../../../shared/flow/types'
import type { FlowStepView } from '../../../../../shared/flow/view'
import { navigate } from '../../../store'
import { card as act } from '../cardActions'
import { Face } from '../Face'
import { FlIcon } from '../symbols'
import { Btn, Linked } from '../ui'
import { Clamp, useDraft } from './bits'
import { Area, CardAsk } from './CardAsk'
import type { Loaded } from './cx'
import { Files } from './Files'
import { HowTo } from './HowTo'
import { isNew, step } from './stepActions'

interface Item { key: string; line: string; body: ReactNode }

// `asking`: "Not yet" was pressed on the card's front, so it opens at the reason.
export function CardYou({ x, asking, onClose }: { x: Loaded; asking?: boolean; onClose: () => void }): ReactNode {
  const { view, card, t, who } = x
  const [first, setFirst] = useState<string | null>(asking ? 'ok' : null)
  const [sent, setSent] = useState<string[]>([]) // answered, and the card not read again yet
  const stage = (id: string | undefined): string => view.board.stages.find((s) => s.id === id)?.name ?? ''
  const next = nextStage(view.board as FlowBoard, t.stageId)
  const mine: Item[] = []

  const ok = t.you?.for === 'ok' && !card.away
  if (ok && card.can.answer) {
    const lead = t.lead && who(t.lead)
    const said = card.works.find((w) => w.agentId === t.lead)?.said
    const title = L('ui.flow.card.okAsk', { lead: lead ? lead.name : L('ui.flow.common.someone'), stage: stage(t.you?.to ?? next?.id) })
    mine.push({
      key: 'ok', line: title,
      body: <><h4>{title}</h4>{said && <Said text={said.text} />}<YesNo at={`ok:${t.id}`} asking={asking} yes={() => act.answer(view, t, true)} no={(why) => act.answer(view, t, false, why)} /></>
    })
  }
  for (const s of card.steps.filter((y) => y.mine === 'answer' && !y.doneAt)) {
    const by = s.doneBy ?? s.who ?? t.lead
    // One brought from the old board may be work that stopped halfway: nobody finished it, and the wait says what is asked.
    const halfway = !s.doneBy && !s.result
    const title = halfway ? s.title : L('ui.flow.step.okAsk', { who: by ? who(by).name : L('ui.flow.common.someone'), title: s.title })
    const said = s.result ?? (halfway ? s.wait?.text : undefined)
    mine.push({
      key: s.id, line: title,
      body: <><h4>{title}</h4>{said && <Said text={said} />}<Files files={s.files} /><YesNo at={`ok:${s.id}`} yes={() => step.answer(t, s, true)} no={(why) => step.answer(t, s, false, why)} /></>
    })
  }
  for (const a of card.asks.filter((y) => y.mine && !sent.includes(y.questionId ?? ''))) {
    const agent = who(a.agentId).name
    const id = a.questionId
    if (a.kind === 'approval' || !id)
      mine.push({ key: `${a.kind}:${a.agentId}:${a.at}`, line: L('ui.flow.card.approvalAsk', { agent }), body: <><h4>{L('ui.flow.card.approvalAsk', { agent })}</h4>{a.text && <Said text={a.text} />}<div className="fl-cx-you-f"><Btn kind="main" run={() => navigate({ kind: 'approvals' })}>{L('ui.flow.card.seeAndDecide')}</Btn></div></> })
    else mine.push({ key: id, line: a.text || L('ui.flow.card.questionFrom', { agent }), body: <><p className="fl-cx-from"><Face who={who(a.agentId)} size={20} />{L('ui.flow.card.questionFrom', { agent })}</p><CardAsk ask={{ ...a, questionId: id }} agent={agent} boardId={view.board.id} onSent={() => setSent((all) => [...all, id])} onClose={onClose} /></> })
  }
  const parts = card.steps.filter((s) => s.mine === 'do' && !s.doneAt)
  // Whoever has a card with nothing left to tick says themself that it goes on.
  const leads = t.mine === 'steps' && !!t.lead && who(t.lead).me && !x.settled && !card.steps.some((s) => !s.doneAt)
  if (parts.length) {
    const title = t.you?.for === 'steps' && who(t.you.who).me ? L('ui.flow.card.onlyYours', { n: parts.length }) : L('ui.flow.card.partYours', { n: parts.length })
    mine.push({ key: 'parts', line: title, body: <><h4>{title}</h4><ul className="fl-cx-parts-mine">{parts.map((s) => <Mine key={s.id} s={s} x={x} />)}</ul></> })
  } else if (leads && next && x.edits) {
    const title = L('ui.flow.card.youHaveIt')
    mine.push({ key: 'go', line: title, body: <><h4>{title}</h4><div className="fl-cx-you-f"><Btn kind="main" run={() => act.move(view, t, next.id)}>{next.done ? L('ui.flow.card.finished') : L('ui.flow.card.passTo', { stage: next.name })}</Btn></div></> })
  }
  // Someone asked them something the board has no button for: the words are enough.
  if (!mine.length && !card.away && t.you && !t.you.for && who(t.you.who).me) mine.push({ key: 'you', line: t.you.what, body: <h4>{t.you.what}</h4> })

  // What only the reader can do comes before an ok that is someone else's to give.
  if (t.mine !== 'ok' && mine[0]?.key === 'ok') mine.push(mine.shift()!)

  if (t.suggestedBy && x.edits)
    return (
      <Box title={L('ui.flow.card.suggestion')} quiet>
        <h4>{L('ui.flow.card.suggestedBy', { agent: who(t.suggestedBy).name })}</h4>
        <div className="fl-cx-you-f">
          <Btn kind="main" run={() => act.answerSuggestion(view, t, true)}>{L('ui.flow.card.acceptIt')}</Btn>
          <Btn run={() => act.answerSuggestion(view, t, false)}>{L('ui.flow.card.dismissIt')}</Btn>
        </div>
      </Box>
    )
  const on = mine.find((i) => i.key === first) ?? mine[0]
  if (!on) return null
  const others = mine.filter((i) => i !== on)
  const forOther = on.key === 'ok' && t.mine !== 'ok' && t.you ? who(t.you.who).name : undefined
  return (
    <Box title={forOther ? L('ui.flow.card.waitsOkOf', { who: forOther }) : L('ui.flow.card.withYou')} quiet={!!forOther}>
      <div key={on.key} className="fl-cx-you-in">{on.body}</div>
      {others.length > 0 && <ul className="fl-cx-you-more">{others.map((i) => <li key={i.key}><button type="button" onClick={() => setFirst(i.key)}><span>{i.line}</span><FlIcon name="down" size={14} /></button></li>)}</ul>}
    </Box>
  )
}

const Box = ({ title, quiet, children }: { title: string; quiet?: boolean; children: ReactNode }): ReactNode => (
  <section className={`fl-cx-you ${quiet ? 'is-quiet' : ''}`} aria-label={title}>
    <h3>{title}</h3>
    {children}
  </section>
)
export const Said = ({ text }: { text: string }): ReactNode => <div className="fl-cx-said"><Clamp max={120}><p className="fl-text-ro"><Linked text={text} /></p></Clamp></div>

// Yes is one press. No asks what is missing, for that is what whoever did it needs.
function YesNo({ at, asking: asked, yes, no }: { at: string; asking?: boolean; yes: () => Promise<unknown>; no: (why: string) => Promise<unknown> }): ReactNode {
  const [why, setWhy] = useDraft(at)
  const [asking, setAsking] = useState(asked || !!why)
  const box = useRef<HTMLDivElement>(null)
  // Back where the asking began, for whoever is on the keyboard.
  const back = (): void => {
    setAsking(false)
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('button:last-of-type')?.focus())
  }
  const send = async (): Promise<void> => {
    if (why.trim() && (await no(why.trim()))) (setWhy(''), setAsking(false))
  }
  if (!asking)
    return (
      <div className="fl-cx-you-f" ref={box}>
        <Btn kind="main" icon={<FlIcon name="check" size={16} />} run={yes}>{L('ui.flow.card.approve')}</Btn>
        <Btn run={() => setAsking(true)}>{L('ui.flow.card.notYet')}</Btn>
      </div>
    )
  return (
    <div className="fl-cx-no" data-own-esc onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), back())}>
      <Area focus value={why} label={L('ui.flow.card.whatsMissing')} placeholder={L('ui.flow.card.whatsMissing')} onChange={setWhy} onSend={() => void send()} />
      <div className="fl-cx-you-f">
        <Btn kind="main" disabled={!why.trim()} run={send}>{L('ui.flow.card.sendBack')}</Btn>
        <Btn kind="quiet" run={back}>{L('ui.flow.common.cancel')}</Btn>
      </div>
    </div>
  )
}

function Mine({ s, x }: { s: FlowStepView; x: Loaded }): ReactNode {
  return (
    <li>
      <button type="button" className="fl-cx-tick" role="checkbox" aria-checked={false} aria-label={L('ui.flow.step.tick', { title: s.title })} disabled={!x.edits || isNew(s.id)} onClick={() => void step.tick(x.t, s, true)}><i><FlIcon name="check" size={12} /></i></button>
      <div>
        <b>{s.title}</b>
        {s.notes && !s.guide && <Clamp max={96}><p className="fl-text-ro"><Linked text={s.notes} /></p></Clamp>}
        {s.guide && <HowTo guide={s.guide} />}
        {s.notes && s.guide && <details><summary>{L('ui.conversation.seeDetails')}</summary><p className="fl-text-ro"><Linked text={s.notes} /></p></details>}
      </div>
    </li>
  )
}
