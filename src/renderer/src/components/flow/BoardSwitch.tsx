// The menu under the board's name: the other boards, and what is about this one as a whole.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { FlowBoardView } from '../../../../shared/flow/view'
import { call } from '../../rpc'
import { act, useBoards } from '../../store/flow'
import { Icon } from '../ui'
import { arrowKeys } from './Pop'
import { BoardMark, FlIcon } from './symbols'
import { Btn, Failed, Pop, Skeleton } from './ui'

export function BoardSwitch({ from, view, onPick, onNew, onEdit, onArchive, onClose }: { from: Element; view: FlowBoardView | null; onPick: (boardId: string) => void; onNew: () => void; onEdit: () => void; onArchive: () => void; onClose: () => void }): ReactNode {
  const { boards: list, failed, retry } = useBoards(true)
  const [old, setOld] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const go = (run: () => void) => () => (onClose(), run())
  const row = (key: string, icon: ReactNode, label: string, run: () => void): ReactNode => (
    <button key={key} type="button" data-row onClick={go(run)}>
      <span className="fl-menu-i">{icon}</span>
      <span className="fl-menu-t"><b>{label}</b></span>
    </button>
  )
  return (
    <Pop from={from} label={L('ui.flow.board.boards')} onClose={onClose}>
      <div className="fl-menu-in fl-switch" ref={box} onKeyDown={(e) => box.current && arrowKeys(e, box.current)}>
        <p className="fl-menu-h">{L('ui.flow.board.boards')}</p>
        {!list ? failed ? <Failed what={L('ui.flow.board.couldntRead')} retry={retry} /> : <Skeleton lines={3} /> : (
          list.boards.map((b) => (
            <button key={b.id} type="button" data-row aria-current={b.id === view?.board.id ? 'true' : undefined} onClick={go(() => b.id !== view?.board.id && onPick(b.id))}>
              <BoardMark icon={b.icon} stages={b.id === view?.board.id ? view.board.stages : undefined} />
              <span className="fl-menu-t">
                <b>{b.name}</b>
                <small>{[L('ui.flow.board.nOpen', { n: b.open }), b.role === 'view' && L('ui.flow.board.viewOnly')].filter(Boolean).join(' · ')}</small>
              </span>
              {b.withMe > 0 && <span className="fl-waits" role="img" aria-label={L('ui.flow.board.nWithYou', { n: b.withMe })} title={L('ui.flow.board.nWithYou', { n: b.withMe })}>{b.withMe}</span>}
              {b.id === view?.board.id && <FlIcon name="check" size={16} />}
            </button>
          ))
        )}
        {(list?.canCreate || view) && <hr />}
        {list?.canCreate && row('new', <Icon name="plus" size={18} />, L('ui.flow.board.newBoard'), onNew)}
        {view?.role === 'admin' && row('edit', <Icon name="edit" size={18} />, L('ui.flow.board.editBoard'), onEdit)}
        {view && row('away', <Icon name="archive" size={18} />, L('ui.flow.board.archivedCards', { n: view.away }), onArchive)}
        {!!list?.archived.length && (
          <>
            <hr />
            <button type="button" data-row aria-expanded={old} onClick={() => setOld(!old)}>
              <span className={`fl-menu-i fl-fold ${old ? 'is-open' : ''}`}><Icon name="chevron" size={16} /></span>
              <span className="fl-menu-t"><b>{L('ui.flow.board.archivedBoards')}</b></span>
              <small>{list.archived.length}</small>
            </button>
            {old && list.archived.map((b) => (
              <div key={b.id} className="fl-switch-old">
                <BoardMark icon={b.icon} size={24} />
                <span>{b.name}</span>
                <Btn small run={async () => {
                  const back = await act(() => call('flowArchiveBoard', { boardId: b.id, archived: false }), { say: L('ui.flow.board.boardBack', { name: b.name }) })
                  if (back) go(() => onPick(b.id))()
                }}>{L('ui.flow.common.bringBack')}</Btn>
              </div>
            ))}
          </>
        )}
      </div>
    </Pop>
  )
}
