// The cards that left the board: the ones put away, and those finished long ago. Found by words, brought back in place.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { canEdit } from '../../../../../shared/flow/rules'
import type { FlowAway, FlowTile } from '../../../../../shared/flow/view'
import { callWithTimeout } from '../../../rpc'
import { flowView, useNow } from '../../../store/flow'
import { Icon } from '../../ui'
import { card } from '../cardActions'
import { useWho } from '../Face'
import type { ArchiveProps } from '../props'
import { StageMark } from '../symbols'
import { Btn, Dialog, Empty, Failed, Skeleton } from '../ui'
import { dateWords } from '../when'

export function Archive({ boardId, view, q: asked, onOpen, onClose }: ArchiveProps): ReactNode {
  const [q, setQ] = useState(asked ?? '')
  const [page, setPage] = useState<FlowAway | null>(null)
  const [failed, setFailed] = useState(false)
  const now = useNow()
  const who = useWho({ ...view.names, ...page?.names })
  const turn = useRef(0) // the last thing asked for: an older answer is dropped
  const find = useRef<HTMLInputElement>(null)
  const words = q.trim()

  const read = useCallback(async (before?: number): Promise<void> => {
    const mine = ++turn.current
    setFailed(false)
    try {
      const next = await callWithTimeout(30_000, 'flowAway', { boardId, ...(words ? { q: words } : {}), ...(before !== undefined ? { before } : {}) })
      if (mine === turn.current) setPage((had) => (before !== undefined && had ? { ...next, tiles: [...had.tiles, ...next.tiles.filter((t) => !had.tiles.some((x) => x.id === t.id))], names: { ...had.names, ...next.names } } : next))
    } catch {
      if (mine === turn.current) setFailed(true)
    }
  }, [boardId, words])
  const first = useRef(true)
  useEffect(() => {
    const wait = setTimeout(() => void read(), first.current ? 0 : 250)
    first.current = false
    return () => {
      clearTimeout(wait)
      turn.current++
    }
  }, [read])

  const back = async (t: FlowTile): Promise<void> => {
    if (!(await card.archive(flowView(boardId) ?? view, t, false))) return
    // Its button goes with the row: the focus stays in the window.
    find.current?.focus({ preventScroll: true })
    setPage((p) => p && { ...p, tiles: p.tiles.filter((x) => x.id !== t.id) })
  }
  const stages = view.board.stages
  const row = (t: FlowTile): ReactNode => {
    const s = stages.find((x) => x.id === t.stageId)
    const when = t.archivedAt ?? t.doneAt
    return (
      <li key={t.id}>
        <button type="button" className="fl-away" onClick={() => onOpen(t.id)}>
          {s ? <StageMark index={stages.indexOf(s)} of={stages.length} done={s.done} color={s.color} /> : <i />}
          <span><b>{t.title}</b><small>{[s?.name, t.lead && who(t.lead).name, when && (t.archivedAt ? L('ui.flow.archive.putAway', { when: dateWords(when, now) }) : L('ui.flow.archive.finished', { when: dateWords(when, now) }))].filter(Boolean).join(' · ')}</small></span>
        </button>
        {canEdit(view.role) && <Btn small run={() => back(t)} label={L('ui.flow.archive.bringBack', { title: t.title })}>{L('ui.flow.common.bringBack')}</Btn>}
      </li>
    )
  }
  return (
    <Dialog usage="flow_archive" title={L('ui.flow.board.archivedCards', { n: 0 })} onClose={onClose}>
      <div className="fl-archive">
        <label className="fl-find"><Icon name="search" size={16} /><input ref={find} autoFocus type="search" value={q} placeholder={L('ui.flow.archive.search')} aria-label={L('ui.flow.archive.search')} onChange={(e) => setQ(e.target.value)} /></label>
        {failed && !page ? (
          <Failed what={L('ui.flow.archive.couldntRead')} retry={() => void read()} />
        ) : !page ? (
          <Skeleton lines={6} />
        ) : !page.tiles.length ? (
          words ? <Empty title={L('ui.flow.common.nothingFound')} /> : <Empty title={L('ui.flow.archive.none')} text={L('ui.flow.archive.noneWhy')} />
        ) : (
          <>
            <ul>{page.tiles.map(row)}</ul>
            {failed && <p className="fl-err" role="alert">{L('ui.flow.archive.couldntRead')}</p>}
            {page.more !== undefined && <Btn run={() => read(page.more)}>{L('ui.flow.archive.more')}</Btn>}
          </>
        )}
      </div>
    </Dialog>
  )
}
