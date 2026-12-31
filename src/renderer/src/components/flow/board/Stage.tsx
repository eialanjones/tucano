// One stage: its head, its cards and what is said when there are none. It shows the first cards and asks for the rest,
// so a stage with a hundred isn't a wall.
import { Fragment, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowStage } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowTile } from '../../../../../shared/flow/view'
import { FlIcon } from '../symbols'
import { StageHead, type StageHeadProps } from './StageHead'
import { Tile, type TileCtx } from './Tile'

export const PAGE = 30

export interface StageProps extends Omit<StageHeadProps, 'n' | 'who' | 'view' | 'stage' | 'onNew'> {
  view: FlowBoardView
  stage: FlowStage
  all: FlowTile[]
  shown: FlowTile[] // the ones the filters leave
  limit: number // how many of those are drawn
  filtered: boolean
  nothing: boolean // the filters leave no card anywhere: said once, by the board
  empty: boolean // no card on the whole board
  x: TileCtx
  tab: string | undefined // the card Tab stops at
  onNew: () => void
  onMore: () => void
}

export function Stage({ view, stage: s, all, shown, limit, filtered, nothing, empty, x, tab, onMore, onNew, ...head }: StageProps): ReactNode {
  const drawn = shown.slice(0, limit)
  const more = shown.length - drawn.length
  // Where the ones that can't go on now begin, when others come before them.
  const waits = s.done ? -1 : drawn.findIndex((t) => t.turn === 'wait')
  const firstStart = head.edits && view.board.stages.find((y) => y.start)?.id === s.id
  // By id, once per drawing: a card only gets the words it shows.
  const placeOf = (t: FlowTile): { place?: string; color?: string; isProject?: boolean } => {
    const p = t.projectId ? view.projects.find((y) => y.id === t.projectId) : undefined
    const c = view.board.categories.find((y) => y.id === (p?.categoryId ?? t.categoryId))
    return p ? { place: p.name, isProject: true, ...(c ? { color: c.color } : {}) } : c ? { place: c.name, color: c.color } : {}
  }
  return (
    <section className={`fl-stage ${s.done ? 'is-done' : ''}`} style={{ ['--c' as string]: s.color }} data-stage={s.id} aria-label={s.name}>
      <StageHead view={view} stage={s} n={all.length} who={x.who} onNew={firstStart ? undefined : onNew} {...head} />
      <div className="fl-list" data-list>
        {drawn.map((t, i) => <Fragment key={t.id}>{i > 0 && i === waits && <p className="fl-waitline">{L('ui.flow.board.cantYet')}</p>}<Tile t={t} x={x} done={!!s.done} tab={t.id === tab} first={t.after?.[0] ? view.tiles.find((y) => y.id === t.after![0])?.title : undefined} {...placeOf(t)} /></Fragment>)}
        {!drawn.length &&
          (empty && firstStart && !filtered ? (
            <button type="button" className="fl-first" onClick={onNew}><FlIcon name="plus" />{L('ui.flow.board.firstCard')}</button>
          ) : filtered && nothing ? null : (
            <p className="fl-nocards">{all.length && filtered ? L('ui.flow.board.noneWithFilter') : s.done ? L('ui.flow.board.emptyDone') : s.start ? L('ui.flow.board.emptyStart') : x.edits ? L('ui.flow.board.emptyStage') : L('ui.flow.board.emptyOnly')}</p>
          ))}
        {more > 0 && <button type="button" className="fl-more" onClick={onMore}>{L('ui.flow.board.showMore', { n: Math.min(more, PAGE) })}<small>{L('ui.flow.board.hiddenCards', { n: more })}</small></button>}
      </div>
      {firstStart && !(empty && !filtered) && <button type="button" className="fl-addhere" onClick={onNew}><FlIcon name="plus" size={17} />{L('ui.flow.board.newCard')}</button>}
    </section>
  )
}
