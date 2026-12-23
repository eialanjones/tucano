// Create or edit an epic, at the side: its name, the three short texts every agent that takes one of its
// tasks reads (why, done when, out of scope), who looks after it, and (for a goal measured by a number) what
// it bets to move. Marking it done and deleting it live here too.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_EPIC_TEXT, MAX_EPIC_TITLE, type Epic, type EpicInput, type Goal } from '../../../../shared/goals'
import { call } from '../../rpc'
import { toast, type Agent } from '../../store'
import { AgentAvatar } from '../ui'
import { act } from './epics'
import { LeaveAsk, useLeaveAsk } from './LeaveAsk'

export function EpicPanel({ epic, goal, team, onClose, onSaved, onRemoved }: { epic?: Epic; goal?: Goal | undefined; team: Agent[]; onClose: () => void; onSaved: (e: Epic) => void; onRemoved: () => void }): ReactNode {
  const [title, setTitle] = useState(epic?.title ?? '')
  const [why, setWhy] = useState(epic?.why ?? '')
  const [doneWhen, setDoneWhen] = useState(epic?.doneWhen ?? '')
  const [outOfScope, setOutOfScope] = useState(epic?.outOfScope ?? '')
  const [agentId, setAgentId] = useState(epic?.agentId ?? '')
  const [bet, setBet] = useState(epic?.bet !== undefined ? String(epic.bet) : '')
  const [errors, setErrors] = useState<{ title?: string; bet?: string }>({})
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const number = goal?.measure.how === 'number'
  const agent = team.find((a) => a.id === agentId)
  // Typed text counts as unsaved once any field differs from how the panel opened.
  const fields = JSON.stringify([title, why, doneWhen, outOfScope, agentId, bet])
  const [opened] = useState(fields)
  const { asking, tryClose, stay } = useLeaveAsk(fields !== opened, busy, onClose)

  const save = async (state?: 'open' | 'done'): Promise<void> => {
    const err: typeof errors = {}
    if (!title.trim()) err.title = L('ui.epics.epicPanel.giveTheEpicAName')
    const b = bet.trim() ? Number(bet.replace(',', '.')) : undefined
    if (b !== undefined && !Number.isFinite(b)) err.bet = L('ui.epics.epicPanel.betHasToBeANumber')
    setErrors(err)
    if (Object.keys(err).length) return
    const input: EpicInput = {
      ...(epic ? { id: epic.id } : {}),
      goalId: goal?.id ?? epic?.goalId ?? '',
      title: title.trim(),
      why: why.trim(),
      doneWhen: doneWhen.trim(),
      outOfScope: outOfScope.trim(),
      agentId: agentId || null,
      bet: !goal ? (epic?.bet ?? null) : number && b !== undefined ? b : null,
      ...(state ? { state } : {})
    }
    setBusy(true)
    const r = await act(() => call('saveEpic', input), L('ui.epics.epicPanel.iCouldntSaveTheEpic'))
    setBusy(false)
    if (!r) return
    toast(!epic ? L('ui.epics.epicPanel.epicCreatedNowWriteItsTasks') : state === 'done' ? L('ui.epics.epicPanel.epicDone') : state === 'open' ? L('ui.epics.epicPanel.epicReopened') : L('ui.epics.epicPanel.epicSaved'))
    onSaved(r.value)
  }
  const remove = async (): Promise<void> => {
    if (!epic) return
    setBusy(true)
    const r = await act(() => call('removeEpic', { id: epic.id }), L('ui.epics.epicPanel.iCouldntDeleteTheEpic'))
    setBusy(false)
    if (!r) return
    toast(L('ui.epics.epicPanel.epicDeletedItsTasksStayOn'))
    onRemoved()
  }

  return (
    <>
      <div className="rv-shade" onClick={tryClose} />
      <aside className="bd-side" role="dialog" aria-label={epic ? L('ui.epics.epicPanel.editEpic') : L('ui.epics.epicPanel.newEpic')}>
        <div className="bd-side-body">
          <div className="bd-side-top">
            <div><b>{epic ? L('ui.epics.epicPanel.editEpic') : L('ui.epics.epicPanel.newEpic')}</b>{goal && <small>{goal.title}</small>}</div>
            <span className="bd-grow" />
            <button className="bd-icon-btn" onClick={tryClose} aria-label={L('ui.epics.epicPanel.close')}>✕</button>
          </div>
          <div className="bd-form">
            <input className="title-in" value={title} maxLength={MAX_EPIC_TITLE} autoFocus placeholder={L('ui.epics.epicPanel.epicName')} aria-label={L('ui.epics.epicPanel.epicName')} aria-invalid={!!errors.title} onChange={(e) => setTitle(e.target.value)} />
            {errors.title && <div className="ep-err" role="alert">{errors.title}</div>}
            <label>
              {L('ui.epics.epicPanel.whyDoesItExist')}
              <textarea value={why} maxLength={MAX_EPIC_TEXT} placeholder={L('ui.epics.epicPanel.whoeverTakesATaskFromHere')} onChange={(e) => setWhy(e.target.value)} />
            </label>
            <label>
              {L('ui.epics.epicPanel.doneWhen')}
              <textarea value={doneWhen} maxLength={MAX_EPIC_TEXT} placeholder={L('ui.epics.epicPanel.howToTellTheEpicIsFinished')} onChange={(e) => setDoneWhen(e.target.value)} />
            </label>
            <label>
              {L('ui.epics.epicPanel.outOfThisEpic')}
              <textarea value={outOfScope} maxLength={MAX_EPIC_TEXT} placeholder={L('ui.epics.epicPanel.whatIsntPartOfItSoNobody')} onChange={(e) => setOutOfScope(e.target.value)} />
            </label>
            <label>
              {L('ui.epics.epicPanel.whoLooksAfterIt')}
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">{L('ui.epics.epicPanel.nobodyInParticular')}</option>
                {team.map((a) => <option key={a.id} value={a.id}>{a.name}{a.role ? ` · ${a.role}` : ''}</option>)}
              </select>
              {agent && <span className="ep-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><AgentAvatar agent={agent} size={18} />{L('ui.epics.epicPanel.nameAnswersForThisEpic', { name: agent.name })}</span>}
            </label>
            {goal && number && (
              <label>
                {L('ui.epics.epicPanel.howMuchShouldThisEpicMove', { label: goal.measure.label, hasLabel: !!goal.measure.label })}
                <span className="ep-bet-row">
                  <input type="number" step="any" inputMode="decimal" value={bet} aria-invalid={!!errors.bet} onChange={(e) => setBet(e.target.value)} />
                  {goal.measure.unit && <span>{goal.measure.unit}</span>}
                </span>
                {errors.bet ? <span className="ep-err" role="alert">{errors.bet}</span> : <span className="ep-hint">{L('ui.epics.epicPanel.itIsABetNotAPromiseTheScreen')}</span>}
              </label>
            )}
            {ask && epic && (
              <div className="ep-confirm" role="alert">
                {L('ui.epics.epicPanel.deleteThisEpicItsTasksStay')}
                <div className="acts">
                  <button className="bd-btn quiet sm" disabled={busy} onClick={() => setAsk(false)}>{L('ui.epics.epicPanel.back')}</button>
                  <button className="bd-btn ink sm" disabled={busy} onClick={() => void remove()}>{L('ui.epics.epicPanel.deleteEpic')}</button>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="bd-side-foot">
          {asking ? (
            <LeaveAsk onStay={stay} onLeave={onClose} />
          ) : (
            <>
              {epic && <button className="bd-btn quiet danger" disabled={busy} onClick={() => setAsk(true)}>{L('ui.epics.epicPanel.delete')}</button>}
              <span className="bd-grow" />
              {epic && <button className="bd-btn soft" disabled={busy} onClick={() => void save(epic.state === 'done' ? 'open' : 'done')}>{epic.state === 'done' ? L('ui.epics.epicPanel.reopen') : L('ui.epics.epicPanel.markAsDone')}</button>}
              <button className="bd-btn ink" disabled={busy} onClick={() => void save()}>{epic ? L('ui.epics.epicPanel.save') : L('ui.epics.epicPanel.createEpic')}</button>
            </>
          )}
        </div>
      </aside>
    </>
  )
}
