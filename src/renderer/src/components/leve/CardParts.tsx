// What the cards of the new board are made of on Leve's Início (CardNeed.tsx): the yes and the no with its reason, the
// person's subtasks one at a time, and everything else written on the card. The board's own pieces, in Leve's look.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { AttentionItem } from '../../../../shared/attention'
import type { FlowCardView, FlowStepView } from '../../../../shared/flow/view'
import { L } from '../../../../shared/lang'
import { toast } from '../../store'
import { Area } from '../flow/card/CardAsk'
import { Clamp, useDraft } from '../flow/card/bits'
import { Files } from '../flow/card/Files'
import { HowTo } from '../flow/card/HowTo'
import { Docs } from '../flow/Docs'
import { Talk } from '../flow/Talk'
import { Linked } from '../flow/text'
import { dueWords } from '../flow/when'
import { Icon } from '../ui'
import { keep, letGo } from './card-answers'

export function Go({ children, run, disabled, busy }: { children: ReactNode; run: () => void; disabled?: boolean; busy?: boolean }): ReactNode {
  return <button type="button" className="lv-btn lv-btn--go" disabled={disabled} aria-busy={busy || undefined} onClick={() => !busy && run()}>{busy && <i className="fl-spin" />}{children}</button>
}
export function Plain({ children, run, disabled }: { children: ReactNode; run: () => void; disabled?: boolean }): ReactNode {
  return <button type="button" className="lv-btn" disabled={disabled} onClick={run}>{children}</button>
}
// Long words fold after six lines: what is to press stays in sight.
export const Words = ({ text }: { text: string }): ReactNode => <Clamp max={132}><p className="fl-text-ro"><Linked text={text} /></p></Clamp>

// Yes is one press. No asks what has to change, for whoever did it needs that. `at`: the same words the board keeps, so
// what was begun there goes on here.
export function YesNo({ item, at, disabled, yes, no }: { item: AttentionItem; at: string; disabled: boolean; yes: () => Promise<boolean>; no: (why: string) => Promise<boolean> }): ReactNode {
  const [why, setWhy] = useDraft(at)
  const [asking, setAsking] = useState(!!why)
  const box = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const words = !!why.trim()
  // The box and its button come in where the two buttons were, maybe at the very end of the screen; on a phone the
  // keyboard then takes half of it.
  const form = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!asking || !pressed.current) return
    const show = (): void => form.current?.scrollIntoView({ block: 'nearest' })
    const wait = requestAnimationFrame(show) // the field grows to its words first
    window.visualViewport?.addEventListener('resize', show)
    return () => {
      cancelAnimationFrame(wait)
      window.visualViewport?.removeEventListener('resize', show)
    }
  }, [asking])
  // Answered somewhere else while they write, the card stays until they are done with the words.
  useEffect(() => (asking && words ? keep(item) : letGo(item.id)), [asking, words, item.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const back = (): void => {
    setAsking(false)
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('button:last-of-type')?.focus())
  }
  const send = async (): Promise<void> => {
    if (words && !disabled && (await no(why.trim()))) (setWhy(''), letGo(item.id))
  }
  if (!asking)
    return (
      <div className="lv-need__actions" ref={box}>
        <Go disabled={disabled} run={() => void yes().then((ok) => ok && setWhy(''))}>{L('ui.flow.card.approve')}</Go>
        <Plain disabled={disabled} run={() => ((pressed.current = true), setAsking(true))}>{L('ui.leve.card.askChanges')}</Plain>
      </div>
    )
  return (
    <div ref={form} className="lv-cn__no" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), back())}>
      <div className="fl lv-fl"><Area focus={pressed.current} value={why} label={L('ui.leve.card.whatChanges')} placeholder={L('ui.leve.card.whatChanges')} onChange={setWhy} onSend={() => void send()} /></div>
      <div className="lv-need__actions">
        <Go disabled={disabled || !words} run={() => void send()}>{L('ui.flow.common.send')}</Go>
        <Plain run={back}>{L('ui.flow.common.cancel')}</Plain>
      </div>
    </div>
  )
}

// Someone answered first. The words are theirs to take along, or to let go.
export function Unsent({ item, at }: { item: AttentionItem; at: string }): ReactNode {
  const [why, setWhy] = useDraft(at)
  const copy = (): void => void navigator.clipboard.writeText(why).then(() => toast(L('ui.leve.card.copied'), undefined, true), () => toast(L('ui.flow.common.didntWork')))
  return (
    <>
      <p className="lv-need__text" role="status">{L('ui.leve.card.answeredFirst')}</p>
      <div className="fl lv-fl"><Area value={why} label={L('ui.leve.card.yourWords')} onChange={setWhy} onSend={copy} /></div>
      <div className="lv-need__actions">
        <Go run={copy}>{L('ui.leve.card.copyWords')}</Go>
        <Plain run={() => (setWhy(''), letGo(item.id))}>{L('ui.leve.card.close')}</Plain>
      </div>
    </>
  )
}

