// One subtask. Closed, a line: done or not, what it is, who and when. Pressed, everything about it, in place.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../../../../shared/cards'
import type { FlowStepView } from '../../../../../shared/flow/view'
import { confirmDialog } from '../../Dialogs'
import { Docs } from '../Docs'
import { Face } from '../Face'
import { DateMenu, WhoMenu } from '../pickers'
import { menuFrom, openMenu } from '../Pop'
import { FlIcon, StageMark } from '../symbols'
import { Talk } from '../Talk'
import { Btn, Linked, Toggle } from '../ui'
import { agoWords, dayOf, dayWords, dueOf, dueWords, isLate } from '../when'
import { waitWords } from '../words'
import { Clamp, LineText, Prose } from './bits'
import { lastBy, type Loaded } from './cx'
import { Files } from './Files'
import { HowTo } from './HowTo'
import { StepWait } from './StepWait'
import { isNew, step } from './stepActions'

const useStage = (s: FlowStepView, x: Loaded): { name: string; ahead: boolean } | undefined => {
  const all = x.view.board.stages
  const i = all.findIndex((y) => y.id === s.stageId)
  return i < 0 ? undefined : { name: all[i]!.name, ahead: i > all.findIndex((y) => y.id === x.t.stageId) }
}

export function StepRow({ s, x, open, onOpen }: { s: FlowStepView; x: Loaded; open: boolean; onOpen: (on: boolean) => void }): ReactNode {
  const { t, who, now } = x
  const stage = useStage(s, x)
  const title = useRef<HTMLButtonElement>(null)
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open && document.activeElement === document.body) title.current?.focus({ preventScroll: true })
    was.current = open
  }, [open])
  const doer = s.doneAt ? s.doneBy : s.who !== t.lead ? s.who : undefined // the card's owner does what has no name on it: that goes without saying
  // Waiting on someone's word, only they, who asked for the card or who runs the board may close it.
  const theirs = s.wait?.kind === 'person' && s.mine !== 'answer' && !who(t.askedBy).me && x.view.role !== 'admin'
  const notes = [
    s.mine === 'answer' ? <span key="ok" className="is-you">{L('ui.flow.step.needsYou')}</span> : s.wait && !s.doneAt && <span key="wait" className={s.wait.over ? undefined : 'is-wait'}><FlIcon name="hourglass" size={12} />{waitWords(s.wait, { who, now })}</span>,
    stage?.ahead && !s.doneAt && <span key="stage">{L('ui.flow.step.inStage', { stage: stage.name })}</span>
  ].filter(Boolean)
  return (
    <>
      <div className="fl-cx-step-r">
        <button type="button" className="fl-cx-tick" role="checkbox" aria-checked={!!s.doneAt} aria-label={s.doneAt ? L('ui.flow.step.untick', { title: s.title }) : L('ui.flow.step.tick', { title: s.title })} disabled={!x.edits || isNew(s.id) || theirs || (x.settled && !!s.doneAt)} onClick={() => void step.tick(t, s, !s.doneAt)}><i><FlIcon name="check" size={12} /></i></button>
        {open && x.edits && !s.doneAt ? (
          <LineText className="fl-cx-step-t is-edit" value={s.title} label={L('ui.flow.step.name')} max={MAX_CARD_TITLE} keep={`step:${s.id}:title`} by={lastBy(x)} onSave={(v) => step.edit(t, s, { title: v })} />
        ) : (
          <button ref={title} type="button" className="fl-cx-step-t" aria-expanded={open} disabled={isNew(s.id)} onClick={() => onOpen(!open)}>
            <span>{s.title}</span>
            {notes.length > 0 && <small>{notes}</small>}
          </button>
        )}
        {!open && s.dueAt && !s.doneAt && <span className={`fl-cx-due ${isLate(s.dueAt, now) ? 'is-late' : ''}`}>{dueWords(s.dueAt, now)}</span>}
        {!open && doer && <Face who={who(doer)} size={24} />}
        {open && <Btn kind="quiet" small icon={<FlIcon name="down" size={16} />} label={L('ui.flow.step.close', { title: s.title })} run={() => onOpen(false)} />}
      </div>
      {open && <Inside s={s} x={x} onGone={() => onOpen(false)} />}
    </>
  )
}

