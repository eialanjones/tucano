// One stage's rules. What is touched most is open: its name, what to do here, who works here. The rest is closed and
// says in one line what it is now.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { isPaused } from '../../../../../shared/flow/rules'
import type { FlowStage } from '../../../../../shared/flow/types'
import type { FlowDone } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { useNow } from '../../../store/flow'
import { Face, useWho } from '../Face'
import { WhoMenu } from '../pickers'
import { FlIcon, StageMark } from '../symbols'
import { Btn, Chip, menuFrom, Toggle } from '../ui'
import { clockWords } from '../when'
import { ColorButton, Fold, Group, Labelled, Stepper, Words } from './parts'
import { MAX_NAME, patchStage } from './save'
import { Err, useRules } from './saver'
import { cardsIn, onlyStart, pause, pauseFor, removeStage, resume } from './stageOps'

const MAX_TEXT = 8_000
const MAX_EXIT = 400
type Change = Partial<Pick<FlowStage, 'name' | 'color' | 'people' | 'guide' | 'exit' | 'need' | 'limit' | 'hold' | 'each'>> & { start?: boolean; ok?: boolean; assign?: boolean; other?: boolean }

export function StagePanel({ stage: s, fresh, onGone, onFields }: { stage: FlowStage; fresh: boolean; onGone: () => void; onFields: () => void }): ReactNode {
  const { view, save } = useRules()
  const now = useNow()
  const who = useWho(view.names)
  const [adding, setAdding] = useState<Element | null>(null)
  const top = useRef<HTMLDivElement>(null)
  // Made from a menu with a name of nobody's choosing: it is there to be written over.
  useEffect(() => {
    const field = fresh ? top.current?.querySelector('input') : null
    if (field) (field.focus({ preventScroll: true }), field.select())
  }, [fresh])

  const { board } = view
  const at = board.stages.findIndex((x) => x.id === s.id)
  const n = cardsIn(view, s.id)
  const paused = isPaused(s, now)
  const people = s.people.map(who)
  const change = (key: string, c: Change): Promise<FlowDone | undefined> => {
    const { start, ok, assign, other, ...rest } = c
    // A switch that is off is left out of the board, as the core keeps it.
    const flags = Object.fromEntries(Object.entries({ start, ok, assign, other }).filter(([k]) => k in c).map(([k, v]) => [k, v ? (true as const) : undefined]))
    return save(`${s.id}.${key}`, (on) => call('flowEditStage', { ...on, stageId: s.id, ...c }), patchStage(s.id, { ...rest, ...flags }))
  }
  // Handing the card over needs exactly one to hand it to.
  const setPeople = (ids: string[]): unknown => change('people', { people: ids, ...(s.assign && ids.length !== 1 ? { assign: false } : {}) })
  const err = (key: string): ReactNode => <Err of={`${s.id}.${key}`} />

  const name = (
    <div className="fl-r-top" ref={top}>
      <ColorButton value={s.color} label={L('ui.flow.rules.stageColor')} onPick={(color) => void change('name', { color })}><StageMark index={at} of={board.stages.length} done={s.done} paused={paused} color={s.color} /></ColorButton>
      <div className="fl-field fl-r-name"><Words of={`${s.id}.name`} value={s.name} label={L('ui.flow.board.stageName')} max={MAX_NAME} required onSave={(v) => change('name', { name: v })} />{err('name')}</div>
    </div>
  )
  const guide = (
    <Group title={s.done ? L('ui.flow.rules.whatEndMeans') : L('ui.flow.rules.whatToDo')} {...(s.done ? {} : { note: L('ui.flow.rules.agentsGetThis') })}>
      <div className="fl-field fl-r-text"><Words of={`${s.id}.guide`} multi value={s.guide} label={L('ui.flow.rules.whatToDo')} max={MAX_TEXT} placeholder={L('ui.flow.rules.whatToDoHint')} onSave={(v) => change('guide', { guide: v })} />{err('guide')}</div>
    </Group>
  )
  if (s.done) return <>{name}{guide}<p className="fl-hint fl-r-lock"><FlIcon name="shut" size={15} />{L('ui.flow.rules.endIsLast')}</p></>

  const needed = s.need.flatMap((id) => board.fields.find((f) => f.id === id)?.name ?? [])
  const leaves = [s.ok && L('ui.flow.board.needsOk'), needed.length > 0 && L('ui.flow.rules.nFields', { n: needed.length }), s.exit.trim() && L('ui.flow.rules.hasExit')].filter((x) => !!x)
  const arrives = [s.start && L('ui.flow.rules.newComeHere'), s.assign && people[0] && L('ui.flow.rules.goesTo', { name: people[0].name })].filter((x) => !!x)
  const limits = [s.limit > 0 && L('ui.flow.common.nCards', { n: s.limit }), s.each > 0 && L('ui.flow.board.each', { n: s.each })].filter((x) => !!x)
  const sole = onlyStart(view, s)

  return (
    <>
      {name}
      {paused && (
        <div className="fl-r-paused" role="status">
          <span><b>{s.paused?.until ? L('ui.flow.board.pausedUntil', { when: clockWords(s.paused.until, now) }) : L('ui.flow.board.paused')}</b><small>{L('ui.flow.rules.pauseNote')}</small></span>
          <Btn small run={() => resume(save, s)}>{L('ui.flow.board.resume')}</Btn>
        </div>
      )}
      {guide}
      <Group title={L('ui.flow.rules.whoWorks')}>
        <ul className="fl-r-people">
          {people.map((w) => (
            <li key={w.id}><Face who={w} size={24} /><span>{w.name}{!view.workers.includes(w.id) && <small>{L('ui.flow.rules.outOfBoard')}</small>}</span><button type="button" aria-label={L('ui.flow.rules.takeOut', { name: w.name })} onClick={() => setPeople(s.people.filter((x) => x !== w.id))}><FlIcon name="x" size={14} /></button></li>
          ))}
          {!people.length && <li className="is-any"><i className="fl-face-none" /><span>{L('ui.flow.rules.anyone')}</span></li>}
          <li className="is-add"><Btn kind="quiet" small menu open={!!adding} icon={<FlIcon name="plus" size={16} />} run={(el) => setAdding(el)}>{L('ui.flow.common.add')}</Btn></li>
        </ul>
        {err('people')}
        <Toggle on={!!s.other} label={L('ui.flow.rules.otherChecks')} note={L('ui.flow.rules.otherChecksNote')} onChange={(other) => void change('other', { other })} />
        {err('other')}
      </Group>

      <div className="fl-r-folds">
        <Fold title={L('ui.flow.rules.toLeave')} now={leaves.length ? leaves.join(' · ') : L('ui.flow.rules.leavesFreely')} on={leaves.length > 0}>
          <Toggle on={!!s.ok} label={L('ui.flow.rules.needsOk')} note={L('ui.flow.rules.needsOkNote')} onChange={(ok) => void change('ok', { ok })} />
          {err('ok')}
          <Labelled label={L('ui.flow.rules.leavesWhen')}><Words of={`${s.id}.exit`} multi value={s.exit} label={L('ui.flow.rules.leavesWhen')} max={MAX_EXIT} placeholder={L('ui.flow.rules.leavesWhenHint')} onSave={(v) => change('exit', { exit: v.replace(/\s+/g, ' ') })} />{err('exit')}</Labelled>
          <Labelled label={L('ui.flow.rules.mustFill')}>
            {board.fields.length ? <span className="fl-chips" role="group" aria-label={L('ui.flow.rules.mustFill')}>{board.fields.map((f) => <Chip key={f.id} on={s.need.includes(f.id)} onClick={() => void change('need', { need: s.need.includes(f.id) ? s.need.filter((x) => x !== f.id) : [...s.need, f.id] })}>{f.name}</Chip>)}</span> : <button type="button" className="fl-link" onClick={onFields}>{L('ui.flow.rules.makeField')}</button>}
            {err('need')}
          </Labelled>
        </Fold>
        <Fold title={L('ui.flow.rules.onArrival')} now={arrives.length ? arrives.join(' · ') : L('ui.flow.rules.waitsForSomeone')} on={arrives.length > 0}>
          <Toggle on={!!s.start} label={L('ui.flow.rules.newComeHere')} note={sole ? L('ui.flow.rules.markOtherStart') : L('ui.flow.rules.startNote')} onChange={(start) => void change('start', { start })} />
          {err('start')}
          <Toggle on={!!s.assign} disabled={people.length !== 1} label={people.length === 1 ? L('ui.flow.rules.handTo', { name: people[0]!.name }) : L('ui.flow.rules.handOver')} note={people.length === 1 ? L('ui.flow.rules.handNote') : L('ui.flow.rules.handNeedsOne')} onChange={(assign) => void change('assign', { assign })} />
          {err('assign')}
        </Fold>
        <Fold title={L('ui.flow.rules.limits')} now={limits.length ? limits.join(' · ') : L('ui.flow.rules.noLimit')} on={limits.length > 0}>
          <Stepper value={s.limit} label={L('ui.flow.rules.cardsHere')} note={L('ui.flow.rules.nNow', { n })} none={L('ui.flow.rules.free')} onSave={(limit) => change('limit', { limit })} />
          {err('limit')}
          {s.limit > 0 && <Toggle on={s.hold} label={L('ui.flow.rules.holdFull')} note={s.hold ? L('ui.flow.rules.holdNote') : L('ui.flow.rules.noHoldNote')} onChange={(hold) => void change('hold', { hold })} />}
          {err('hold')}
          <Stepper value={s.each} label={L('ui.flow.rules.eachHere')} note={L('ui.flow.rules.eachNote')} none={L('ui.flow.rules.free')} onSave={(each) => change('each', { each })} />
          {err('each')}
        </Fold>
        {!paused && (
          <Fold title={L('ui.flow.rules.pause')} now={L('ui.flow.rules.goingOn')}>
            <p className="fl-hint">{L('ui.flow.rules.pauseNote')}</p>
            <span className="fl-chips">{pauseFor().map((p) => <Chip key={p.key} onClick={() => void pause(save, s, p.until())}>{p.label}</Chip>)}</span>
          </Fold>
        )}
      </div>
      {err('pause')}
      <div className="fl-r-end">
        {sole ? <p className="fl-hint">{L('ui.flow.rules.soleStart')}</p> : <Btn kind="danger" small run={(el) => removeStage(view, save, s, menuFrom(el, '', []), onGone)}>{L('ui.flow.rules.deleteStage')}</Btn>}
        {err('remove')}
      </div>
      {adding && <WhoMenu from={adding} title={L('ui.flow.rules.whoWorks')} view={view} hide={s.people} onPick={(id) => id && setPeople([...s.people, id])} onClose={() => setAdding(null)} />}
    </>
  )
}
