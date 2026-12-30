// Documents for a card that doesn't exist yet: links and files of the library go with it, those of the computer go up
// once it is made.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { DocHit } from '../../../../../shared/docs'
import { call } from '../../../rpc'
import { ACCEPT, refusalFor } from '../../docs/upload'
import { Icon } from '../../ui'
import { webUrl } from '../Docs'
import { FileSees, WhoSees } from '../DocShare'
import { FlIcon } from '../symbols'
import { Btn } from '../ui'
import type { NewDoc } from './newDraft'

export function NewDocs({ docs, files, into, onDocs, onFiles, onInto }: { docs: NewDoc[]; files: File[]; into: ReadonlyMap<File, string>; onInto: (f: File, folderId: string) => void; onDocs: (d: NewDoc[]) => void; onFiles: (f: File[]) => void }): ReactNode {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<DocHit[] | null>(null)
  const [refused, setRefused] = useState<string[]>([])
  const [over, setOver] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const words = q.trim()
  const url = webUrl(words)
  useEffect(() => {
    setHits(null)
    if (!words || url) return
    let alive = true
    const wait = setTimeout(() => void call('docSearch', { q: words }).then((r) => alive && setHits(r), () => alive && setHits([])), 200)
    return () => {
      alive = false
      clearTimeout(wait)
    }
  }, [words, url])
  const add = (d: NewDoc): void => (setQ(''), onDocs([...docs, d]))
  const take = (all: File[]): void => {
    setRefused(all.flatMap((f) => refusalFor(f) ?? []))
    onFiles([...files, ...all.filter((f) => !refusalFor(f))])
  }
  const found = (hits ?? []).filter((h) => !h.doc.trashedAt && !docs.some((d) => 'docId' in d && d.docId === h.doc.id)).slice(0, 4)
  const row = (key: string, name: string, icon: 'link' | 'doc', off: () => void, sees?: ReactNode): ReactNode => (
    <li key={key}><Icon name={icon} size={15} /><span>{name}</span>{sees}<button type="button" aria-label={L('ui.flow.new.takeOff', { what: name })} onClick={off}><FlIcon name="x" size={14} /></button></li>
  )
  return (
    <div className={`fl-new-docs ${over ? 'is-over' : ''}`}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setOver(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => e.dataTransfer.files.length && (e.preventDefault(), setOver(false), take([...e.dataTransfer.files]))}>
      {docs.length + files.length > 0 && (
        <ul>
          {docs.map((d, i) => row(`d${i}`, d.name, 'url' in d ? 'link' : 'doc', () => onDocs(docs.filter((x) => x !== d)), 'docId' in d && <WhoSees docId={d.docId} name={d.name} opens />))}
          {files.map((f, i) => row(`f${i}`, f.name, 'doc', () => onFiles(files.filter((x) => x !== f)), <FileSees name={f.name} into={into.get(f)} onInto={(id) => onInto(f, id)} />))}
        </ul>
      )}
      <div className="fl-new-doc">
        <label className="fl-find"><Icon name="search" size={15} /><input type="search" autoFocus value={q} placeholder={L('ui.flow.doc.searchOrPaste')} aria-label={L('ui.flow.doc.searchOrPaste')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return
          e.preventDefault()
          if (url) add({ url, name: new URL(url).hostname.replace(/^www\./, '') })
          else if (found[0]) add({ docId: found[0].doc.id, name: found[0].doc.name })
        }} /></label>
        <Btn icon={<Icon name="up" size={15} />} run={() => file.current?.click()}>{L('ui.flow.new.file')}</Btn>
      </div>
      {url && <Btn kind="quiet" small icon={<Icon name="link" size={15} />} run={() => add({ url, name: new URL(url).hostname.replace(/^www\./, '') })}>{L('ui.flow.doc.addLink')}</Btn>}
      {found.map((h) => <Btn key={h.doc.id} kind="quiet" small icon={<Icon name="doc" size={15} />} run={() => add({ docId: h.doc.id, name: h.doc.name })}>{h.doc.name}</Btn>)}
      {words && !url && hits && !found.length && <p className="fl-hint">{L('ui.flow.doc.noneNamed')}</p>}
      {refused.map((why) => <p key={why} className="fl-err" role="alert">{why}</p>)}
      <input ref={file} type="file" multiple hidden accept={ACCEPT} onChange={(e) => {
        const all = [...(e.target.files ?? [])]
        e.target.value = ''
        if (all.length) take(all)
      }} />
    </div>
  )
}