function Inside({ s, x, onGone }: { s: FlowStepView; x: Loaded; onGone: () => void }): ReactNode {
  const { t, card, who, now, view } = x
  const edits = x.edits && !s.doneAt
  const place = { cardId: t.id, stepId: s.id }
  const docs = card.docs.filter((d) => d.stepId === s.id)
  const talk = card.talk.filter((r) => r.stepId === s.id)
  const asker = who(t.askedBy)
  const doer = s.who ? who(s.who) : undefined
  const remove = async (): Promise<void> => {
    const bare = !s.doneAt && !s.wait && !s.result && !s.files?.length && !docs.length && !talk.length && !s.guide
    if (!bare && !(await confirmDialog({ title: L('ui.flow.step.removeAsk'), body: L('ui.flow.step.removeBody'), confirm: L('ui.flow.common.delete'), danger: true }))) return
    onGone()
    await step.remove(t, s, card.steps, bare)
  }
  return (
    <div className="fl-cx-step-in">
      {s.doneAt && <p className="fl-hint">{L('ui.flow.step.doneBy', { who: s.doneBy ? who(s.doneBy).name : L('ui.flow.common.someone'), ago: agoWords(s.doneAt, now) })}</p>}
      {s.result && <div className="fl-cx-said"><Clamp max={160}><p className="fl-text-ro"><Linked text={s.result} /></p></Clamp></div>}
      <Files files={s.files} />
      <Prose value={s.notes ?? ''} label={L('ui.flow.step.notes')} placeholder={L('ui.flow.step.addNotes')} max={MAX_CARD_TEXT} keep={`step:${s.id}:notes`} by={lastBy(x)} edits={edits} onSave={(notes, base) => step.edit(t, s, { notes }, base)} />
      {s.guide && !s.doneAt && s.mine !== 'do' && <HowTo guide={s.guide} />}
      {!s.doneAt && <Facts s={s} x={x} />}
      {edits && !view.board.multi && doer?.agent && doer.id !== t.lead && <p className="fl-hint">{L('ui.flow.step.oneAgent', { agent: doer.name })}</p>}
      {!edits && s.wait && !s.doneAt && <p className="fl-cx-waits"><FlIcon name="hourglass" size={14} />{waitWords(s.wait, { who, now })}</p>}
      {(docs.length > 0 || edits) && (
        <div className="fl-cx-step-more">
          {edits && <StepWait s={s} x={x} />}
          {(docs.length > 0 || edits) && <Docs at={place} docs={card.docs} names={card.names} readOnly={!x.edits} compact={docs.length > 0} />}
        </div>
      )}
      {talk.length > 0 && <Talk at={place} rows={card.talk} names={card.names} readOnly={!x.edits} label={L('ui.flow.step.talk', { title: s.title })} placeholder={L('ui.flow.card.writeComment')} keep={3} />}
      {edits && <Toggle on={!!s.ok} label={asker.me ? L('ui.flow.step.askMyOk') : L('ui.flow.step.askOk', { who: asker.name })} onChange={(ok) => void step.edit(t, s, { ok })} />}
      {x.edits && <div className="fl-cx-step-f"><Btn kind="danger" small run={remove}>{L('ui.flow.common.delete')}</Btn></div>}
    </div>
  )
}

function Facts({ s, x }: { s: FlowStepView; x: Loaded }): ReactNode {
  const { t, who, now, view } = x
  const [pick, setPick] = useState<{ what: 'who' | 'when'; from: Element } | null>(null)
  const shut = (): void => setPick(null)
  const stage = useStage(s, x)
  const doer = s.who ? who(s.who) : undefined
  const lead = t.lead ? who(t.lead) : undefined
  const stages = view.board.stages
  const askStage = (el: Element): void => openMenu(menuFrom(el, L('ui.flow.step.whichStage'), [
    { key: '', label: L('ui.flow.step.anyStage'), checked: !s.stageId, run: () => void step.edit(t, s, { stageId: null }) },
    ...stages.flatMap((y, i) => (y.done ? [] : [{ key: y.id, label: y.name, checked: y.id === s.stageId, icon: <StageMark index={i} of={stages.length} color={y.color} />, run: () => void step.edit(t, s, { stageId: y.id }) }]))
  ]))
  const fact = (label: string, value: ReactNode, words: string, run: (el: Element) => void): ReactNode => (
    <div>
      <span>{label}</span>
      {x.edits ? <button type="button" className="fl-cx-mini" aria-haspopup="menu" aria-label={L('ui.flow.card.factChange', { fact: label, value: words })} onClick={(e) => run(e.currentTarget)}>{value}<FlIcon name="down" size={13} /></button> : <span className="fl-cx-mini">{value}</span>}
    </div>
  )
  const doerWords = doer?.name ?? (lead ? L('ui.flow.step.ownerIs', { name: lead.name }) : L('ui.flow.step.theOwner'))
  const when = s.dueAt ? dayWords(s.dueAt, now) : L('ui.flow.step.noDate')
  const where = stage?.name ?? L('ui.flow.step.anyStage')
  return (
    <div className="fl-cx-minis">
      {fact(L('ui.flow.step.who'), <>{(doer ?? lead) && <Face who={(doer ?? lead)!} size={20} />}<b className={doer ? undefined : 'is-none'}>{doerWords}</b></>, doerWords, (from) => setPick({ what: 'who', from }))}
      {fact(L('ui.flow.step.when'), <b className={!s.dueAt ? 'is-none' : isLate(s.dueAt, now) ? 'is-late' : undefined}>{when}</b>, when, (from) => setPick({ what: 'when', from }))}
      {fact(L('ui.flow.step.whichStage'), <b className={stage ? undefined : 'is-none'}>{where}</b>, where, askStage)}
      {pick?.what === 'who' && <WhoMenu from={pick.from} title={L('ui.flow.step.who')} view={view} value={s.who} none={L('ui.flow.step.theOwner')} first={stages.find((y) => y.id === (s.stageId ?? t.stageId))?.people} onPick={(id) => void step.give(t, s, id)} onClose={shut} />}
      {pick?.what === 'when' && <DateMenu from={pick.from} title={L('ui.flow.step.when')} value={s.dueAt ? dayOf(s.dueAt) : undefined} clear={L('ui.flow.common.clear')} onPick={(day) => void step.edit(t, s, { dueAt: day ? dueOf(day) : null })} onClose={shut} />}
    </div>
  )
}
