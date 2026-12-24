// A card's documents: the tiles, the chips of one subtask, adding (from the library, a link or the computer)
// and the sheet of one document. Taking one off the card never deletes the file.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { type Doc, type DocHit } from '../../../../shared/docs'
import type { CardDoc } from '../../../../shared/cards'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { toast } from '../../store'
import { downloadDoc } from '../docs/DocActions'
import { DocView } from '../docs/DocView'
import { ACCEPT, refusalFor } from '../docs/upload'
import { folderOf, kindWords, pathText, useAccessWords, useDocs } from '../docs/useDocs'
import { Modal } from '../Modal'
import { hang, said, unhang, type DocTarget } from './actions'
import type { CardView } from './model'
import { CqIcon, type CqIconName } from './ui'

const SHOWN = 4

const iconOf = (d: CardDoc): CqIconName => (d.kind === 'restricted' ? 'lock' : d.kind === 'link' ? 'link' : /\.(png|jpe?g|gif|webp|svg)$/i.test(d.name) ? 'image' : /\.(csv|xlsx?)$/i.test(d.name) ? 'table' : /\.html?$/i.test(d.name) ? 'page' : 'doc')
export const webUrl = (url: string): string | undefined => (/^https?:\/\//i.test(url.trim()) ? url.trim() : undefined)
const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
const day = (at: number): string => new Date(at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })
// The folder a document is in, by its folder id: the card keeps the folder's name, which the library does not check.
// Undefined when the library doesn't have the document: then the name is shown as text, with no lock.
const folderIdOf = (tree: { docs: Doc[] } | null | undefined, d: CardDoc): string | undefined => (d.kind === 'doc' ? tree?.docs.find((x) => x.id === d.docId)?.folderId : undefined)

function Tile({ d, shut, onOpen }: { d: CardDoc; shut: boolean; onOpen: (id: string) => void }): ReactNode {
  const name = d.kind === 'restricted' ? L('ui.cards.restrictedDocument') : d.name
  return (
    <button type="button" className={`cq-doc ${d.kind === 'restricted' ? 'is-shut' : ''}`} onClick={() => onOpen(d.id)}>
      <span className="cq-doc-i"><CqIcon name={iconOf(d)} size={20} /></span>
      <span className="cq-doc-t">
        <b>{name}</b>
        <small>{d.kind === 'link' ? hostOf(d.url) : d.kind === 'doc' ? d.summary || day(d.updatedAt) : L('ui.cards.noAccess')}</small>
      </span>
      {(shut || d.kind === 'restricted') && <span className="cq-lockt"><CqIcon name="lock" size={12} />{L('ui.cards.restricted')}</span>}
    </button>
  )
}

export function DocSection({ v, onAdd, onOpen }: { v: CardView; onAdd: () => void; onOpen: (id: string) => void }): ReactNode {
  const [all, setAll] = useState(false)
  const { tree } = useDocs()
  const shut = (d: CardDoc): boolean => {
    const fid = folderIdOf(tree, d)
    return !!tree && fid !== undefined && !tree.forAll.includes(fid)
  }
  const list = all ? v.docs : v.docs.slice(0, SHOWN)
  if (v.foreign && !v.docs.length) return null
  return (
    <section className="cq-docs" aria-label={L('ui.cards.documents')}>
      <h3>{L('ui.cards.documents')}{v.docs.length > 0 && <span>{v.docs.length}</span>}</h3>
      {list.length > 0 && <div className="cq-doc-grid">{list.map((d) => <Tile key={d.id} d={d} shut={shut(d)} onOpen={onOpen} />)}</div>}
      {v.docs.length > SHOWN && !all && <button className="cq-link" onClick={() => setAll(true)}>{L('ui.cards.seeOthers', { n: v.docs.length - SHOWN })}</button>}
      {!v.foreign && <button className="cq-btn is-ghost is-sm cq-doc-add" onClick={onAdd}><CqIcon name="plus" />{L('ui.cards.addDocument')}</button>}
    </section>
  )
}

export function DocChips({ v, t, onAdd, onOpen }: { v: CardView; t: Task; onAdd: () => void; onOpen: (id: string) => void }): ReactNode {
  const own = v.docs.filter((d) => 'taskId' in d && d.taskId === t.id)
  return (
    <div className="cq-chips">
      {own.map((d) => (
        <button key={d.id} className="cq-chip" onClick={() => onOpen(d.id)}>
          <CqIcon name={iconOf(d)} size={14} />
          <span>{d.kind === 'restricted' ? L('ui.cards.restricted') : d.name}</span>
        </button>
      ))}
      <button className="cq-chip is-add" onClick={onAdd}><CqIcon name="plus" size={14} />{L('ui.cards.document')}</button>
    </div>
  )
}

