// Documents on a card, on one of its subtasks or on a project: the tiles, the window that adds (from the library, a
// link, the computer) and the sheet of one. Taking one off never deletes the file. A document this person can't open
// says only that it is there.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Doc, DocHit } from '../../../../shared/docs'
import type { FlowDocView, FlowNames } from '../../../../shared/flow/view'
import { call } from '../../rpc'
import { getState, toast } from '../../store'
import { act, flowNow, type Act } from '../../store/flow'
import { downloadDoc } from '../docs/DocActions'
import { DocView } from '../docs/DocView'
import { ACCEPT, refusalFor } from '../docs/upload'
import { folderOf, kindWords, pathText, useAccessWords, useDocs } from '../docs/useDocs'
import { Modal } from '../Modal'
import { Icon, type IconName } from '../ui'
import { WhoSees } from './DocShare'
import { useWho } from './Face'
import { FlIcon } from './symbols'
import { Btn, Dialog, Skeleton } from './ui'
import { dateWords } from './when'

export type Place = { cardId: string; stepId?: string } | { projectId: string }
type What = { docId: string; name?: string } | { url: string; name?: string }
const SHOWN = 4

// An address someone pasted, with or without the https://; undefined: it isn't one.
export function webUrl(s: string): string | undefined {
  const t = s.trim()
  if (!t || /\s/.test(t)) return undefined
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : /^(www\.|[\w-]+(\.[\w-]+)+\/)/i.test(t) ? `https://${t}` : 'x:')
    return u.protocol === 'x:' ? undefined : u.href
  } catch {
    return undefined
  }
}
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
const DocIcon = ({ d, size = 18 }: { d: Pick<Extract<FlowDocView, { name: string }>, 'kind' | 'name'> | { kind: 'hidden' }; size?: number }): ReactNode => {
  if (d.kind === 'hidden') return <FlIcon name="shut" size={size} />
  const name: IconName = d.kind === 'link' ? 'link' : /\.(png|jpe?g|gif|webp|svg)$/i.test(d.name) ? 'image' : 'doc'
  return /\.(csv|xlsx?)$/i.test(d.name) && d.kind === 'doc' ? <FlIcon name="table" size={size} /> : <Icon name={name} size={size} />
}

// ---------- the writes ----------

// Shown at once wherever the place is open.
const inPlace = (at: Place, to: (docs: FlowDocView[]) => FlowDocView[]): Pick<Act<never>, 'card' | 'project'> =>
  'projectId' in at ? { project: { id: at.projectId, to: (p) => ({ ...p, docs: to(p.docs) }) } } : { card: { id: at.cardId, to: (c) => ({ ...c, docs: to(c.docs) }) } }

export function hang(at: Place, what: What): Promise<unknown> {
  const stepId = 'stepId' in at && at.stepId ? { stepId: at.stepId } : {}
  const same = (d: FlowDocView): boolean => d.stepId === ('stepId' in at ? at.stepId : undefined) && ('docId' in what ? d.kind === 'doc' && d.docId === what.docId : d.kind === 'link' && d.url === what.url)
  const base = { id: `new-${crypto.randomUUID()}`, by: getState().you, at: flowNow(), ...stepId }
  const row: FlowDocView = 'docId' in what ? { ...base, kind: 'doc', docId: what.docId, name: what.name ?? '', summary: '', folderId: '', updatedAt: base.at } : { ...base, kind: 'link', url: what.url, name: what.name ?? hostOf(what.url) }
  return act(() => call('flowHangDoc', { ...at, ...('docId' in what ? { docId: what.docId } : what) }), inPlace(at, (docs) => (docs.some(same) ? docs : [...docs, row])))
}
export function unhang(at: Place, d: FlowDocView): Promise<unknown> {
  const place: Place = 'cardId' in at && d.stepId ? { cardId: at.cardId, stepId: d.stepId } : at
  return act(() => call('flowUnhangDoc', { rowId: d.id }), {
    ...inPlace(at, (docs) => docs.filter((x) => x.id !== d.id)),
    say: 'projectId' in at ? L('ui.flow.doc.offProject') : L('ui.flow.doc.offCard'),
    undo: () => (d.kind === 'hidden' ? undefined : () => hang(place, d.kind === 'doc' ? { docId: d.docId, name: d.name } : { url: d.url, name: d.name }))
  })
}

