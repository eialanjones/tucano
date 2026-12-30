// What agents read about the whole board, and what each stage says, to be seen together.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { isPaused } from '../../../../../shared/flow/rules'
import { call } from '../../../rpc'
import { useNow } from '../../../store/flow'
import { Icon } from '../../ui'
import { StageMark } from '../symbols'
import { Group, Words } from './parts'
import { Err, useRules } from './saver'

const MAX_TEXT = 8_000

export function GuideTab({ onStage }: { onStage: (id: string) => void }): ReactNode {
  const { view, save } = useRules()
  const now = useNow()
  const { guide, stages } = view.board
  return (
    <>
      <Group title={L('ui.flow.rules.forWholeBoard')} note={L('ui.flow.rules.guideAbout')}>
        <div className="fl-field fl-r-text is-tall"><Words of="guide" multi value={guide} label={L('ui.flow.rules.forWholeBoard')} max={MAX_TEXT} placeholder={L('ui.flow.rules.guideHint')} onSave={(v) => save('guide', (on) => call('flowEditBoard', { ...on, guide: v }), (b) => ({ ...b, guide: v }))} /><Err of="guide" /></div>
      </Group>
      <Group title={L('ui.flow.rules.eachStage')}>
        <ul className="fl-r-parts">
          {stages.map((s, i) => (
            <li key={s.id}>
              <button type="button" className="fl-r-row is-tall" aria-label={L('ui.flow.board.customizeStage', { stage: s.name })} onClick={() => onStage(s.id)}>
                <StageMark index={i} of={stages.length} done={s.done} paused={isPaused(s, now)} color={s.color} />
                <span><b>{s.name}</b><small className={s.guide.trim() || s.exit.trim() ? 'is-two' : undefined}>{s.guide.trim() || (s.exit.trim() ? L('ui.flow.board.leavesWhen', { exit: s.exit.trim() }) : L('ui.flow.rules.nothingWritten'))}</small></span>
                <Icon name="edit" size={15} />
              </button>
            </li>
          ))}
        </ul>
      </Group>
    </>
  )
}
