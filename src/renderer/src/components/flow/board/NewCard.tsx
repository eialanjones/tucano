// A new card. The title comes first and is enough; what else is known about it is one press away, and nothing else asks
// to be filled. What came from the filters is already chosen.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../../../../shared/cards'
import type { FlowDone } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { toast, useStore } from '../../../store'
import { act } from '../../../store/flow'
import { Icon } from '../../ui'
import { useAttach } from '../Docs'
import { Face, useWho } from '../Face'
import { FieldInput } from '../FieldInput'
import { CategoryMenu, DateMenu, ProjectMenu, StageMenuList, TypeMenu, WhoMenu } from '../pickers'
import type { NewCardProps } from '../props'
import { FlIcon, Glyph, StageMark } from '../symbols'
import { announce, Btn, Dialog, fit } from '../ui'
import { dayWords, startOf } from '../when'
import { listWords } from '../words'
import { matcher } from './filter'
import { asTile, begun, firstDraft, keep, toCreate, type Draft } from './newDraft'
import { NewDocs } from './NewDocs'
import { NewSteps } from './NewSteps'

type Fact = 'stageId' | 'lead' | 'projectId' | 'due' | 'typeId' | 'categoryId'
type Part = 'description' | 'steps' | 'docs' | 'fields'

export function NewCard({ view, from, stageId, projectId, onClose, onDone }: NewCardProps): ReactNode {
  const { board } = view
  const you = useStore((s) => s.you)
  const who = useWho(view.names)
  const [first] = useState(() => firstDraft(view, { filters: from, you, ...(stageId ? { stageId } : {}), ...(projectId ? { projectId } : {}) }))
  const [d, setDraft] = useState(first.draft)
  const latest = useRef(d) // a field that closes with the window hands over what was typed when nothing is drawn any more
  latest.current = d
  const [files, setFiles] = useState<File[]>([])
  const [shown, setShown] = useState<Set<Part>>(() => new Set([...(first.draft.description ? ['description' as const] : []), ...(first.draft.steps.length ? ['steps' as const] : []), ...(first.draft.docs.length ? ['docs' as const] : [])]))
  const [menu, setMenu] = useState<{ what: Fact; from: Element } | null>(null)
  const [again, setAgain] = useState(false)
  const [made, setMade] = useState<string>()
  const [failed, setFailed] = useState<string>()
  const title = useRef<HTMLTextAreaElement>(null)
  const form = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const attach = useAttach()
  const [into, setInto] = useState<ReadonlyMap<File, string>>(new Map()) // the files that go to a folder of the team
  const set = (o: Partial<Draft>): void => (setMade(undefined), setDraft((x) => ({ ...x, ...o })))
  useEffect(() => keep(board.id, d), [board.id, d])
  useEffect(() => fit(title.current), [d.title])
  useEffect(() => title.current?.focus(), [])

  const stage = board.stages.find((s) => s.id === d.stageId) ?? board.stages[0]!
  const project = view.projects.find((p) => p.id === d.projectId)
  const category = board.categories.find((c) => c.id === d.categoryId)
  const type = board.types.find((t) => t.id === d.typeId)
  const lead = d.lead ? who(d.lead) : undefined
  const open = (p: Part): boolean => shown.has(p) || (p === 'fields' && stage.need.length > 0)
  const show = (p: Part): void => setShown((s) => new Set([...s, p]))
  const came = first.came.flatMap((k) => (k === 'lead' && lead ? [lead.me ? L('ui.flow.tile.withYou') : lead.name] : k === 'projectId' && project ? [project.name] : k === 'categoryId' && category ? [category.name] : k === 'typeId' && type ? [type.name] : k === 'fields' ? Object.entries(first.blank.fields).filter(([id, v]) => d.fields[id] === v).flatMap(([id]) => board.fields.find((f) => f.id === id)?.name ?? []) : []))

  const create = async (thenOpen: boolean): Promise<void> => {
    if (busy.current || !d.title.trim()) return void title.current?.focus()
    // What isn't a number is still written there, with the reason under it: the card isn't made without it.
    const wrong = form.current?.querySelector('.fl-new-fields .fl-err')
    if (wrong) return void wrong.parentElement?.querySelector('input')?.focus()
    busy.current = true
    setFailed(undefined)
    const hidden = !matcher(view, from, null, you)(asTile(d, you))
    const name = d.title.trim()
    const out = await act<FlowDone>(() => call('flowCreateCard', toCreate(board.id, d)), { board: board.id, quiet: true, onFail: setFailed })
    busy.current = false
    if (!out?.id) return // everything stays where it is, with the reason above the buttons
    keep(board.id, null)
    if (files.length) void attach.send({ cardId: out.id }, files, into)
    if (hidden && !thenOpen) toast(L('ui.flow.new.madeHidden'))
    if (!again || thenOpen) {
      if (!hidden && !thenOpen) toast(L('ui.flow.new.made'), { label: L('ui.flow.common.open'), run: () => onDone(out.id!, true) }, true)
      return onDone(out.id, thenOpen)
    }
    // The next one starts from the same facts: only what was written goes.
    setDraft((x) => ({ ...x, title: '', description: '', steps: [], docs: [] }))
    setFiles([])
    setShown(new Set())
    setMade(name)
    announce(L('ui.flow.new.madeNamed', { name }))
    title.current?.focus()
  }

  // The fields hand over what was typed when they are left: from the keyboard they are left first.
  const now = useRef(create)
  now.current = create
  const byKey = async (): Promise<void> => {
    const at = document.activeElement as HTMLElement | null
    flushSync(() => at?.blur())
    await now.current(false)
    if (document.activeElement === document.body) at?.focus() // refused: back where they were writing
  }

  const throwAway = (): void => {
    keep(board.id, null)
    setDraft(first.blank)
    setFiles([])
    setShown(new Set())
    setMade(undefined)
    setFailed(undefined)
    title.current?.focus()
  }

  const fact = (what: Fact, label: string, value: ReactNode | undefined, icon: ReactNode, off?: () => void): ReactNode => (
    <span className={`fl-fact ${value ? 'is-set' : ''}`}>
      <button type="button" aria-haspopup="menu" aria-expanded={menu?.what === what} aria-label={value ? undefined : label} title={value ? label : undefined} onClick={(e) => setMenu({ what, from: e.currentTarget })}>{icon}<span>{value ?? label}</span></button>
      {value && off && <button type="button" className="fl-fact-x" aria-label={L('ui.flow.new.takeOff', { what: label })} onClick={off}><FlIcon name="x" size={13} /></button>}
    </span>
  )
  const base = menu && { from: menu.from, view, onClose: () => setMenu(null) }
  const adds: [Part, string][] = [['description', L('ui.flow.new.description')], ['steps', L('ui.flow.new.steps')], ['docs', L('ui.flow.new.documents')], ...(board.fields.length ? [['fields', L('ui.flow.new.fields')] as [Part, string]] : [])]
  const closed = adds.filter(([p]) => !open(p))
  const dirty = begun(d) || files.length > 0

  return (
    <Dialog usage="flow_card_new" title={L('ui.flow.board.newCard')} onClose={onClose}
      foot={<>
        {failed && <p className="fl-err fl-new-err" role="alert">{failed}</p>}
        <label className="fl-again"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />{L('ui.flow.new.again')}</label>
        <span className="fl-gap" />
        {dirty && <Btn kind="quiet" run={throwAway}>{L('ui.flow.new.discard')}</Btn>}
        <Btn disabled={!d.title.trim()} run={() => create(true)}>{L('ui.flow.new.createOpen')}</Btn>
        <Btn kind="main" disabled={!d.title.trim()} run={() => create(false)}>{L('ui.flow.new.create')}</Btn>
      </>}>
      <div className="fl-new" ref={form} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), void byKey())}>
        <textarea ref={title} className="fl-new-title" rows={1} value={d.title} maxLength={MAX_CARD_TITLE} placeholder={L('ui.flow.new.title')} aria-label={L('ui.flow.new.titleLabel')} onChange={(e) => set({ title: e.target.value.replace(/\n/g, ' ') })} onKeyDown={(e) => e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing && (e.preventDefault(), void create(false))} />
        {made ? <p className="fl-new-made" role="status"><FlIcon name="check" size={15} />{L('ui.flow.new.madeNamed', { name: made })}</p> : came.length > 0 && <p className="fl-hint">{L('ui.flow.new.startsWith', { what: listWords(came) })}</p>}
        <div className="fl-facts-row">
          {fact('stageId', L('ui.flow.new.stage'), stage.name, <StageMark index={board.stages.indexOf(stage)} of={board.stages.length} done={stage.done} color={stage.color} />)}
          {fact('lead', L('ui.flow.new.owner'), lead?.name, lead ? <Face who={lead} size={20} /> : <Icon name="user" size={15} />, () => set({ lead: undefined }))}
          {view.projects.length > 0 && fact('projectId', L('ui.flow.filter.project'), project?.name, project ? <i className="fl-dot" style={{ ['--c' as string]: board.categories.find((c) => c.id === project.categoryId)?.color ?? 'var(--text-3)' }} /> : <FlIcon name="flag" size={15} />, () => set({ projectId: undefined }))}
          {fact('due', L('ui.flow.new.due'), d.due && dayWords(startOf(d.due), view.at), <Icon name="calendar" size={15} />, () => set({ due: undefined }))}
          {board.types.length > 0 && fact('typeId', L('ui.flow.filter.type'), type?.name, type ? <Glyph icon={type.icon} size={18} /> : <Icon name="spark" size={15} />, () => set({ typeId: undefined }))}
          {board.categories.length > 0 && !project?.categoryId && fact('categoryId', L('ui.flow.filter.category'), category?.name, <i className="fl-dot" style={{ ['--c' as string]: category?.color ?? 'var(--fl-line2)' }} />, () => set({ categoryId: undefined }))}
          <span className={`fl-fact ${d.urgent ? 'is-set is-urgent' : ''}`}><button type="button" aria-pressed={!!d.urgent} onClick={() => set({ urgent: !d.urgent })}><Icon name="up" size={15} /><span>{L('ui.flow.tile.urgent')}</span></button></span>
        </div>
        {lead?.agent && !stage.done && <p className="fl-hint">{L('ui.flow.new.agentStarts', { agent: lead.name })}</p>}

        {open('description') && <label className="fl-new-part"><span>{L('ui.flow.new.description')}</span><textarea ref={fit} autoFocus={!first.draft.description} rows={3} value={d.description} maxLength={MAX_CARD_TEXT} placeholder={L('ui.flow.new.descriptionHint')} onChange={(e) => (fit(e.currentTarget), set({ description: e.target.value }))} /></label>}
        {open('steps') && <div className="fl-new-part"><span>{L('ui.flow.new.steps')}</span><NewSteps steps={d.steps} onSteps={(steps) => set({ steps })} /></div>}
        {open('docs') && <div className="fl-new-part"><span>{L('ui.flow.new.documents')}</span><NewDocs docs={d.docs} files={files} onDocs={(docs) => set({ docs })} into={into} onFiles={setFiles} onInto={(f, id) => setInto((m) => new Map(m).set(f, id))} /></div>}
        {open('fields') && (
          <div className="fl-new-fields">
            {[...board.fields].sort((a, b) => Number(stage.need.includes(b.id)) - Number(stage.need.includes(a.id))).map((f) => (
              <div key={f.id} className="fl-new-part">
                <span>{f.name}{stage.need.includes(f.id) && <small>{L('ui.flow.new.needed', { stage: stage.name })}</small>}</span>
                <FieldInput field={f} value={d.fields[f.id]} view={view} onChange={(v) => {
                  const { [f.id]: _, ...rest } = latest.current.fields
                  latest.current = { ...latest.current, fields: v === null ? rest : { ...rest, [f.id]: v } }
                  setDraft(latest.current)
                  keep(board.id, latest.current)
                  return true
                }} />
              </div>
            ))}
          </div>
        )}
        {closed.length > 0 && <div className="fl-new-adds">{closed.map(([p, label]) => <Btn key={p} kind="quiet" small icon={<FlIcon name="plus" size={15} />} run={() => show(p)}>{label}</Btn>)}</div>}
      </div>
      {base && menu.what === 'stageId' && <StageMenuList {...base} title={L('ui.flow.new.stage')} value={d.stageId} onPick={(id) => set({ stageId: id })} />}
      {base && menu.what === 'lead' && <WhoMenu {...base} title={L('ui.flow.new.owner')} value={d.lead} none={L('ui.flow.common.nobody')} first={stage.people} onPick={(id) => set({ lead: id ?? undefined })} />}
      {base && menu.what === 'projectId' && <ProjectMenu {...base} title={L('ui.flow.filter.project')} value={d.projectId} none={L('ui.flow.filter.noProject')} onPick={(id) => set({ projectId: id ?? undefined })} />}
      {base && menu.what === 'typeId' && <TypeMenu {...base} title={L('ui.flow.filter.type')} value={d.typeId} none={L('ui.flow.filter.noType')} onPick={(id) => set({ typeId: id ?? undefined })} />}
      {base && menu.what === 'categoryId' && <CategoryMenu {...base} title={L('ui.flow.filter.category')} value={d.categoryId} none={L('ui.flow.new.noCategory')} onPick={(id) => set({ categoryId: id ?? undefined })} />}
      {base && menu.what === 'due' && <DateMenu from={menu.from} title={L('ui.flow.new.due')} value={d.due} clear={L('ui.flow.common.clear')} onPick={(day) => set({ due: day ?? undefined })} onClose={() => setMenu(null)} />}
    </Dialog>
  )
}