const base64 = (f: File): Promise<string> =>
  new Promise((yes, no) => {
    const r = new FileReader()
    r.onload = () => yes(String(r.result).split(',')[1] ?? '')
    r.onerror = () => no(r.error ?? new Error('read'))
    r.readAsDataURL(f)
  })

// Files from the computer go in as "Chegada" takes them (someone puts them in a folder later), then hang on the place.
// `into`: the ones that already have a folder. send() tells whether all of them did. `refused`: why the last ones didn't go in, also said in a notice, for who has nothing open to show it.
export function useAttach(): { sending: string[]; refused: string[]; send: (at: Place, files: File[], into?: ReadonlyMap<File, string>) => Promise<boolean> } {
  const [sending, setSending] = useState<string[]>([])
  const [refused, setRefused] = useState<string[]>([])
  const refuse = (why: string): void => (setRefused((r) => [...r, why]), toast(why))
  const send = async (at: Place, files: File[], into?: ReadonlyMap<File, string>): Promise<boolean> => {
    setRefused([])
    const ok = files.filter((f) => {
      const why = refusalFor(f)
      if (why) refuse(why)
      return !why
    })
    setSending((s) => [...s, ...ok.map((f) => f.name)])
    let all = ok.length === files.length
    for (const f of ok) {
      try {
        const [folderId, data] = [into?.get(f), await base64(f)]
        const doc = folderId ? await call('docAdd', { folderId, name: f.name, data }) : await call('docInboxAdd', { name: f.name, data })
        if (!(await hang(at, { docId: doc.id, name: doc.name }))) all = false
      } catch (e) {
        all = false
        refuse(`${f.name}: ${e instanceof Error && e.message ? e.message : L('ui.flow.common.didntWork')}`)
      }
      setSending((s) => s.filter((_, i) => i !== s.indexOf(f.name)))
    }
    return all
  }
  return { sending, refused, send }
}

// ---------- the list ----------

