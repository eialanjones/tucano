// Between two stages while the board is being customized: a + that becomes the name of the new stage.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { act } from '../../../store/flow'
import { COLORS, FlIcon } from '../symbols'
import { Btn } from '../ui'

export function NewStage({ view, before, last, onMade }: { view: FlowBoardView; before: string; last: boolean; onMade: (stageId: string) => void }): ReactNode {
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const writing = name !== null
  useEffect(() => {
    if (writing) (field.current?.focus({ preventScroll: true }), field.current?.closest('.fl-newstage')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }, [writing])
  const { board } = view
  // The first color no stage wears yet, so the new one is told apart.
  const color = COLORS.find((c) => !board.stages.some((s) => s.color === c)) ?? COLORS[0]
  const make = async (): Promise<void> => {
    const words = name?.trim()
    if (!words || busy) return
    setBusy(true)
    const out = await act(() => call('flowAddStage', { boardId: board.id, version: board.version, before, name: words, color }), { board: board.id })
    setBusy(false)
    if (!out) return // what was typed stays
    setName(null)
    if (out.id) onMade(out.id)
  }
  if (!writing) return <div className={`fl-gapadd ${last ? 'is-last' : ''}`}><button type="button" aria-label={L('ui.flow.board.newStageHere', { stage: board.stages.find((s) => s.id === before)?.name ?? '' })} title={L('ui.flow.board.newStage')} onClick={() => setName('')}><FlIcon name="plus" size={16} />{last && <span>{L('ui.flow.board.newStage')}</span>}</button></div>
  return (
    <form className="fl-newstage" onSubmit={(e) => (e.preventDefault(), void make())} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setName(null))}>
      <input ref={field} value={name} maxLength={60} placeholder={L('ui.flow.board.stageName')} aria-label={L('ui.flow.board.stageName')} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      <span className="fl-row"><Btn kind="main" small disabled={!name.trim()} run={make}>{L('ui.flow.board.createStage')}</Btn><Btn kind="quiet" small run={() => setName(null)}>{L('ui.flow.common.cancel')}</Btn></span>
    </form>
  )
}
