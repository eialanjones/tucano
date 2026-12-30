// A new project. Its name is enough; dates, category and owner are one press away. What was begun is kept on this device
// until it is made or thrown away.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../../shared/cards'
import type { FlowBoardView, FlowDone } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { toast } from '../../../store'
import { act, flowNow } from '../../../store/flow'
import { Icon } from '../../ui'
import { Face, useWho } from '../Face'
import { CategoryMenu, WhoMenu } from '../pickers'
import type { NewProjectProps } from '../props'
import { FlIcon } from '../symbols'
import { Btn, Dialog, fit } from '../ui'
import { DatesPop } from './DatesPop'
import type { Span } from './projectActions'
import { spanText } from './state'

interface Draft { name: string; dates?: Span; categoryId?: string; lead?: string }
const keyOf = (boardId: string): string => `flow.newproject.${boardId}`
const keep = (boardId: string, d: Draft | null): void => {
  try {
    if (d?.name.trim()) localStorage.setItem(keyOf(boardId), JSON.stringify(d))
    else localStorage.removeItem(keyOf(boardId))
  } catch {
    /* it lasts while the window is open */
  }
}
// Nothing in it points at what the board no longer has.
function kept(v: FlowBoardView): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(keyOf(v.board.id)) ?? 'null') as Partial<Draft> | null
    if (typeof d?.name !== 'string') return { name: '' }
    return { name: d.name, ...(d.dates?.start && d.dates.end ? { dates: d.dates } : {}), ...(v.board.categories.some((c) => c.id === d.categoryId) ? { categoryId: d.categoryId } : {}), ...(d.lead && v.workers.includes(d.lead) ? { lead: d.lead } : {}) }
  } catch {
    return { name: '' }
  }
}

type Fact = 'dates' | 'categoryId' | 'lead'
export function NewProject({ view, dates, onClose, onDone }: NewProjectProps): ReactNode {
  const { id: boardId, categories } = view.board
  const who = useWho(view.names)
  const [d, setD] = useState<Draft>(() => ({ ...kept(view), ...(dates ? { dates } : {}) }))
  const [menu, setMenu] = useState<{ what: Fact; from: Element } | null>(null)
  const [failed, setFailed] = useState<string>()
  const name = useRef<HTMLTextAreaElement>(null)
  const busy = useRef(false)
  const set = (o: Partial<Draft>): void => setD((x) => ({ ...x, ...o }))
  useEffect(() => keep(boardId, d), [boardId, d])
  useEffect(() => fit(name.current), [d.name])
  useEffect(() => name.current?.focus(), [])
  const category = categories.find((c) => c.id === d.categoryId)
  const lead = d.lead ? who(d.lead) : undefined

  const create = async (): Promise<void> => {
    if (busy.current || !d.name.trim()) return void name.current?.focus()
    busy.current = true
    setFailed(undefined)
    const out = await act<FlowDone>(() => call('flowCreateProject', { boardId, name: d.name.trim(), ...d.dates, ...(d.categoryId ? { categoryId: d.categoryId } : {}), ...(d.lead ? { lead: d.lead } : {}) }), { board: boardId, quiet: true, onFail: setFailed })
    busy.current = false
    if (!out?.id) return // what was written stays, with the reason above the buttons
    keep(boardId, null)
    toast(L('ui.flow.project.made'))
    onDone(out.id)
  }
  const fact = (what: Fact, label: string, value: string | undefined, icon: ReactNode): ReactNode => (
    <span className={`fl-fact ${value ? 'is-set' : ''}`}>
      <button type="button" aria-haspopup="dialog" title={value ? label : undefined} onClick={(e) => setMenu({ what, from: e.currentTarget })}>{icon}<span>{value ?? label}</span></button>
      {value && <button type="button" className="fl-fact-x" aria-label={L('ui.flow.new.takeOff', { what: label })} onClick={() => set({ [what]: undefined })}><FlIcon name="x" size={13} /></button>}
    </span>
  )
  const base = menu && { from: menu.from, view, onClose: () => setMenu(null) }
  return (
    <Dialog usage="flow_project_new" title={L('ui.flow.board.newProject')} onClose={onClose}
      foot={<>
        {failed && <p className="fl-err fl-new-err" role="alert">{failed}</p>}
        <Btn kind="quiet" run={onClose}>{L('ui.flow.common.cancel')}</Btn>
        <Btn kind="main" disabled={!d.name.trim()} run={create}>{L('ui.flow.project.create')}</Btn>
      </>}>
      <div className="fl-new">
        <textarea ref={name} className="fl-new-title" rows={1} value={d.name} maxLength={MAX_CARD_TITLE} placeholder={L('ui.flow.project.nameHint')} aria-label={L('ui.flow.project.name')} onChange={(e) => set({ name: e.target.value.replace(/\n/g, ' ') })} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), void create())} />
        <div className="fl-facts-row">
          {fact('dates', L('ui.flow.road.dates'), d.dates && spanText(d.dates, flowNow()), <Icon name="calendar" size={15} />)}
          {categories.length > 0 && fact('categoryId', L('ui.flow.filter.category'), category?.name, <i className="fl-dot" style={{ ['--c' as string]: category?.color ?? 'var(--fl-line2)' }} />)}
          {fact('lead', L('ui.flow.new.owner'), lead?.name, lead ? <Face who={lead} size={20} /> : <Icon name="user" size={15} />)}
        </div>
        <p className="fl-hint">{L('ui.flow.project.newHint')}</p>
      </div>
      {base && menu.what === 'dates' && <DatesPop from={menu.from} title={L('ui.flow.road.dates')} start={d.dates?.start} end={d.dates?.end} onPick={(x) => set({ dates: x })} onClose={base.onClose} />}
      {base && menu.what === 'categoryId' && <CategoryMenu {...base} title={L('ui.flow.filter.category')} value={d.categoryId} none={L('ui.flow.new.noCategory')} onPick={(id) => set({ categoryId: id ?? undefined })} />}
      {base && menu.what === 'lead' && <WhoMenu {...base} title={L('ui.flow.new.owner')} value={d.lead} none={L('ui.flow.common.nobody')} onPick={(id) => set({ lead: id ?? undefined })} />}
    </Dialog>
  )
}
