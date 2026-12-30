// Who else sees a document that isn't open to everyone, said where it hangs, with the way to open it. A file from the
// computer lands in the folder only its person sees: hung on a card, the others find it shut, and nothing told them.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { effectiveAccess } from '../../../../shared/doc-access'
import type { DocsTree } from '../../../../shared/docs'
import { call } from '../../rpc'
import { getState } from '../../store'
import { FolderPicker } from '../docs/doc-ui'
import { mayEdit, pathText, useDocs } from '../docs/useDocs'
import { FlIcon } from './symbols'

const teamFolder = (tree: DocsTree | null): string | undefined => tree?.forAll.find((id) => mayEdit(tree, id))
const Mark = ({ children }: { children: ReactNode }): ReactNode => <span className="fl-shut"><FlIcon name="shut" size={12} />{children}</span>

function Open({ name, to, current, onPick }: { name: string; to: string; current?: string; onPick: (folderId: string) => Promise<void> }): ReactNode {
  const [picking, setPicking] = useState(false)
  return (
    <>
      <button type="button" className="fl-link" onClick={() => setPicking(true)}>{L('ui.flow.doc.openToTeam')}</button>
      {picking && <FolderPicker title={L('ui.flow.doc.openWhere', { name })} confirm={L('ui.flow.doc.openToTeam')} suggest={to} current={current} onPick={onPick} onClose={() => setPicking(false)} />}
    </>
  )
}

// Nothing for one everybody sees, nor while that isn't known. `opens`: with the button, for who may change the card.
export function WhoSees({ docId, name, folderId, opens }: { docId: string; name: string; folderId?: string; opens?: boolean }): ReactNode {
  const { tree } = useDocs()
  const at = tree?.docs.find((d) => d.id === docId)?.folderId ?? folderId
  if (!tree || !at || tree.forAll.includes(at)) return null
  const { you } = getState()
  const { access, privateTo } = effectiveAccess(tree.folders, at)
  const alone = privateTo === you || (!access.everyone && !Object.keys(access.sectors).length && Object.keys(access.people).join() === you)
  const mark = <Mark>{alone ? L('ui.flow.doc.onlyYou') : L('ui.flow.doc.limited')}</Mark>
  const to = teamFolder(tree)
  if (!opens) return mark
  return (
    <span className="fl-doc-see">
      {mark}
      {to && mayEdit(tree, at) && <Open name={name} to={to} current={at} onPick={async (folder) => void (await call('docMove', { id: docId, folderId: folder }))} />}
    </span>
  )
}

// The same for a file that only goes up when its card is made. `into`: the folder picked for it.
export function FileSees({ name, into, onInto }: { name: string; into?: string; onInto: (folderId: string) => void }): ReactNode {
  const { tree } = useDocs()
  const to = teamFolder(tree)
  return (
    <span className="fl-doc-see">
      {into && tree?.forAll.includes(into) ? <small>{pathText(tree, into)}</small> : <><Mark>{L('ui.flow.doc.onlyYou')}</Mark>{to && <Open name={name} to={to} onPick={async (folder) => onInto(folder)} />}</>}
    </span>
  )
}
