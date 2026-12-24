// What comes with a new card, as the person sees it, and the picker of a team document (newCardFiles.ts sends them).
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Doc } from '../../../../shared/docs'
import { call } from '../../rpc'
import { useDocs } from '../docs/useDocs'
import { Modal } from '../Modal'
import type { Given } from './newCardFiles'
import { CqIcon } from './ui'

export function Attached({ list }: { list: Given[] }): ReactNode {
  if (!list.length) return null
  return (
    <>
      <ul className="cq-nc-files">
        {list.map((g) => (
          <li key={g.key} className={`${g.url ? 'is-pic' : ''} ${g.sending ? 'is-sending' : ''} ${g.error ? 'is-bad' : ''}`} title={g.error ?? g.name} aria-busy={g.sending}>
            {g.url ? <img src={g.url} alt={g.name} /> : <><span className="cq-doc-i"><CqIcon name="doc" size={18} /></span><span className="cq-nc-fn">{g.name}</span></>}
            {g.sending && <span className="cq-nc-spin" role="status" aria-label={L('ui.newCard.sendingName', { name: g.name })} />}
            <button type="button" className="cq-icon" aria-label={L('ui.newCard.takeOff', { name: g.name })} onClick={g.remove}><CqIcon name="x" size={13} /></button>
          </li>
        ))}
      </ul>
      {list.filter((g) => g.error).map((g) => (
        <p key={g.key} className="cq-nc-ferr" role="alert">
          <span>{g.error!.includes(g.name) ? g.error : `${g.name}: ${g.error}`}</span>
          {g.retry && <button type="button" className="cq-link" onClick={g.retry}>{L('ui.cards.tryAgain')}</button>}
        </p>
      ))}
    </>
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
    <Modal usage="board_card_new" title={L('ui.newCard.pickDocument')} onClose={onClose} className="cq-dlg">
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
