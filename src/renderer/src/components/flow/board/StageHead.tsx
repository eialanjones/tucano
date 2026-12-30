// The top of a stage: how far along it is, its name, how many cards, who works there, and the one thing to know about it
// now: paused, full, or what is done here.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { isPaused } from '../../../../../shared/flow/rules'
import type { FlowStage } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowDone } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { asItCloses, useNow } from '../../../store/flow'
import { Faces, type Who } from '../Face'
import { patchStage, saveRule } from '../rules/save'
import { StageMenu } from '../rules/StageMenu'
import { FlIcon, StageMark } from '../symbols'
import { keepWords } from '../text'
import { Btn, Linked, Pop } from '../ui'
import { clockWords } from '../when'
import { listWords } from '../words'

const MAX_NAME = 60 // the core cuts there

// A rule changed from the board itself, in line with the ones changed in Personalizar.
const rename = (v: FlowBoardView, s: FlowStage, name: string): Promise<FlowDone | undefined> => saveRule(v, (on) => call('flowEditStage', { ...on, stageId: s.id, name }), patchStage(s.id, { name }))
const resume = (v: FlowBoardView, s: FlowStage): Promise<FlowDone | undefined> =>
  saveRule(v, (on) => call('flowPauseStage', { ...on, stageId: s.id, paused: false }), (b) => ({ ...b, stages: b.stages.map(({ paused, ...x }) => (x.id === s.id || !paused ? x : { ...x, paused })) }))

export interface StageHeadProps {
  view: FlowBoardView
  stage: FlowStage
  index: number
  n: number // cards in it, the ones a filter hides too
  who: (id: string) => Who
  edits: boolean
  admin: boolean
  editing: boolean
  picked: boolean
  onNew?: () => void // unset: the button at its foot does it
  onPick: () => void // its panel, in Personalizar
}

