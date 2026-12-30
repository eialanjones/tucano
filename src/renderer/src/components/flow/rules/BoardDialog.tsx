// A new board, or this one's name, icon and who gets in.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowAccess, FlowIcon } from '../../../../../shared/flow/types'
import type { FlowBoardView } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { act, useBoards } from '../../../store/flow'
import { confirmDialog } from '../../Dialogs'
import { Icon } from '../../ui'
import type { BoardDialogProps } from '../props'
import { BoardMark, FlIcon, StageMark } from '../symbols'
import { Btn, Dialog } from '../ui'
import { IconPicker } from './IconPicker'
import { Words } from './parts'
import { MAX_NAME } from './save'
import { Err, RulesCtx, SavedSign, useSaver } from './saver'

type Base = FlowAccess['base']
export function BoardDialog({ board, onClose, onDone }: BoardDialogProps): ReactNode {
  return board ? <ThisBoard view={board} onClose={onClose} onDone={onDone} /> : <NewBoard onClose={onClose} onDone={onDone} />
}

function IconButton({ icon, stages, must, onPick }: { icon: FlowIcon | undefined; stages: { color: string }[]; must?: boolean; onPick: (i: FlowIcon | null) => void }): ReactNode {
  const [from, setFrom] = useState<Element | null>(null)
  return (
    <>
      <button type="button" className="fl-bd-icon" aria-haspopup="dialog" aria-expanded={!!from} aria-label={L('ui.flow.rules.changeIcon')} title={L('ui.flow.rules.changeIcon')} onClick={(e) => setFrom(e.currentTarget)}><BoardMark icon={icon} stages={stages} size={52} /><i><Icon name="edit" size={13} /></i></button>
      {from && <IconPicker from={from} value={icon} must={must} onPick={onPick} onClose={() => setFrom(null)} />}
    </>
  )
}
function WhoGetsIn({ value, onPick }: { value: Base; onPick: (b: Base) => void }): ReactNode {
  const all: [Base, string, string][] = [['edit', L('ui.flow.rules.teamEdits'), L('ui.flow.rules.teamEditsNote')], ['view', L('ui.flow.rules.teamViews'), L('ui.flow.rules.teamViewsNote')], ['none', L('ui.flow.rules.teamOut'), L('ui.flow.rules.teamOutNote')]]
  return (
    <section className="fl-bd-s">
      <h3>{L('ui.flow.rules.whoGetsIn')}</h3>
      <div className="fl-bd-who" role="group" aria-label={L('ui.flow.rules.whoGetsIn')}>
        {all.map(([v, name, note]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => v !== value && onPick(v)}><b>{name}</b><small>{note}</small></button>)}
      </div>
    </section>
  )
}

function ThisBoard({ view, onClose, onDone }: { view: FlowBoardView; onClose: () => void; onDone: (id: string) => void }): ReactNode {
  const saver = useSaver(view)
  const mine = view.role === 'admin'
  useEffect(() => {
    if (!mine) onClose() // taken away meanwhile
  }, [mine]) // eslint-disable-line react-hooks/exhaustive-deps
  const { boards } = useBoards()
  const { board } = view
  const { save } = saver
  const others = boards?.boards.filter((b) => b.id !== board.id) ?? []
  const archive = async (): Promise<void> => {
    if (!(await confirmDialog({ title: L('ui.flow.rules.archiveAsk', { name: board.name }), body: L('ui.flow.rules.archiveNote'), confirm: L('ui.flow.rules.archiveBoard') }))) return
    const out = await save('archive', (on) => call('flowArchiveBoard', { ...on, archived: true }), (b) => b, { say: L('ui.flow.rules.boardArchived', { name: board.name }), undo: () => () => call('flowArchiveBoard', { boardId: board.id, archived: false }) })
    if (out) onDone(others[0]!.id)
  }
  return (
    <RulesCtx value={saver}>
      <Dialog usage="flow_board" title={L('ui.flow.rules.thisBoard')} onClose={onClose} foot={
        <>
          {others.length > 0 && <Btn kind="quiet" icon={<Icon name="archive" size={17} />} run={archive}>{L('ui.flow.rules.archiveBoard')}</Btn>}
          <span className="fl-gap" />
          <SavedSign sign={saver.sign} />
          <Btn kind="main" run={onClose}>{L('ui.flow.common.done')}</Btn>
        </>
      }>
        <div className="fl-bd-top">
          <IconButton icon={board.icon} stages={board.stages} onPick={(icon) => void save('icon', (on) => call('flowEditBoard', { ...on, icon }), (b) => ({ ...b, icon: icon ?? undefined }))} />
          <div className="fl-field fl-bd-name"><Words of="name" value={board.name} label={L('ui.flow.rules.boardName')} max={MAX_NAME} required onSave={(name) => save('name', (on) => call('flowEditBoard', { ...on, name }), (b) => ({ ...b, name }))} /><Err of="name" /></div>
        </div>
        <Err of="icon" />
        {board.access && <WhoGetsIn value={board.access.base} onPick={(base) => void save('base', (on) => call('flowSetAccess', { ...on, base }), (b) => ({ ...b, access: { ...b.access!, base } }))} />}
        <Err of="base" />
        <p className="fl-hint">{L('ui.flow.rules.oneByOne')}</p>
        <Err of="archive" />
      </Dialog>
    </RulesCtx>
  )
}

// ---------- a new one ----------

const COLORS = ['#5d6470', '#3f6fd8', '#8a5cd6', '#c2651d', '#1f8a8a', '#b8447a', '#8a7a1f'] // what the core gives each, in this order
const DONE = '#2f8f4e'
const MAX_STAGES = 20
const colorAt = (i: number): string => COLORS[i ? ((i - 1) % (COLORS.length - 1)) + 1 : 0]!
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

