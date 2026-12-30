// Cards of the board to put in a project, several at once. One that doesn't go stays chosen, and says why.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { foldText } from '../../WhoPicker'
import { Icon } from '../../ui'
import { card } from '../cardActions'
import { arrowKeys } from '../Pop'
import { FlIcon, StageMark } from '../symbols'
import { announce, Btn, Pop } from '../ui'

export function BringCards({ from, view, p, onClose }: { from: Element; view: FlowBoardView; p: FlowProjectRow; onClose: () => void }): ReactNode {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [failed, setFailed] = useState<Record<string, string>>({})
  const { stages } = view.board
  const words = foldText(q.trim())
  const all = stages.flatMap((s, i) => (s.done ? [] : view.tiles.filter((t) => t.stageId === s.id && t.projectId !== p.id && !t.suggestedBy && !t.archivedAt).sort((a, b) => a.position - b.position).map((t) => ({ t, s, i }))))
  const list = all.filter(({ t }) => !words || foldText(t.title).includes(words))
  const toggle = (id: string): void => setPicked((x) => new Set(x.has(id) ? [...x].filter((y) => y !== id) : [...x, id]))
  const bring = async (): Promise<void> => {
    setFailed({})
    const ids = all.filter(({ t }) => picked.has(t.id))
    const went = await Promise.all(ids.map(({ t }) => card.edit(view, t, { projectId: p.id }, { quiet: true, onFail: (why) => setFailed((f) => ({ ...f, [t.id]: why })) })))
    announce(L('ui.flow.project.brought', { n: went.filter(Boolean).length }))
    if (went.every(Boolean)) onClose()
    else setPicked(new Set(ids.filter((_, i) => !went[i]).map(({ t }) => t.id)))
  }
  return (
    <Pop from={from} label={L('ui.flow.project.bring')} onClose={onClose}>
      <div className="fl-pj-bring" onKeyDown={(e) => arrowKeys(e, e.currentTarget)}>
        <p className="fl-menu-h">{L('ui.flow.project.bring')}</p>
        <label className="fl-find"><Icon name="search" size={15} /><input data-first type="search" value={q} placeholder={L('ui.flow.common.search')} aria-label={L('ui.flow.common.search')} onChange={(e) => setQ(e.target.value)} /></label>
        <div role="group" aria-label={L('ui.flow.project.cards')}>
          {list.map(({ t, s, i }) => {
            const other = t.projectId && view.projects.find((x) => x.id === t.projectId)?.name
            return (
              <button key={t.id} type="button" data-row role="checkbox" aria-checked={picked.has(t.id)} onClick={() => toggle(t.id)}>
                <i className="fl-pj-box">{picked.has(t.id) && <FlIcon name="check" size={13} />}</i>
                <span className="fl-menu-t">
                  <b>{t.title}</b>
                  {failed[t.id] ? <small className="fl-err">{failed[t.id]}</small> : <small className="fl-pj-where"><StageMark index={i} of={stages.length} color={s.color} />{s.name}{other && ` · ${L('ui.flow.project.isIn', { name: other })}`}</small>}
                </span>
              </button>
            )
          })}
          {!list.length && <p className="fl-none">{words ? L('ui.flow.common.nothingFound') : L('ui.flow.project.nothingToBring')}</p>}
        </div>
        {picked.size > 0 && <footer><Btn kind="main" run={bring}>{L('ui.flow.project.bringN', { n: picked.size })}</Btn></footer>}
      </div>
    </Pop>
  )
}