// One open at a time, the first by itself: what is to do now is never a list to choose from.
export function MySteps({ steps, now, why, onDone }: { steps: FlowStepView[]; now: number; why?: string; onDone: (s: FlowStepView) => void }): ReactNode {
  const [picked, setPicked] = useState<string>()
  const on = steps.find((s) => s.id === picked) ?? steps[0]
  const list = useRef<HTMLUListElement>(null)
  // The one just done took the focus with it: it goes to the next one.
  const next = useRef(false)
  useEffect(() => {
    if (next.current) list.current?.querySelector<HTMLElement>('.is-on .lv-btn--go')?.focus({ preventScroll: true })
    next.current = false
  }, [on?.id])
  return (
    <ul className="lv-cn__steps" ref={list}>
      {steps.map((s) =>
        s !== on ? (
          <li key={s.id}><button type="button" className="lv-cn__step" aria-expanded={false} onClick={() => ((next.current = true), setPicked(s.id))}><span>{s.title}</span><Icon name="chevron" size={13} /></button></li>
        ) : (
          <li key={s.id} className="is-on">
            <b>{s.title}</b>
            {s.dueAt && <small>{L('ui.flow.card.dueSet', { day: dueWords(s.dueAt, now) })}</small>}
            {(s.notes || s.guide) && <div className="fl lv-fl">{s.notes && !s.guide && <Words text={s.notes} />}{s.guide && <HowTo guide={s.guide} />}{s.notes && s.guide && <details><summary>{L('ui.conversation.seeDetails')}</summary><Words text={s.notes} /></details>}</div>}
            <div className="lv-need__actions"><Go run={() => ((next.current = true), onDone(s))}>{L('ui.flow.common.done')}</Go></div>
            <No why={why} />
          </li>
        )
      )}
    </ul>
  )
}
export const No = ({ why }: { why?: string }): ReactNode => (why ? <p className="lv-cn__err" role="alert">{why}</p> : null)

// Whether a text cut by its style has more to it.
export function useCut(el: RefObject<HTMLElement | null>, text: string | undefined): boolean {
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const p = el.current
    if (!p) return setCut(false)
    const see = (): void => setCut((was) => (p.classList.contains('is-cut') ? p.scrollHeight > p.clientHeight + 1 : was))
    see()
    const saw = new ResizeObserver(see)
    saw.observe(p)
    return () => saw.disconnect()
  }, [el, text])
  return cut
}

// `said`: already on the card above, so it isn't said again here. `parts`: the subtasks too, for whoever decides on it whole.
export interface Rest { description: boolean; files: NonNullable<FlowStepView['files']>; steps: FlowStepView[] }
export function restOf(card: FlowCardView, o: { said?: 'description'; stepId?: string; parts?: boolean }): Rest | null {
  const files = card.steps.flatMap((s) => (s.id === o.stepId ? [] : (s.files ?? [])))
  const rest = { description: !!card.description && o.said !== 'description', files, steps: o.parts ? card.steps : [] }
  return rest.description || files.length || rest.steps.length || card.docs.length || card.talk.length ? rest : null
}
export function Everything({ card, rest }: { card: FlowCardView; rest: Rest }): ReactNode {
  const at = { cardId: card.tile.id }
  return (
    <div className="fl lv-fl lv-cn__all">
      {rest.description && <p className="fl-text-ro"><Linked text={card.description!} /></p>}
      {rest.steps.length > 0 && <><h4>{L('ui.flow.step.steps')}</h4><ul className="lv-cn__plan">{rest.steps.map((s) => <li key={s.id} className={s.doneAt ? 'is-done' : ''}>{s.doneAt && <Icon name="check" size={13} />}<span>{s.title}</span></li>)}</ul></>}
      {(card.docs.length > 0 || rest.files.length > 0) && <><h4>{L('ui.flow.card.documents')}</h4>{card.docs.length > 0 && <Docs at={at} docs={card.docs} names={card.names} readOnly />}<Files files={rest.files} /></>}
      {card.talk.length > 0 && <><h4>{L('ui.flow.card.comments')}</h4><Talk at={at} rows={card.talk} names={card.names} readOnly label={L('ui.flow.card.comments')} placeholder="" keep={3} /></>}
    </div>
  )
}
