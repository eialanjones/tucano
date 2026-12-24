// What comes with a new card before it exists: pictures and files from the person, documents the team already has.
// Kept on the screen only; they are stored when the card is made (actions.ts makeCard).
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Doc } from '../../../../shared/docs'
import { call } from '../../rpc'
import { refusalFor } from '../docs/upload'
import { useDocs } from '../docs/useDocs'
import { Modal } from '../Modal'
import { CqIcon } from './ui'

export interface Given {
  key: number
  name: string
  url?: string // a picture, to be seen
  data?: string // base64: from the person
  docId?: string // one of the team's
}
const MAX_GIVEN = 8
const PICTURE = /\.(png|jpe?g|gif|webp)$/i
let last = 0

export function useGiven(say: (note: string) => void): { list: Given[]; over: boolean; setOver: (on: boolean) => void; addFiles: (files: File[]) => void; addDoc: (d: Doc) => void; remove: (key: number) => void } {
  const [list, setList] = useState<Given[]>([])
  const [over, setOver] = useState(false)
  const add = (g: Omit<Given, 'key'>): void => setList((was) => (was.length >= MAX_GIVEN ? was : [...was, { ...g, key: ++last }]))
  const addFiles = (files: File[]): void => {
    say(files.flatMap((f) => refusalFor(f) ?? []).join(' '))
    for (const f of files.filter((x) => !refusalFor(x))) {
      const r = new FileReader()
      r.onload = () => add({ name: f.name, data: String(r.result).split(',')[1] ?? '', ...(PICTURE.test(f.name) ? { url: String(r.result) } : {}) })
      r.readAsDataURL(f)
    }
  }
  return { list, over, setOver, addFiles, addDoc: (d) => add({ name: d.name, docId: d.id }), remove: (key) => setList((was) => was.filter((g) => g.key !== key)) }
}

export function Attached({ list, onRemove }: { list: Given[]; onRemove: (key: number) => void }): ReactNode {
  if (!list.length) return null
  return (
    <ul className="cq-nc-files">
      {list.map((g) => (
        <li key={g.key} className={g.url ? 'is-pic' : ''} title={g.name}>
          {g.url ? <img src={g.url} alt={g.name} /> : <><span className="cq-doc-i"><CqIcon name="doc" size={18} /></span><span className="cq-nc-fn">{g.name}</span></>}
          <button type="button" className="cq-icon" aria-label={L('ui.newCard.takeOff', { name: g.name })} onClick={() => onRemove(g.key)}><CqIcon name="x" size={13} /></button>
        </li>
      ))}
    </ul>
  )
}

export function PickDocument({ has, onPick, onClose }: { has: string[]; onPick: (d: Doc) => void; onClose: () => void }): ReactNode {
  const { tree, loading } = useDocs()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Doc[] | null>(null)
  useEffect(() => {
    if (!q.trim()) return setHits(null)
    let alive = true
    const wait = setTimeout(() => void call('docSearch', { q: q.trim() }).then((r) => alive && setHits(r.map((h) => h.doc)), () => alive && setHits([])), 200)
    return () => {
      alive = false
      clearTimeout(wait)
    }
  }, [q])
  const recent = [...(tree?.docs ?? [])].filter((d) => !d.trashedAt).sort((a, b) => b.updatedAt - a.updatedAt)
  const list = (hits ?? recent).filter((d) => !has.includes(d.id)).slice(0, 6)
  return (
    <Modal title={L('ui.newCard.pickDocument')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <label className="cq-field">
          <CqIcon name="search" />
          <input autoFocus value={q} placeholder={L('ui.cards.search')} aria-label={L('ui.newCard.pickDocument')} onChange={(e) => setQ(e.target.value)} />
        </label>
        {loading ? <div className="cq-skel-list" aria-busy="true"><i /><i /><i /></div> : !list.length ? <p className="cq-empty">{q ? L('ui.cards.nothingWithThatName') : L('ui.cards.noDocumentsYet')}</p> : (
          <div className="cq-doc-list">
            {list.map((d) => (
              <button key={d.id} type="button" className="cq-doc" onClick={() => onPick(d)}>
                <span className="cq-doc-i"><CqIcon name="doc" size={20} /></span>
                <span className="cq-doc-t"><b>{d.name}</b><small>{d.summary}</small></span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