function NewBoard({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }): ReactNode {
  const examples = [L('ui.flow.rules.exTasks'), L('ui.flow.rules.exWriting'), L('ui.flow.rules.exSupport')].map((x) => x.split(':')).map(([name, list]) => ({ name: name!, stages: list!.split(',').map((s) => s.trim()) }))
  const [name, setName] = useState('')
  const [icon, setIcon] = useState<FlowIcon>()
  const [base, setBase] = useState<Base>('edit')
  const [stages, setStages] = useState(examples[0]!.stages)
  const [more, setMore] = useState('')
  const [bad, setBad] = useState<{ name?: string; stages?: string }>({})
  const field = useRef<HTMLInputElement>(null)
  const start = useRef(JSON.stringify([stages, base]))
  const end = L('ui.flow.rules.theEnd')
  const same = (a: string[], b: string[]): boolean => a.join('\n') === b.join('\n')

  // "Ideias, Escrevendo" pasted or typed: one stage each. What repeats is said, not taken.
  const add = (text: string): string[] => {
    const next = [...stages]
    let why: string | undefined
    for (const s of text.split(/[,\n]/).map((x) => x.trim().slice(0, MAX_NAME)).filter(Boolean)) {
      if (fold(s) === fold(end)) why = L('ui.flow.rules.endAlready', { name: end })
      else if (next.some((x) => fold(x) === fold(s))) why = L('ui.flow.rules.stageTwice', { name: s })
      else if (next.length >= MAX_STAGES) why = L('ui.flow.rules.tooMany', { max: MAX_STAGES })
      else next.push(s)
    }
    setStages(next)
    setMore('')
    setBad((b) => ({ ...b, stages: why }))
    return next
  }
  const create = async (): Promise<void> => {
    if (!name.trim()) return void (setBad((b) => ({ ...b, name: L('ui.flow.rules.nameIt') })), field.current?.focus())
    const all = more.trim() ? add(more) : stages
    if (!all.length) return setBad((b) => ({ ...b, stages: L('ui.flow.rules.oneStage') }))
    const out = await act(() => call('flowCreateBoard', { name: name.trim(), stages: all, access: { base }, ...(icon ? { icon } : {}) }), { quiet: true, onFail: (why) => (setBad({ name: why }), field.current?.focus()) })
    const id = out?.boardId ?? out?.id
    if (id) onDone(id)
  }
  const close = async (): Promise<void> => {
    const touched = name.trim() || icon || JSON.stringify([stages, base]) !== start.current
    if (!touched || (await confirmDialog({ title: L('ui.flow.rules.dropBoard'), confirm: L('ui.flow.new.discard') }))) onClose()
  }
  const marks = [...stages.map((_, i) => ({ color: colorAt(i) })), { color: DONE }]
  return (
    <Dialog usage="flow_board" title={L('ui.flow.board.newBoard')} onClose={() => void close()} foot={<><Btn kind="quiet" run={() => void close()}>{L('ui.flow.common.cancel')}</Btn><Btn kind="main" run={create}>{L('ui.flow.rules.createBoard')}</Btn></>}>
      <div className="fl-bd-top">
        <IconButton icon={icon} stages={marks} onPick={(i) => setIcon(i ?? undefined)} />
        <div className="fl-field fl-bd-name">
          <input ref={field} autoFocus className="fl-text" value={name} maxLength={MAX_NAME} placeholder={L('ui.flow.rules.boardNameHint')} aria-label={L('ui.flow.rules.boardName')} aria-invalid={!!bad.name} autoComplete="off" onChange={(e) => (setName(e.target.value), setBad((b) => ({ ...b, name: undefined })))} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), void create())} />
          {bad.name && <p className="fl-err" role="alert">{bad.name}</p>}
        </div>
      </div>
      <section className="fl-bd-s">
        <h3>{L('ui.flow.rules.itsStages')}</h3>
        <ol className="fl-bd-road">
          {stages.map((s, i) => (
            <li key={s} style={{ ['--c' as string]: colorAt(i) }}><StageMark index={i} of={stages.length + 1} color={colorAt(i)} /><span>{s}</span><button type="button" aria-label={L('ui.flow.rules.takeOut', { name: s })} onClick={() => (setStages(stages.filter((x) => x !== s)), setBad((b) => ({ ...b, stages: undefined })))}><FlIcon name="x" size={13} /></button></li>
          ))}
          <li className="is-new"><input value={more} maxLength={200} placeholder={L('ui.flow.rules.oneMoreStage')} aria-label={L('ui.flow.rules.oneMoreStage')} autoComplete="off" onChange={(e) => (/[,\n]/.test(e.target.value) ? add(e.target.value) : setMore(e.target.value))} onBlur={() => more.trim() && add(more)} onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), add(more))
            else if (e.key === 'Backspace' && !more && stages.length) setStages(stages.slice(0, -1))
          }} /></li>
          <li className="is-end" style={{ ['--c' as string]: DONE }}><StageMark index={stages.length} of={stages.length + 1} done color={DONE} /><span>{end}</span></li>
        </ol>
        {bad.stages && <p className="fl-err" role="alert">{bad.stages}</p>}
        <p className="fl-bd-ex"><span className="fl-hint">{L('ui.flow.rules.examples')}</span>{examples.map((x) => <button key={x.name} type="button" className="fl-link" aria-pressed={same(x.stages, stages)} onClick={() => (setStages(x.stages), setBad((b) => ({ ...b, stages: undefined })))}>{x.name}</button>)}</p>
      </section>
      <WhoGetsIn value={base} onPick={setBase} />
    </Dialog>
  )
}
