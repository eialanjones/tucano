// Over the board while it shows one project only: which one, how it is going, and the way to its page.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { projectState, type ProjectStateKey } from '../../../../../shared/flow/progress'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { useNow } from '../../../store/flow'
import { FlIcon } from '../symbols'
import { Bar, Btn } from '../ui'
import { dateWords, dayOf, startOf } from '../when'

const WORDS: Record<ProjectStateKey, string> = {
  done: 'ui.flow.board.state.done',
  no_dates: 'ui.flow.board.state.noDates',
  late: 'ui.flow.board.state.late',
  attention: 'ui.flow.board.state.attention',
  future: 'ui.flow.board.state.future',
  empty: 'ui.flow.board.state.empty',
  on_track: 'ui.flow.board.state.onTrack'
}
const TONE: Partial<Record<ProjectStateKey, string>> = { done: 'is-ok', late: 'is-bad', attention: 'is-warn', on_track: 'is-ok' }

export function Banner({ view, project: p, onOpen, onClear }: { view: FlowBoardView; project: FlowProjectRow; onOpen: () => void; onClear: () => void }): ReactNode {
  const now = useNow()
  const { state, days } = projectState(p, p.sum, view.projects, dayOf(now))
  const color = view.board.categories.find((c) => c.id === p.categoryId)?.color ?? 'var(--text-3)'
  const day = (d: string): string => dateWords(startOf(d), now)
  const dates = p.start && p.end ? L('ui.flow.board.fromTo', { start: day(p.start), end: day(p.end) }) : ''
  return (
    <section className="fl-banner" style={{ ['--c' as string]: color }} aria-label={L('ui.flow.tile.project', { name: p.name })}>
      <i className="fl-dot" />
      <h2>{p.name}</h2>
      <span className={`fl-state ${TONE[state] ?? ''}`}>{L(WORDS[state], { days: days ?? 0 })}</span>
      {p.sum.total > 0 && <span className="fl-banner-p"><Bar done={p.sum.done} total={p.sum.total} />{L('ui.flow.board.percent', { n: Math.round((p.sum.done / p.sum.total) * 100) })}</span>}
      {dates && <span className="fl-banner-d">{dates}</span>}
      <span className="fl-gap" />
      <Btn small run={onOpen}>{L('ui.flow.board.openProject')}</Btn>
      <Btn small kind="quiet" icon={<FlIcon name="x" size={16} />} label={L('ui.flow.board.clearProject')} run={onClear} />
    </section>
  )
}
