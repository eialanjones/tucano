// A new card in two moments: the person writes it their own way (or says it), and the app puts it as a card to check,
// with its subtasks and who does each. Everything can be changed before it exists; nothing starts by itself.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, type Priority } from '../../../../shared/cards'
import { MAX_TASK_TITLE } from '../../../../shared/types'
import { call } from '../../rpc'
import { useStore } from '../../store'
import { useDictation, VoiceButton } from '../Conversation'
import { confirmDialog } from '../Dialogs'
import { Modal } from '../Modal'
import { likeCard, makeCard, putInCard, type NewSub } from './actions'
import { dueWords, projectColor, type Board } from './model'
import { CqIcon, Face, fit, Menu, menuFrom, PriorityMenu, type MenuAt } from './ui'
import type { CardsData } from './useCards'

type Row = NewSub & { key: number }
let rowKey = 0
const row = (s: NewSub = { title: '' }): Row => ({ ...s, key: ++rowKey })
const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const endOf = (day: string): number => new Date(`${day}T18:00:00`).getTime()

export function NewCard({ b, data, project, onClose, onDone }: { b: Board; data: CardsData; project: string; onClose: () => void; onDone: (cardId: string) => void }): ReactNode {
  const [step, setStep] = useState<'say' | 'making' | 'check'>('say')
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const [title, setTitle] = useState('')
  const [why, setWhy] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [epicId, setEpicId] = useState(project)
  const [priority, setPriority] = useState<Priority>(2)
  const [due, setDue] = useState('')
  const [busy, setBusy] = useState(false)
  const turn = useRef(0) // leaving while it is being put together drops that answer
  const words = useRef<HTMLTextAreaElement>(null)
  const [voice, controls] = useDictation((t) => (setText((was) => (was.trim() ? `${was.trimEnd()} ${t}` : t)), words.current?.focus()), setNote, 'new-card')
  useEffect(() => fit(words.current), [text, step])

  const make = async (): Promise<void> => {
    if (!text.trim()) return void words.current?.focus()
    const mine = ++turn.current
    setNote('')
    setStep('making')
    try {
      const d = await call('draftCard', { text: text.trim(), today: dayOf(new Date()) })
      if (mine !== turn.current) return
      setTitle(d.title)
      setWhy(d.description)
      setRows((d.subtasks.length ? d.subtasks : [{ title: d.title }]).map(row))
      if (d.epicId) setEpicId(d.epicId)
      setPriority(d.priority)
      setDue(d.due ?? '')
      setStep('check')
    } catch {
      if (mine !== turn.current) return
      setNote(L('ui.newCard.couldntMake'))
      setStep('say')
    }
  }
  // Without the app's help: the same card, empty, with what was written as its title.
  const byHand = (): void => {
    setTitle(text.trim().split('\n')[0]!.slice(0, MAX_CARD_TITLE))
    setRows([row()])
    setStep('check')
  }
  const back = (): void => {
    turn.current++
    setStep('say')
  }
  const filled = rows.filter((r) => r.title.trim())
  const agents = [...new Set(filled.flatMap((r) => r.agentId ?? []))]
  const create = async (start: boolean): Promise<void> => {
    if (busy || !title.trim()) return
    setBusy(true)
    const id = await makeCard({ title: title.trim(), description: why.trim(), epicId, priority, ...(due ? { dueAt: endOf(due) } : {}), subtasks: filled.map(({ key: _k, ...s }) => ({ ...s, title: s.title.trim() })), start })
    setBusy(false)
    if (id) (onClose(), onDone(id))
  }
  const like = step === 'check' ? likeCard(title.trim(), b.views) : undefined
  const askClose = async (): Promise<void> => {
    if (busy) return
    if ((text.trim() || title.trim()) && !(await confirmDialog({ title: L('ui.cards.discardCardTitle'), body: L('ui.cards.discardCardBody'), confirm: L('ui.cards.discard') }))) return
    onClose()
  }
  const go = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), step === 'say' ? void make() : step === 'check' && void create(agents.length > 0))
  }
  return (
    <Modal title={L('ui.cards.newCard')} variant="form" onClose={askClose} className={`cq-nc is-${step}`}>
      <div className="cq cq-nc-in" onKeyDown={go}>
        <button type="button" className="cq-icon cq-nc-x" aria-label={L('ui.cards.close')} onClick={() => void askClose()}><CqIcon name="x" size={20} /></button>
        {step === 'say' && (
          <>
            <h2>{L('ui.cards.whatNeedsDoing')}</h2>
            <p className="cq-nc-sub">{L('ui.newCard.yourWay')}</p>
            <div className="cq-nc-say">
              <textarea ref={words} autoFocus rows={5} value={text} maxLength={MAX_CARD_TEXT} aria-label={L('ui.cards.whatNeedsDoing')} placeholder={L('ui.newCard.example')} onChange={(e) => setText(e.target.value)} />
              <VoiceButton controls={controls} state={voice} />
            </div>
            {note && <p className="cq-err" role="alert">{note}</p>}
            <footer>
              <button type="button" className="cq-link" onClick={byHand}>{L('ui.newCard.byHand')}</button>
              <span className="cq-gap" />
              <button type="button" className="cq-btn is-ink is-big" disabled={!text.trim()} onClick={() => void make()}>{L('ui.newCard.make')}</button>
            </footer>
          </>
        )}
        {step === 'making' && (
          <>
            <h2 role="status">{L('ui.newCard.making')}</h2>
            <p className="cq-nc-quote">{text.trim()}</p>
            <div className="cq-nc-ghost" aria-hidden="true"><i /><i /><i /><i /></div>
            <footer><button type="button" className="cq-btn is-ghost" onClick={back}>{L('ui.newCard.back')}</button></footer>
          </>
        )}
        {step === 'check' && (
          <>
            {text.trim() && <p className="cq-nc-from"><span>{text.trim()}</span><button type="button" className="cq-link" onClick={back}>{L('ui.newCard.change')}</button></p>}
            <Check {...{ data, title, setTitle, why, setWhy, rows, setRows, epicId, setEpicId, priority, setPriority, due, setDue }} now={b.now} />
            {like && (
              <div className="cq-like" role="status">
                <span><b>{L('ui.cards.similarCardExists')}</b><small>{like.title}</small></span>
                <button type="button" className="cq-btn is-sm" disabled={busy} onClick={() => void putInCard(like, filled.length ? filled.map((r) => r.title.trim()) : [title.trim()], why.trim(), '').then((r) => r && (onClose(), onDone(r.id)))}>{L('ui.cards.putThereAsSubtask')}</button>
              </div>
            )}
            <footer>
              <span className="cq-nc-sum">{agents.length > 0 && <span className="cq-faces">{agents.slice(0, 5).map((id) => <Face key={id} id={id} data={data} />)}</span>}{agents.length ? L('ui.newCard.onlyWhenYouSay') : L('ui.newCard.noAgentYet')}</span>
              <span className="cq-gap" />
              {agents.length > 0 && <button type="button" className="cq-btn is-ghost" disabled={busy || !title.trim()} onClick={() => void create(false)}>{L('ui.newCard.onlyCreate')}</button>}
              <button type="button" className="cq-btn is-ink is-big" disabled={busy || !title.trim()} onClick={() => void create(agents.length > 0)}>{busy ? L('ui.cards.creating') : agents.length ? L('ui.newCard.createAndStart') : L('ui.cards.createCard')}</button>
            </footer>
          </>
        )}
      </div>
    </Modal>
  )
}