const base64 = (f: File): Promise<string> =>
  new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1] ?? '')
    r.onerror = () => rej(r.error ?? new Error('read'))
    r.readAsDataURL(f)
  })

// Files from the computer go in the way "Chegada" takes them (someone files them later), then hang on the card.
export function useAttach(): { sending: string[]; refused: string[]; send: (to: DocTarget, files: File[]) => Promise<void> } {
  const [sending, setSending] = useState<string[]>([])
  const [refused, setRefused] = useState<string[]>([])
  const send = async (to: DocTarget, files: File[]): Promise<void> => {
    const no = files.flatMap((f) => refusalFor(f) ?? [])
    const ok = files.filter((f) => !refusalFor(f))
    setRefused(no)
    no.forEach((why) => toast(why))
    setSending(ok.map((f) => f.name))
    const docs: { docId: string }[] = []
    for (const f of ok) {
      try {
        docs.push({ docId: (await call('docInboxAdd', { name: f.name, data: await base64(f) })).id })
      } catch (e) {
        const why = `${f.name}: ${said(e, L('ui.cards.couldntSendFile'))}`
        setRefused((r) => [...r, why])
        toast(why)
      }
      setSending((s) => s.filter((n) => n !== f.name))
    }
    if (docs.length) await hang(to, docs)
  }
  return { sending, refused, send }
}