export function Docs({ at, docs, readOnly, names, compact }: { at: Place; docs: FlowDocView[]; names: FlowNames; readOnly?: boolean; compact?: boolean }): ReactNode {
  const [all, setAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const stepId = 'stepId' in at ? at.stepId : undefined
  const own = stepId ? docs.filter((d) => d.stepId === stepId) : docs
  const list = all || compact ? own : own.slice(0, SHOWN)
  const openDoc = own.find((d) => d.id === openId)
  if (readOnly && !own.length) return null
  return (
    <div className={`fl-docs ${compact ? 'is-compact' : ''}`}>
      {list.length > 0 && (
        <ul>
          {list.map((d) => (
            <li key={d.id}>
              <button type="button" className={`fl-doc ${d.kind === 'hidden' ? 'is-shut' : ''}`} onClick={() => setOpenId(d.id)}>
                <span className="fl-doc-i"><DocIcon d={d} size={compact ? 14 : 18} /></span>
                <span className="fl-doc-t">
                  <b>{d.kind === 'hidden' ? L('ui.flow.doc.restricted') : d.name}</b>
                  {!compact && <small>{d.kind === 'hidden' ? L('ui.flow.doc.noAccess') : d.kind === 'link' ? hostOf(d.url) : d.trashed ? L('ui.flow.doc.inTrash') : d.summary || dateWords(d.updatedAt, flowNow())}</small>}
                </span>
                {compact && d.kind === 'doc' && <WhoSees docId={d.docId} name={d.name} folderId={d.folderId} />}
              </button>
              {!compact && d.kind === 'doc' && <WhoSees docId={d.docId} name={d.name} folderId={d.folderId} opens={!readOnly && !d.trashed} />}
            </li>
          ))}
        </ul>
      )}
      {own.length > list.length && <button type="button" className="fl-link" onClick={() => setAll(true)}>{L('ui.flow.doc.seeMore', { n: own.length - list.length })}</button>}
      {!readOnly && <Btn kind="quiet" small icon={<FlIcon name="plus" size={16} />} run={() => setAdding(true)}>{own.length || compact ? L('ui.flow.common.add') : L('ui.flow.doc.add')}</Btn>}
      {adding && <AddDoc at={at} docs={own} onClose={() => setAdding(false)} />}
      {openDoc && <DocSheet at={at} d={openDoc} names={names} readOnly={readOnly} onClose={() => setOpenId(null)} />}
    </div>
  )
}

function AddDoc({ at, docs, onClose }: { at: Place; docs: FlowDocView[]; onClose: () => void }): ReactNode {
  const { tree, loading, error, retry } = useDocs()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<DocHit[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [again, setAgain] = useState(0)
  const [over, setOver] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const attach = useAttach()
  const words = q.trim()
  const url = webUrl(words)
  useEffect(() => {
    setHits(null)
    setFailed(false)
    if (!words || url) return
    let alive = true
    const wait = setTimeout(() => void call('docSearch', { q: words }).then((r) => alive && setHits(r), () => alive && setFailed(true)), 200)
    return () => {
      alive = false
      clearTimeout(wait)
    }
  }, [words, url, again])
  const there = new Set(docs.flatMap((d) => (d.kind === 'doc' ? [d.docId] : [])))
  const from: Doc[] = words ? (hits ?? []).map((h) => h.doc) : [...(tree?.docs ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const list = from.filter((d) => !d.trashedAt && !there.has(d.id)).slice(0, 6)
  const add = (what: What): void => (void hang(at, what), onClose())
  // The window stays while they go up, and when one couldn't: what was refused says why right here.
  const send = (files: File[]): void => void attach.send(at, files).then((all) => all && onClose())
  return (
    <Dialog usage="flow_document" title={L('ui.flow.doc.add')} onClose={onClose}>
      <div className={`fl-adddoc ${over ? 'is-over' : ''}`}
        onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), e.stopPropagation(), setOver(true))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
        onDrop={(e) => e.dataTransfer.files.length && (e.preventDefault(), e.stopPropagation(), setOver(false), send([...e.dataTransfer.files]))}>
        <label className="fl-find">
          <Icon name="search" size={16} />
          <input autoFocus type="search" value={q} placeholder={L('ui.flow.doc.searchOrPaste')} aria-label={L('ui.flow.doc.searchOrPaste')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url && (e.preventDefault(), add({ url }))} />
        </label>
        {url ? (
          <button type="button" className="fl-doc" onClick={() => add({ url })}>
            <span className="fl-doc-i"><Icon name="link" size={18} /></span>
            <span className="fl-doc-t"><b>{L('ui.flow.doc.addLink')}</b><small>{url}</small></span>
          </button>
        ) : (error && !words) || failed ? (
          <p className="fl-err" role="alert">{L('ui.flow.doc.couldntRead')} <button type="button" className="fl-link" onClick={() => (setAgain((n) => n + 1), retry())}>{L('ui.flow.common.tryAgain')}</button></p>
        ) : (words ? hits === null : loading) ? (
          <Skeleton lines={4} />
        ) : !list.length ? (
          <p className="fl-none">{words ? L('ui.flow.doc.noneNamed') : L('ui.flow.doc.none')}</p>
        ) : (
          <ul className="fl-doc-list">
            {!words && <li className="fl-menu-h">{L('ui.flow.doc.recent')}</li>}
            {list.map((d) => (
              <li key={d.id}>
                <button type="button" className="fl-doc" onClick={() => add({ docId: d.id, name: d.name })}>
                  <span className="fl-doc-i"><DocIcon d={{ kind: 'doc', name: d.name }} /></span>
                  <span className="fl-doc-t"><b>{d.name}</b><small>{(tree && pathText(tree, d.folderId)) || d.summary}</small></span>
                  {tree && !tree.forAll.includes(d.folderId) && <span className="fl-shut"><FlIcon name="shut" size={12} />{L('ui.flow.doc.limited')}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {attach.sending.map((name, i) => <p key={`${name}-${i}`} className="fl-sending" role="status"><span>{L('ui.flow.doc.sending', { name })}</span><i /></p>)}
        {attach.refused.map((why) => <p key={why} className="fl-err" role="alert">{why}</p>)}
        <input ref={file} type="file" multiple hidden accept={ACCEPT} onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) send(files)
        }} />
        <Btn icon={<Icon name="up" />} disabled={attach.sending.length > 0} run={() => file.current?.click()}>{L('ui.flow.doc.fromComputer')}</Btn>
        <p className="fl-hint">{L('ui.flow.doc.whoSees')}</p>
      </div>
    </Dialog>
  )
}

function DocSheet({ at, d, names, readOnly, onClose }: { at: Place; d: FlowDocView; names: FlowNames; readOnly?: boolean; onClose: () => void }): ReactNode {
  const { tree, loading, error, retry } = useDocs()
  const words = useAccessWords(tree)
  const who = useWho(names)
  const [viewing, setViewing] = useState(false)
  const doc = d.kind === 'doc' ? tree?.docs.find((x) => x.id === d.docId) : undefined
  const folder = doc && tree ? folderOf(tree, doc.folderId) : undefined
  if (viewing && doc && folder && tree)
    return (
      <Modal usage="flow_document" title={doc.name} onClose={() => setViewing(false)} className="fl fl-docview">
        <DocView key={doc.id} tree={tree} doc={doc} folder={folder} words={words} />
      </Modal>
    )
  const facts: [string, string][] = [
    ...(d.kind === 'link' ? [[L('ui.flow.doc.address'), d.url] as [string, string]] : []),
    ...(doc ? ([[L('ui.flow.doc.kind'), kindWords(doc.kind)]] as [string, string][]) : []),
    ...(doc && tree ? ([[L('ui.flow.doc.folder'), pathText(tree, doc.folderId)]] as [string, string][]) : []),
    ...(d.kind === 'doc' ? ([[L('ui.flow.doc.updated'), dateWords(d.updatedAt, flowNow())]] as [string, string][]) : []),
    ...(d.kind !== 'hidden' ? ([[L('ui.flow.doc.addedBy'), `${who(d.by).name}, ${dateWords(d.at, flowNow())}`]] as [string, string][]) : [])
  ]
  const url = d.kind === 'link' ? webUrl(d.url) : undefined
  return (
    <Dialog usage="flow_document" title={d.kind === 'hidden' ? L('ui.flow.doc.restricted') : d.name} onClose={onClose}
      foot={<>
        {!readOnly && <Btn kind="quiet" run={() => (void unhang(at, d), onClose())}>{'projectId' in at ? L('ui.flow.doc.takeOffProject') : L('ui.flow.doc.takeOffCard')}</Btn>}
        <span className="fl-gap" />
        {doc && <Btn run={() => downloadDoc(doc)}>{L('ui.flow.doc.download')}</Btn>}
        {url && <a className="fl-btn is-main" href={url} target="_blank" rel="noopener noreferrer">{L('ui.flow.common.open')}</a>}
        {d.kind === 'doc' && <Btn kind="main" disabled={!doc || !folder} run={() => setViewing(true)}>{loading ? L('ui.flow.common.loading') : L('ui.flow.common.open')}</Btn>}
      </>}>
      {d.kind === 'hidden' && <p className="fl-hint">{L('ui.flow.doc.askAccess')}</p>}
      {d.kind === 'doc' && d.summary && <p>{d.summary}</p>}
      {d.kind === 'doc' && d.trashed && <p className="fl-err">{L('ui.flow.doc.inTrash')}</p>}
      {facts.length > 0 && <dl className="fl-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {d.kind === 'doc' && <WhoSees docId={d.docId} name={d.name} folderId={d.folderId} opens={!readOnly && !d.trashed} />}
      {error && d.kind === 'doc' && <p className="fl-err" role="alert">{L('ui.flow.doc.couldntRead')} <button type="button" className="fl-link" onClick={retry}>{L('ui.flow.common.tryAgain')}</button></p>}
    </Dialog>
  )
}
