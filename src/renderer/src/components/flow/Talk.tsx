// Comments of a card, or the news of a project: oldest first, the last few in sight, one field to write.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_NOTE } from '../../../../shared/cards'
import type { FlowNames, FlowTalkRow } from '../../../../shared/flow/view'
import { call } from '../../rpc'
import { getState } from '../../store'
import { act, flowNow, useNow, type Act } from '../../store/flow'
import { confirmDialog } from '../Dialogs'
import type { Place } from './Docs'
import { Face, useWho } from './Face'
import { FlIcon } from './symbols'
import { announce, Btn, fit, Linked, Menu, menuFrom, type MenuAt } from './ui'
import { agoWords } from './when'

const inPlace = (at: Place, to: (rows: FlowTalkRow[]) => FlowTalkRow[]): Pick<Act<never>, 'card' | 'project'> =>
  'projectId' in at ? { project: { id: at.projectId, to: (p) => ({ ...p, talk: to(p.talk) }) } } : { card: { id: at.cardId, to: (c) => ({ ...c, talk: to(c.talk) }) } }

// What was being written stays when its window closes, until it is sent.
const drafts = new Map<string, string>()

export function Talk({ at, rows, names, readOnly, label, placeholder, keep = 5 }: { at: Place; rows: FlowTalkRow[]; names: FlowNames; readOnly?: boolean; label: string; placeholder: string; keep?: number }): ReactNode {
  const key = JSON.stringify(at)
  const now = useNow()
  const who = useWho(names)
  const [text, setText] = useState(() => drafts.get(key) ?? '')
  const [all, setAll] = useState(false)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => fit(area.current), [text])
  const write = (v: string): void => {
    setText(v)
    if (v.trim()) drafts.set(key, v)
    else drafts.delete(key)
  }

  const own = 'stepId' in at && at.stepId ? rows.filter((r) => r.stepId === at.stepId) : rows
  const list = all ? own : own.slice(-keep)
  const send = async (): Promise<void> => {
    const words = text.trim()
    if (!words) return
    write('')
    const row: FlowTalkRow = { id: `new-${crypto.randomUUID()}`, at: flowNow(), by: getState().you, text: words, own: true, ...('stepId' in at && at.stepId ? { stepId: at.stepId } : {}) }
    const there = (r: FlowTalkRow): boolean => !!r.own && r.text === words && r.at > row.at - 60_000
    const done = await act(() => call('flowComment', { ...at, text: words }), inPlace(at, (t) => (t.some(there) ? t : [...t, row])))
    if (done) announce(L('ui.flow.talk.sent'))
    else write([words, drafts.get(key)].filter(Boolean).join('\n')) // it didn't go: the words come back, before what was begun since
  }
  const save = async (r: FlowTalkRow, words: string): Promise<void> => {
    if (words && words !== r.text && !(await act(() => call('flowEditComment', { noteId: r.id, text: words }), inPlace(at, (t) => t.map((x) => (x.id === r.id ? { ...x, text: words } : x)))))) return
    setEditing(null)
  }
  const remove = async (r: FlowTalkRow): Promise<void> => {
    if (!(await confirmDialog({ title: L('ui.flow.talk.removeAsk'), confirm: L('ui.flow.common.delete'), danger: true }))) return
    await act(() => call('flowRemoveComment', { noteId: r.id }), inPlace(at, (t) => t.filter((x) => x.id !== r.id)))
  }
  if (readOnly && !own.length) return <p className="fl-none">{L('ui.flow.talk.none')}</p>
  return (
    <div className="fl-talk">
      {own.length > list.length && <button type="button" className="fl-link" onClick={() => setAll(true)}>{L('ui.flow.talk.earlier', { n: own.length - list.length })}</button>}
      {list.length > 0 && (
        <ol aria-label={label}>
          {list.map((r) => (
            <li key={r.id}>
              <Face who={who(r.by)} size={28} />
              <div>
                <p className="fl-talk-h"><b>{who(r.by).name}</b><small>{agoWords(r.at, now)}</small></p>
                {editing === r.id ? <Editing text={r.text} label={label} onSave={(v) => save(r, v)} onCancel={() => setEditing(null)} /> : <p className="fl-talk-t"><Linked text={r.text} /></p>}
              </div>
              {r.own && !readOnly && editing !== r.id && !r.id.startsWith('new-') && (
                <Btn kind="quiet" small menu icon={<FlIcon name="dots" />} label={L('ui.flow.talk.more')} run={(el) => setMenu(menuFrom(el, L('ui.flow.talk.yours'), [
                  { key: 'edit', label: L('ui.flow.common.edit'), run: () => setEditing(r.id) },
                  { key: 'delete', label: L('ui.flow.common.delete'), danger: true, run: () => void remove(r) }
                ]))} />
              )}
            </li>
          ))}
        </ol>
      )}
      {!readOnly && (
        <div className="fl-say">
          <textarea ref={area} rows={1} value={text} maxLength={MAX_CARD_NOTE} placeholder={placeholder} aria-label={placeholder} onChange={(e) => write(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), void send())} />
          {text.trim() && <Btn kind="main" small run={send}>{L('ui.flow.common.send')}</Btn>}
        </div>
      )}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

function Editing({ text, label, onSave, onCancel }: { text: string; label: string; onSave: (v: string) => Promise<void>; onCancel: () => void }): ReactNode {
  const [v, setV] = useState(text)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => fit(area.current), [v])
  return (
    <div className="fl-say" data-own-esc>
      <textarea ref={area} autoFocus rows={1} value={v} maxLength={MAX_CARD_NOTE} aria-label={label} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Escape') (e.stopPropagation(), onCancel())
        else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), void onSave(v.trim()))
      }} />
      <div className="fl-row">
        <Btn kind="main" small disabled={!v.trim()} run={() => onSave(v.trim())}>{L('ui.flow.common.save')}</Btn>
        <Btn kind="quiet" small run={onCancel}>{L('ui.flow.common.cancel')}</Btn>
      </div>
    </div>
  )
}