export function AddDocDialog({ to, onClose }: { to: DocTarget; onClose: () => void }): ReactNode {
  const { tree, loading, error, retry } = useDocs()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<DocHit[] | null>(null)
  const [failed, setFailed] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const attach = useAttach()
  const words = q.trim()
  const url = webUrl(words)
  useEffect(() => {
    if (!words || url) return void setHits(null)
    let alive = true
    setFailed(false)
    const wait = setTimeout(() => {
      call('docSearch', { q: words }).then(
        (r) => alive && setHits(r),
        () => alive && setFailed(true)
      )
    }, 200)
    return () => {
      alive = false
      clearTimeout(wait)
    }
  }, [words, url])
  const there = new Set(
    ('epicId' in to ? to.docs : to.view.docs.filter((d) => (to.taskId ? 'taskId' in d && d.taskId === to.taskId : 'cardId' in d))).flatMap((d) => (d.kind === 'doc' ? [d.docId] : []))
  )
  const recent = (): Doc[] => (tree?.docs ?? []).filter((d) => !d.trashedAt && !there.has(d.id)).sort((a, b) => b.updatedAt - a.updatedAt)
  const list: Doc[] = (words ? (hits ?? []).map((h) => h.doc).filter((d) => !there.has(d.id)) : recent()).slice(0, 6)
  const add = (what: { docId: string } | { url: string }): void => {
    void hang(to, [what])
    onClose()
  }
  const searching = !!words && !url && hits === null && !failed
  return (
    <Modal usage="board_documents" title={L('ui.cards.addDocument')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <p className="cq-hint">{L('ui.cards.whoTakesItGetsIt')}</p>
        <label className="cq-field">
          <CqIcon name="search" />
          <input autoFocus value={q} placeholder={L('ui.cards.searchOrPaste')} aria-label={L('ui.cards.searchOrPaste')} onChange={(e) => (setQ(e.target.value), setHits(null))} />
        </label>
        {url ? (
          <button className="cq-doc" onClick={() => add({ url })}>
            <span className="cq-doc-i"><CqIcon name="link" size={20} /></span>
            <span className="cq-doc-t"><b>{L('ui.cards.addThisLink')}</b><small>{url}</small></span>
          </button>
        ) : (
          <>
            <h4 className="cq-dlg-h">{words ? L('ui.cards.foundCount', { n: list.length }) : L('ui.cards.mostRecent')}</h4>
            {error || failed ? (
              <p className="cq-empty" role="alert">{L('ui.cards.couldntReadDocuments')} <button className="cq-link" onClick={() => (setFailed(false), retry())}>{L('ui.cards.tryAgain')}</button></p>
            ) : loading || searching ? (
              <div className="cq-skel-list" aria-busy="true" aria-label={L('ui.cards.loading')}><i /><i /><i /></div>
            ) : !list.length ? (
              <p className="cq-empty">{words ? L('ui.cards.nothingWithThatName') : L('ui.cards.noDocumentsYet')}</p>
            ) : (
              <div className="cq-doc-list">
                {list.map((d) => (
                  <button key={d.id} className="cq-doc" onClick={() => add({ docId: d.id })}>
                    <span className="cq-doc-i"><CqIcon name="doc" size={20} /></span>
                    <span className="cq-doc-t"><b>{d.name}</b><small>{tree ? pathText(tree, d.folderId) : d.summary}</small></span>
                    {!!tree && !tree.forAll.includes(d.folderId) && <span className="cq-lockt"><CqIcon name="lock" size={12} />{L('ui.cards.restricted')}</span>}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {attach.refused.map((r) => <p key={r} className="cq-err" role="alert">{r}</p>)}
        <div className="cq-dlg-f">
          <input ref={file} type="file" multiple hidden accept={ACCEPT} onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = ''
            // A file that can't go in keeps the dialog open, with why.
            void attach.send(to, files)
            if (files.length && files.every((f) => !refusalFor(f))) onClose()
          }} />
          <button className="cq-btn" disabled={attach.sending.length > 0} onClick={() => file.current?.click()}>
            <CqIcon name="plus" />
            {attach.sending.length ? L('ui.cards.sending') : L('ui.cards.sendFromComputer')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

// `v`: the card it is on; for a project's own document, the project's name with no tasks.
export function DocSheet({ d, v, onClose }: { d: CardDoc; v: Pick<CardView, 'title' | 'tasks' | 'foreign'>; onClose: () => void }): ReactNode {
  const { tree, loading, error, retry } = useDocs()
  const words = useAccessWords(tree)
  const [viewing, setViewing] = useState(false)
  const doc = d.kind === 'doc' ? tree?.docs.find((x) => x.id === d.docId) : undefined
  const folder = doc && tree ? folderOf(tree, doc.folderId) : undefined
  const fid = folderIdOf(tree, d)
  const task = 'taskId' in d ? v.tasks.find((t) => t.id === d.taskId) : undefined
  const off = (): void => {
    unhang(d)
    onClose()
  }
  if (viewing && doc && folder && tree)
    return (
      <Modal usage="board_documents" title={doc.name} onClose={() => setViewing(false)} className="cq-doc-view">
        <DocView key={doc.id} tree={tree} doc={doc} folder={folder} words={words} />
      </Modal>
    )
  const facts: [string, ReactNode][] =
    d.kind === 'link'
      ? [[L('ui.cards.type'), L('ui.cards.link')], [L('ui.cards.address'), d.url]]
      : d.kind === 'doc'
        ? [
            [L('ui.cards.type'), doc ? kindWords(doc.kind) : L('ui.cards.document')],
            [L('ui.cards.folder'), tree ? (fid === undefined ? d.folder : <>{pathText(tree, fid)}{!tree.forAll.includes(fid) && <span className="cq-lockt"><CqIcon name="lock" size={12} />{L('ui.cards.restricted')}</span>}</>) : '…'],
            [L('ui.cards.updated'), day(d.updatedAt)],
            [L('ui.cards.version'), String(d.version)],
            [L('ui.cards.file'), d.name]
          ]
        : []
  return (
    <Modal usage="board_documents" title={d.kind === 'restricted' ? L('ui.cards.restrictedDocument') : d.name} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        {d.kind === 'restricted' ? (
          <p className="cq-hint">{L('ui.cards.youDontHaveAccess')}</p>
        ) : (
          <>
            {d.kind === 'doc' && d.summary && <p className="cq-hint">{d.summary}</p>}
            {d.kind === 'doc' && d.trashed && <p className="cq-err">{L('ui.cards.documentInTrash')}</p>}
            <dl className="cq-facts">{facts.map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val}</dd></div>)}</dl>
            <p className="cq-hint">{L('ui.cards.usedOn', { title: task?.title ?? v.title })}</p>
          </>
        )}
        {error && d.kind === 'doc' && <p className="cq-err" role="alert">{L('ui.cards.couldntReadDocuments')} <button className="cq-link" onClick={retry}>{L('ui.cards.tryAgain')}</button></p>}
        <div className="cq-dlg-f">
          {!v.foreign && d.kind !== 'restricted' && <button className="cq-btn is-ghost" onClick={off}>{'epicId' in d ? L('ui.cards.takeOffProject') : L('ui.cards.takeOffCard')}</button>}
          <span className="cq-gap" />
          {d.kind === 'link' && webUrl(d.url) && <a className="cq-btn is-ink" href={d.url} target="_blank" rel="noopener noreferrer">{L('ui.cards.open')}</a>}
          {d.kind === 'doc' && (
            <>
              {doc && <button className="cq-btn" onClick={() => downloadDoc(doc)}>{L('ui.cards.download')}</button>}
              <button className="cq-btn is-ink" disabled={loading || !doc || !folder} onClick={() => setViewing(true)}>{loading ? L('ui.cards.loading') : L('ui.cards.open')}</button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