export function StageHead({ view, stage: s, index, n, who, edits, admin, editing, picked, onNew, onPick }: StageHeadProps): ReactNode {
  const now = useNow()
  const [menu, setMenu] = useState<Element | null>(null)
  const [name, setName] = useState<string | null>(null) // being renamed
  const [reading, setReading] = useState<Element | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const head = useRef<HTMLElement>(null)
  const naming = name !== null
  const refused = useRef(false) // the name came back by itself: it doesn't take the focus from where the person is now
  useEffect(() => {
    if (naming && !refused.current) (field.current?.focus({ preventScroll: true }), field.current?.select())
  }, [naming])
  const here = useRef(true)
  const keep = (words: string): void => keepWords(`rules:${view.board.id}:${s.id}.name`, words, s.name) // where Personalizar has this name
  const endName = (save: boolean, focus: boolean): void => {
    const words = name?.trim()
    setName(null)
    refused.current = false
    if (save && words && words !== s.name) void (here.current ? rename(view, s, words) : asItCloses(() => rename(view, s, words))).then((r) => r === undefined && (here.current ? setName((n) => n ?? ((refused.current = true), words)) : keep(words)))
    if (focus) requestAnimationFrame(() => head.current?.querySelector<HTMLElement>('[data-act="stage-menu"]')?.focus({ preventScroll: true }))
  }

  // Its board left the page with the name half written: it is still the name of this stage.
  const leaving = useRef(() => {})
  leaving.current = () => void (naming && (refused.current ? keep(name) : endName(true, false)))
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      leaving.current()
    }
  }, [])

  const paused = isPaused(s, now)
  const full = !s.done && s.limit > 0 && n >= s.limit
  const going = view.tiles.filter((t) => t.stageId === s.id && t.runs?.some((r) => r.state === 'working')).length
  const people = s.people.map(who).filter((w) => !w.gone)
  const starts = view.board.stages.filter((x) => x.start).length
  const marks = [s.start && starts > 1 && L('ui.flow.board.start'), s.ok && L('ui.flow.board.needsOk'), s.other && L('ui.flow.board.otherChecks'), s.each > 0 && L('ui.flow.board.each', { n: s.each })].filter((x) => !!x)
  const fields = s.need.flatMap((id) => view.board.fields.find((f) => f.id === id)?.name ?? [])
  const guide = s.guide.trim() || (s.exit.trim() ? L('ui.flow.board.leavesWhen', { exit: s.exit.trim() }) : '')

  return (
    <header className={`fl-sh ${editing ? 'is-editing' : ''} ${picked ? 'is-picked' : ''}`} ref={head}>
      <div className="fl-sh-1">
        <StageMark index={index} of={view.board.stages.length} done={s.done} paused={paused} color={s.color} />
        {naming ? (
          <input ref={field} className="fl-sh-name" value={name} maxLength={MAX_NAME} aria-label={L('ui.flow.board.stageName')} autoComplete="off" onChange={(e) => setName(e.target.value)} onBlur={() => endName(true, false)} onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), endName(true, true))
            else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), endName(false, true))
          }} />
        ) : (
          <h2 onDoubleClick={() => admin && !editing && setName(s.name)} title={s.name}>{editing ? <button type="button" className="fl-sh-pick" aria-pressed={picked} aria-label={L('ui.flow.board.customizeStage', { stage: s.name })} onClick={onPick}>{s.name}</button> : s.name}</h2>
        )}
        <span className={`fl-sh-n ${full ? 'is-full' : ''}`} aria-label={full ? L('ui.flow.common.stageFull', { n, limit: s.limit }) : L('ui.flow.common.nCards', { n })}>{s.limit > 0 && !s.done ? L('ui.flow.board.ofLimit', { n, limit: s.limit }) : n}</span>
        <span className="fl-gap" />
        {edits && onNew && !s.done && !editing && <Btn kind="quiet" small icon={<FlIcon name="plus" size={17} />} label={L('ui.flow.board.newIn', { stage: s.name })} run={onNew} />}
        {admin && <button type="button" data-act="stage-menu" className="fl-btn is-quiet is-small is-icon" aria-haspopup="menu" aria-expanded={!!menu} aria-label={L('ui.flow.board.stageOptions', { stage: s.name })} onClick={(e) => setMenu(e.currentTarget)}><FlIcon name="dots" size={17} /></button>}
      </div>
      {(marks.length > 0 || people.length > 0) && (
        <div className="fl-sh-2">
          <span>{marks.join(' · ')}</span>
          {people.length > 0 && <span title={L('ui.flow.board.worksHere', { names: people.map((p) => p.name).join(', ') })}><span className="sr-only">{L('ui.flow.board.worksHere', { names: listWords(people.map((p) => p.name)) })}</span><span aria-hidden="true"><Faces all={people} max={4} size={20} /></span></span>}
        </div>
      )}
      {paused ? (
        <p className="fl-sh-note is-warn">
          <span><b>{s.paused?.until ? L('ui.flow.board.pausedUntil', { when: clockWords(s.paused.until, now) }) : L('ui.flow.board.paused')}</b>{going > 0 && <small>{L('ui.flow.board.goingEnds', { n: going })}</small>}</span>
          {admin && <Btn small run={() => resume(view, s)}>{L('ui.flow.board.resume')}</Btn>}
        </p>
      ) : full && (s.hold || n > s.limit) ? (
        <p className="fl-sh-note is-warn">{s.hold ? L('ui.flow.board.fullHolds') : L('ui.flow.board.overLimit')}</p>
      ) : (
        guide && <button type="button" className="fl-sh-guide" aria-haspopup="dialog" title={L('ui.flow.board.readGuide')} onClick={(e) => setReading(e.currentTarget)}>{guide.split('\n')[0]}</button>
      )}
      {menu && <StageMenu view={view} stage={s} from={menu} onRename={() => setName(s.name)} onEdit={onPick} onClose={() => setMenu(null)} />}
      {reading && (
        <Pop from={reading} label={L('ui.flow.board.aboutStage', { stage: s.name })} onClose={() => setReading(null)}>
          <div className="fl-guide">
            <h3>{s.name}</h3>
            {s.guide.trim() && <p className="fl-text-ro"><Linked text={s.guide.trim()} /></p>}
            {s.exit.trim() && <p><b>{L('ui.flow.board.leavesTitle')}</b><span className="fl-text-ro"><Linked text={s.exit.trim()} /></span></p>}
            {fields.length > 0 && <p><b>{L('ui.flow.board.mustFill')}</b>{listWords(fields)}</p>}
          </div>
        </Pop>
      )}
    </header>
  )
}
