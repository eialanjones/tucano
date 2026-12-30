// A question an agent left with this person, answered from the card: its choices, or a field. The words come from what
// waits on the person (inbox); until they are there, the question's own text is enough to answer.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowAsk } from '../../../../../shared/flow/view'
import { draftAnswer, formatAnswers, isAnswered, type AnswerDraft, type Decision } from '../../../../../shared/questions'
import { answerQuestion, useStore } from '../../../store'
import { act } from '../../../store/flow'
import { ContextActions, ContextBlock } from '../../AskContext'
import { FlIcon } from '../symbols'
import { Btn, fit } from '../ui'

interface Draft extends AnswerDraft { own: boolean } // own: an answer in their words, not one of the choices
const EMPTY: Draft = { chosen: [], other: '', text: '', own: false }
const drafts = new Map<string, Draft[]>() // half an answer isn't lost with the window

export function Area({ value, label, placeholder, focus, onChange, onSend }: { value: string; label: string; placeholder?: string; focus?: boolean; onChange: (v: string) => void; onSend: () => void }): ReactNode {
  const el = useRef<HTMLTextAreaElement>(null)
  useEffect(() => fit(el.current), [value])
  return <textarea ref={el} className="fl-cx-area" autoFocus={focus} rows={2} maxLength={2_000} value={value} aria-label={label} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), onSend())} />
}

export function CardAsk({ ask, agent, boardId, onSent, onClose }: { ask: FlowAsk & { questionId: string }; agent: string; boardId: string; onSent: () => void; onClose: () => void }): ReactNode {
  const id = ask.questionId
  const q = useStore((s) => s.inbox.questions.find((y) => y.id === id))
  const all: Decision[] = q?.decisions?.length ? q.decisions : [{ question: q?.text ?? ask.text ?? '', kind: 'text' }]
  const [said, setSaid] = useState<Draft[]>(() => drafts.get(id) ?? [])
  const at = (i: number): Draft => said[i] ?? EMPTY
  const write = (i: number, d: Partial<Draft>): void => {
    const next = all.map((_, n) => (n === i ? { ...at(n), ...d } : at(n)))
    drafts.set(id, next)
    setSaid(next)
  }
  const answers = all.map((d, i) => draftAnswer(d, { ...at(i), other: at(i).own ? at(i).other : '' }))
  const ready = answers.every((a) => isAnswered(a))
  const send = async (): Promise<void> => {
    if (!ready) return
    const words = all.length === 1 && all[0]!.kind === 'text' ? at(0).text.trim() : formatAnswers(all, answers)
    const done = await act(() => answerQuestion(id, words).then(() => ({})), { board: boardId, say: L('ui.flow.card.answered', { agent }) })
    if (done) (drafts.delete(id), onSent())
  }
  const pick = (i: number, d: Decision, n: number): void => {
    if (d.kind === 'single') return write(i, { chosen: [n], own: false })
    const { chosen } = at(i)
    write(i, { chosen: chosen.includes(n) ? chosen.filter((y) => y !== n) : [...chosen, n] })
  }
  const own = (i: number, d: Decision): void => write(i, d.kind === 'single' ? { chosen: [], own: true } : { own: !at(i).own })
  return (
    <>
      {/* Esc in there closes its own box first; with none open, it is the window's. */}
      <ContextBlock context={q?.context} agentName={agent} agentId={ask.agentId} conversationId={q?.conversationId} />
      {all.map((d, i) => (
        <div key={i} className="fl-cx-ask">
          <h4>{d.question}</h4>
          {d.kind === 'text' ? (
            <Area value={at(i).text} label={d.question} placeholder={L('ui.flow.card.writeAnswer')} onChange={(text) => write(i, { text })} onSend={() => void send()} />
          ) : (
            <>
              {d.kind === 'multiple' && <p className="fl-hint">{L('ui.flow.card.pickSeveral')}</p>}
              <div className="fl-cx-opts" role={d.kind === 'single' ? 'radiogroup' : 'group'} aria-label={d.question}>
                {[...(d.options ?? []), null].map((o, n) => {
                  const on = o ? at(i).chosen.includes(n) : at(i).own
                  return (
                    <button key={n} type="button" className={d.kind === 'multiple' ? 'is-many' : undefined} {...(d.kind === 'single' ? { role: 'radio', 'aria-checked': on } : { role: 'checkbox', 'aria-checked': on })} onClick={() => (o ? pick(i, d, n) : own(i, d))}>
                      <i>{on && <FlIcon name="check" size={12} />}</i>
                      <span>
                        <b>{o ? o.label : L('ui.flow.card.otherAnswer')}{o?.recommended && <small>{L('ui.flow.card.recommended')}</small>}</b>
                        {o?.description && <span>{o.description}</span>}
                      </span>
                    </button>
                  )
                })}
              </div>
              {at(i).own && <Area focus value={at(i).other} label={L('ui.flow.card.otherAnswer')} placeholder={L('ui.flow.card.writeAnswer')} onChange={(other) => write(i, { other })} onSend={() => void send()} />}
            </>
          )}
        </div>
      ))}
      <div className="fl-cx-you-f">
        <Btn kind="main" disabled={!ready} run={send}>{L('ui.flow.card.answer')}</Btn>
        {q && <div data-own-esc onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}><ContextActions id={id} context={q.context} agentName={agent} /></div>}
      </div>
    </>
  )
}
