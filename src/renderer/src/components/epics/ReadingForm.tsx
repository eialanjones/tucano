// "Atualizar": the person takes a reading of a goal's number (or says whether its condition holds) right on
// the goal's card, when no agent takes them.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Goal, Reading } from '../../../../shared/goals'
import { call } from '../../rpc'
import { toast } from '../../store'
import { act } from './epics'

export function ReadingForm({ goal, last, onClose }: { goal: Goal; last: Reading | undefined; onClose: () => void }): ReactNode {
  const check = goal.measure.how === 'check'
  const [value, setValue] = useState('')
  const [holds, setHolds] = useState<boolean | null>(null)
  const [note, setNote] = useState('')
  const [guard, setGuard] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const save = async (): Promise<void> => {
    const n = check ? (holds ? 1 : 0) : Number(value.replace(',', '.'))
    if (check ? holds === null : !value.trim() || !Number.isFinite(n)) return setError(check ? L('ui.epics.readingForm.pickOneOfTheTwoAnswers') : L('ui.epics.readingForm.typeTodaysNumberDigitsOnly'))
    const g = guard.trim() ? Number(guard.replace(',', '.')) : undefined
    if (g !== undefined && !Number.isFinite(g)) return setError(L('ui.epics.readingForm.guardValueHasToBeANumber'))
    setError('')
    setBusy(true)
    const r = await act(() => call('addReading', { goalId: goal.id, value: n, ...(note.trim() ? { note: note.trim() } : {}), ...(g !== undefined ? { guardValue: g } : {}) }), L('ui.epics.readingForm.iCouldntSaveIt'))
    setBusy(false)
    if (!r) return
    toast(L('ui.epics.readingForm.savedTheChartAlreadyChanged'))
    onClose()
  }

  return (
    <div className="ep-read" role="group" aria-label={L('ui.epics.readingForm.updateTheGoal')}>
      <div className="row">
        {check ? (
          <span className="bd-pick txt" role="group" aria-label={L('ui.epics.readingForm.doesTheConditionHold')}>
            <button type="button" aria-pressed={holds === true} onClick={() => setHolds(true)}>{L('ui.epics.readingForm.itHolds')}</button>
            <button type="button" aria-pressed={holds === false} onClick={() => setHolds(false)}>{L('ui.epics.readingForm.notYet')}</button>
          </span>
        ) : (
          <label>
            {L('ui.epics.readingForm.whereIsItNow')}
            <input type="number" step="any" inputMode="decimal" value={value} placeholder={last ? String(last.value) : ''} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} autoFocus />
          </label>
        )}
        {goal.guard && (
          <label>
            {L('ui.epics.readingForm.labelToday', { label: goal.guard.label })}
            <input type="number" step="any" inputMode="decimal" value={guard} placeholder={L('ui.epics.readingForm.optional')} onChange={(e) => setGuard(e.target.value)} />
          </label>
        )}
      </div>
      <label>
        {check ? L('ui.epics.readingForm.whatShowsItOptional') : L('ui.epics.readingForm.anyNoteOptional')}
        <textarea value={note} maxLength={600} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <div className="ep-err" role="alert">{error}</div>}
      <div className="row">
        <button className="bd-btn ink sm" disabled={busy} onClick={() => void save()}>{L('ui.epics.readingForm.save')}</button>
        <button className="bd-btn quiet sm" disabled={busy} onClick={onClose}>{L('ui.epics.readingForm.cancel')}</button>
      </div>
    </div>
  )
}
