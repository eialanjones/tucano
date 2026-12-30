// A subtask that can't go on yet: what it waits for, and until when. Asked one thing at a time: what is missing, who or
// what exactly, how long.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { isSettled } from '../../../../../shared/flow/rules'
import type { FlowBoard } from '../../../../../shared/flow/types'
import type { FlowStepView } from '../../../../../shared/flow/view'
import { getState } from '../../../store'
import { DateMenu, whoItems } from '../pickers'
import { menuFrom, openMenu, type MenuItem } from '../Pop'
import { FlIcon, StageMark } from '../symbols'
import { Btn, Chip } from '../ui'
import { clockWords, dayOf, plusDays, startOf } from '../when'
import { waitWords } from '../words'
import type { Loaded } from './cx'
import { isNew, step, type WaitFor } from './stepActions'

const HOUR = 3_600_000
const LONGEST = 14 // days: the core refuses a longer wait
const KINDS = ['task', 'teammate', 'outside', 'event', 'decision'] as const
const at = (day: string, hour: number): number => startOf(day) + hour * HOUR

export function StepWait({ s, x }: { s: FlowStepView; x: Loaded }): ReactNode {
  const [asking, setAsking] = useState(false)
  const w = s.wait
  if (w) {
    // Someone's word is waited for: only they, who asked for the card or who runs the board may let it go on.
    const may = w.kind !== 'person' || s.mine === 'answer' || x.who(x.t.askedBy).me || x.view.role === 'admin'
    return (
      <div className="fl-cx-waits">
        <FlIcon name="hourglass" size={14} />
        <span>{waitWords(w, { who: x.who, now: x.now })}</span>
        {may && <Btn kind="quiet" small run={() => step.wait(x.t, s, null)}>{L('ui.flow.step.stopWaiting')}</Btn>}
      </div>
    )
  }
  if (!asking) return <button type="button" className="fl-cx-add" onClick={() => setAsking(true)}><FlIcon name="hourglass" size={15} />{L('ui.flow.step.waitFor')}</button>
  return <Form s={s} x={x} onClose={() => setAsking(false)} />
}

function Form({ s, x, onClose }: { s: FlowStepView; x: Loaded; onClose: () => void }): ReactNode {
  const { view, card, t, who, now } = x
  const [kind, setKind] = useState<(typeof KINDS)[number] | null>(null)
  const [about, setAbout] = useState<{ id: string; text: string }>({ id: '', text: '' })
  const [until, setUntil] = useState<number | null>(null)
  const [from, setFrom] = useState<Element | null>(null)
  const today = dayOf(now)
  const times: [string, number][] = [
    ...(now < at(today, 17) + HOUR / 2 ? [[L('ui.flow.step.today18'), at(today, 18)] as [string, number]] : []), // from half past five on, "today" is no wait
    [L('ui.flow.step.tomorrow9'), at(plusDays(today, 1), 9)],
    [L('ui.flow.step.in3days'), at(plusDays(today, 3), 9)]
  ]
  const own = until !== null && !times.some(([, y]) => y === until)
  const far = until !== null && until > now + LONGEST * 24 * HOUR
  const send = async (w: WaitFor): Promise<void> => {
    if (await step.wait(t, s, w)) onClose()
  }
  // Another card, or another subtask of this one: it goes on by itself when that is over, so no time is asked.
  const askWork = (el: Element): void => {
    const go = (id: string, label: string) => () => void send({ kind: 'task', about: id, text: '', label })
    const stages = view.board.stages
    const mine = card.steps.filter((y) => y.id !== s.id && !y.doneAt && !isNew(y.id) && y.wait?.about !== s.id)
    const cards = view.tiles.filter((y) => y.id !== t.id && !y.suggestedBy && !isSettled(view.board as FlowBoard, y))
    const row = (id: string, label: string, stageId: string): MenuItem => ({ key: id, label, note: stages.find((y) => y.id === stageId)?.name, icon: <StageMark index={stages.findIndex((y) => y.id === stageId)} of={stages.length} color={stages.find((y) => y.id === stageId)?.color ?? ''} />, run: go(id, label) })
    openMenu(menuFrom(el, L('ui.flow.step.waitWork'), [
      ...mine.map((y): MenuItem => ({ key: y.id, label: y.title, note: L('ui.flow.step.inThisCard'), icon: <i className="fl-cx-ring" />, run: go(y.id, y.title) })),
      ...(mine.length && cards.length ? ['line' as const] : []),
      ...cards.map((y) => row(y.id, y.title, y.stageId))
    ], true))
  }
  // Whoever asked for the card is asked, not waited for; and nobody waits for themselves.
  const askMate = (el: Element): void => openMenu(menuFrom(el, L('ui.flow.step.waitMate'), whoItems(view, who, { value: about.id, hide: [t.askedBy, getState().you] }, (id) => id && setAbout({ id, text: who(id).name })), true))
  const pick = (k: (typeof KINDS)[number], el: Element): void => {
    if (k !== kind) setAbout({ id: '', text: '' })
    setKind(k)
    if (k === 'task') askWork(el)
    if (k === 'teammate') askMate(el)
  }
  const names: Record<(typeof KINDS)[number], string> = { task: L('ui.flow.step.waitWork'), teammate: L('ui.flow.step.waitMate'), outside: L('ui.flow.step.waitOutside'), event: L('ui.flow.step.waitEvent'), decision: L('ui.flow.step.waitDecision') }
  const words = about.text.trim()
  const ready = !!kind && !!words && until !== null && !far
  const done = (): Promise<void> | undefined => (ready && kind && until !== null ? send({ kind, about: about.id && who(about.id).agent ? about.id : words, text: words, until }) : undefined)
  return (
    <div className="fl-cx-wait" data-own-esc onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <b>{L('ui.flow.card.whatsMissing')}</b>
      <div className="fl-chips">{KINDS.map((k) => <Chip key={k} on={kind === k} onClick={(el) => pick(k, el)}>{k === 'teammate' && kind === k && words ? words : names[k]}</Chip>)}</div>
      {kind && kind !== 'task' && kind !== 'teammate' && <input key={kind} autoFocus className="fl-cx-input" type="text" autoComplete="off" maxLength={120} value={about.text} aria-label={names[kind]} placeholder={L(kind === 'outside' ? 'ui.flow.step.whoOutside' : kind === 'event' ? 'ui.flow.step.whatEvent' : 'ui.flow.step.whatDecision')} onChange={(e) => setAbout({ id: '', text: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void done())} />}
      {kind && kind !== 'task' && words && (
        <>
          <b>{L('ui.flow.step.untilWhen')}</b>
          <div className="fl-chips">
            {times.map(([label, y]) => <Chip key={label} on={until === y} onClick={() => setUntil(y)}>{label}</Chip>)}
            <Chip on={own} onClick={setFrom}>{own ? clockWords(until, now) : L('ui.flow.step.pickDay')}</Chip>
          </div>
          {far && <p className="fl-err" role="alert">{L('ui.flow.step.tooFar', { days: LONGEST })}</p>}
        </>
      )}
      <div className="fl-row">
        {kind !== 'task' && <Btn kind="main" small disabled={!ready} run={done}>{L('ui.flow.step.wait')}</Btn>}
        <Btn kind="quiet" small run={onClose}>{L('ui.flow.common.cancel')}</Btn>
      </div>
      {from && <DateMenu from={from} title={L('ui.flow.step.untilWhen')} value={own ? dayOf(until) : undefined} min={plusDays(today, 1)} onPick={(day) => day && setUntil(at(day, 9))} onClose={() => setFrom(null)} />}
    </div>
  )
}