interface CheckProps {
  data: CardsData
  now: number
  title: string
  setTitle: (t: string) => void
  why: string
  setWhy: (t: string) => void
  rows: Row[]
  setRows: (r: Row[]) => void
  epicId: string
  setEpicId: (id: string) => void
  priority: Priority
  setPriority: (p: Priority) => void
  due: string
  setDue: (d: string) => void
}
function Check({ data, now, title, setTitle, why, setWhy, rows, setRows, epicId, setEpicId, priority, setPriority, due, setDue }: CheckProps): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const focus = useRef<number | null>(null)
  useEffect(() => {
    box.current?.querySelectorAll('textarea').forEach((t) => fit(t))
    if (focus.current === null) return
    box.current?.querySelector<HTMLElement>(`[data-row='${focus.current}'] textarea`)?.focus()
    focus.current = null
  })
  const project = data.epics.find((e) => e.id === epicId)
  const change = (key: number, c: Partial<Row>): void => setRows(rows.map((r) => (r.key === key ? { ...r, ...c } : r)))
  const addAfter = (i: number): void => {
    if (rows.length >= MAX_CARD_TASKS) return
    const r = row(rows[i]?.agentId ? { title: '', agentId: rows[i]!.agentId! } : { title: '' })
    focus.current = r.key
    setRows([...rows.slice(0, i + 1), r, ...rows.slice(i + 1)])
  }
  const remove = (i: number): void => {
    if (rows.length === 1) return change(rows[0]!.key, { title: '' })
    focus.current = rows[Math.max(0, i - 1)]!.key === rows[i]!.key ? rows[1]!.key : rows[i - 1]!.key
    setRows(rows.filter((_, x) => x !== i))
  }
  const who = (el: Element, r: Row): void => {
    const set = (c: { agentId?: string; personId?: string }): void => {
      const { agentId: _a, personId: _p, ...rest } = r
      setRows(rows.map((x) => (x.key === r.key ? { ...rest, ...c } : x)))
    }
    setMenu(
      menuFrom(el, L('ui.cards.whoDoesIt'), [
        ...data.team.map((a) => ({ key: a.id, label: a.name, note: a.role, icon: <Face id={a.id} data={data} />, checked: r.agentId === a.id, run: () => set({ agentId: a.id }) })),
        ...people.map((p) => ({ key: p.id, label: p.id === you ? L('ui.cards.you') : data.name(p.id), icon: <Face id={p.id} data={data} />, checked: r.personId === p.id, run: () => set({ personId: p.id }) })),
        { key: 'none', label: L('ui.cards.chooseLater'), checked: !r.agentId && !r.personId, run: () => set({}) }
      ])
    )
  }
  return (
    <div className="cq-nc-check" ref={box}>
      <textarea className="cq-title" rows={1} autoFocus={!title} value={title} maxLength={MAX_CARD_TITLE} placeholder={L('ui.newCard.titleHint')} aria-label={L('ui.newCard.title')} onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} />
      <textarea className="cq-nc-why" rows={1} value={why} maxLength={MAX_CARD_TEXT} placeholder={L('ui.cards.descriptionHint')} aria-label={L('ui.cards.descriptionOptional')} onChange={(e) => setWhy(e.target.value)} />
      <div className="cq-nc-props">
        <label className="cq-prop">
          <span className="cq-label" style={{ ['--l' as string]: projectColor(project?.id) }}>{project?.title ?? L('ui.cards.noProject')}</span>
          <CqIcon name="chev" size={13} />
          <select value={epicId} aria-label={L('ui.cards.project')} onChange={(e) => setEpicId(e.target.value)}>
            <option value="">{L('ui.cards.noProject')}</option>
            {data.epics.filter((e) => e.state !== 'done').map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </label>
        <PriorityMenu className="is-full" value={priority} title={L('ui.cards.cardPriority')} onPick={setPriority} />
        <label className="cq-prop">
          <CqIcon name="clock" size={14} />
          <span>{due ? dueWords(endOf(due), now) : L('ui.newCard.noDue')}</span>
          <input type="date" value={due} min={dayOf(new Date())} aria-label={L('ui.newCard.due')} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <h3>{L('ui.cards.subtasks')}<small>{rows.filter((r) => r.title.trim()).length || ''}</small></h3>
      <ol className="cq-list">
        {rows.map((r, i) => (
          <li key={r.key} data-row={r.key}>
            <b aria-hidden="true">{i + 1}</b>
            <textarea rows={1} value={r.title} maxLength={MAX_TASK_TITLE} aria-label={L('ui.newCard.subtaskN', { n: i + 1 })} placeholder={L('ui.newCard.subtaskHint')} onChange={(e) => change(r.key, { title: e.target.value.replace(/\n/g, ' ') })} onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return
              if (e.key === 'Enter') (e.preventDefault(), addAfter(i))
              else if (e.key === 'Backspace' && !r.title && rows.length > 1) (e.preventDefault(), remove(i))
            }} />
            <button type="button" className={`cq-chip ${r.agentId || r.personId ? '' : 'is-none'}`} aria-haspopup="menu" onClick={(e) => who(e.currentTarget, r)}>
              <Face id={r.agentId ?? r.personId} data={data} size={20} />
              <span>{r.personId === you ? L('ui.cards.you') : r.agentId || r.personId ? data.first((r.agentId ?? r.personId)!) : L('ui.newCard.who')}</span>
            </button>
            <button type="button" className="cq-icon" aria-label={L('ui.newCard.removeN', { n: i + 1 })} onClick={() => remove(i)}><CqIcon name="x" size={15} /></button>
          </li>
        ))}
      </ol>
      <button type="button" className="cq-fold cq-nc-add" onClick={() => addAfter(rows.length - 1)}><CqIcon name="plus" />{L('ui.newCard.addSubtask')}</button>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
