// A new goal (or editing one): one sentence, then "how will we know", in the person's words. The three ways
// of knowing are written as sentences, never named; the optional "without letting it get worse" is a guard.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_GOAL_TITLE, type Goal, type GoalInput, type Measure, type MeasureHow } from '../../../../shared/goals'
import type { Schedule } from '../../../../shared/types'
import { call } from '../../rpc'
import { toast, type Agent } from '../../store'
import { act } from './epics'
import { LeaveAsk, useLeaveAsk } from './LeaveAsk'
import { WhenPick } from './WhenPick'

type Errors = Partial<Record<'title' | 'label' | 'start' | 'target' | 'agent' | 'glabel' | 'glimit', string>>

const num = (s: string): number | undefined => {
  const n = Number(s.trim().replace(',', '.'))
  return s.trim() && Number.isFinite(n) ? n : undefined
}

export function GoalDialog({ goal, team, onClose, onSaved }: { goal?: Goal; team: Agent[]; onClose: () => void; onSaved: (g: Goal) => void }): ReactNode {
  const m = goal?.measure
  const [title, setTitle] = useState(goal?.title ?? '')
  const [how, setHow] = useState<MeasureHow>(m?.how ?? 'work')
  const [label, setLabel] = useState(m?.label ?? '')
  const [start, setStart] = useState(m?.start !== undefined ? String(m.start) : '')
  const [target, setTarget] = useState(m?.target !== undefined ? String(m.target) : '')
  const [agentMeasures, setAgentMeasures] = useState(!!m?.agentId)
  const [agentId, setAgentId] = useState(m?.agentId ?? team[0]?.id ?? '')
  const [schedule, setSchedule] = useState<Schedule>(m?.schedule ?? { days: [1], time: '09:00' })
  const [guardOn, setGuardOn] = useState(!!goal?.guard)
  const [glabel, setGlabel] = useState(goal?.guard?.label ?? '')
  const [gdir, setGdir] = useState<'below' | 'above'>(goal?.guard?.direction ?? 'below')
  const [glimit, setGlimit] = useState(goal?.guard ? String(goal.guard.limit) : '')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const noAgents = team.length === 0
  // A goal fed by a source keeps being measured by it: no switching how, no picking who.
  const fed = m?.source === 'feed'
  const byAgent = !fed && (how === 'check' || (how === 'number' && agentMeasures))
  // Typed text counts as unsaved once any field differs from how the dialog opened.
  const fields = JSON.stringify([title, how, label, start, target, agentMeasures, agentId, schedule, guardOn, glabel, gdir, glimit])
  const [opened] = useState(fields)
  const { asking, tryClose, stay } = useLeaveAsk(fields !== opened, busy, onClose)

  const submit = async (): Promise<void> => {
    const err: Errors = {}
    if (!title.trim()) err.title = L('ui.epics.goalDialog.writeInOneSentenceWhatYou')
    if (how !== 'work' && !label.trim()) err.label = how === 'number' ? L('ui.epics.goalDialog.sayWhichNumberItIsForExample') : L('ui.epics.goalDialog.writeTheConditionInYourOwn')
    if (how === 'number') {
      if (!fed && num(start) === undefined) err.start = L('ui.epics.goalDialog.typeANumber')
      if (num(target) === undefined) err.target = L('ui.epics.goalDialog.typeANumber')
      else if (!fed && num(start) === num(target)) err.target = L('ui.epics.goalDialog.targetHasToDifferFromWhere')
    }
    if (byAgent && !agentId) err.agent = L('ui.epics.goalDialog.pickWhoWillMeasureIt')
    if (guardOn && how !== 'work') {
      if (!glabel.trim()) err.glabel = L('ui.epics.goalDialog.sayWhatCantGetWorse')
      if (num(glimit) === undefined) err.glimit = L('ui.epics.goalDialog.typeTheLimitNumbersOnly')
    }
    setErrors(err)
    if (Object.keys(err).length) return
    // A fed goal keeps the start it already has, unchanged; a manual goal's start was validated above.
    const startValue = fed ? m?.start : num(start)
    const measure: Measure =
      how === 'work'
        ? { how }
        : { how, label: label.trim(), ...(m?.unit ? { unit: m.unit } : {}), ...(how === 'number' ? { ...(startValue !== undefined ? { start: startValue } : {}), target: num(target)! } : {}), ...(byAgent ? { agentId, schedule } : {}), ...(m?.routineId && byAgent ? { routineId: m.routineId } : {}) }
    const input: GoalInput = {
      ...(goal ? { id: goal.id } : {}),
      title: title.trim(),
      measure,
      ...(guardOn && how !== 'work' ? { guard: { label: glabel.trim(), limit: num(glimit)!, direction: gdir } } : goal ? { guard: null } : {})
    }
    setBusy(true)
    const r = await act(() => call('saveGoal', input), L('ui.epics.goalDialog.iCouldntSaveTheGoal'))
    setBusy(false)
    if (!r) return
    const name = byAgent ? (team.find((a) => a.id === agentId)?.name ?? '') : ''
    toast(goal ? L('ui.epics.goalDialog.goalSaved') : name ? L('ui.epics.goalDialog.goalCreatedNameTakesTheReadings', { name }) : L('ui.epics.goalDialog.goalCreatedNowAddTheEpics'))
    onSaved(r.value)
  }

  const opt = (id: MeasureHow, head: string, small: string, disabled = false): ReactNode => (
    <button type="button" className="ng-opt" role="radio" aria-checked={how === id} disabled={disabled} onClick={() => setHow(id)}>
      <span className="rd" />
      <span><b>{head}</b><small>{small}</small></span>
    </button>
  )
  const numberFields = (
    <>
      <label htmlFor="ng-label">{L('ui.epics.goalDialog.whichNumberIsIt')}</label>
      <input id="ng-label" type="text" value={label} maxLength={120} aria-invalid={!!errors.label} placeholder={L('ui.epics.goalDialog.eGSupportScore')} onChange={(e) => setLabel(e.target.value)} />
      {errors.label && <div className="ng-err" role="alert">{errors.label}</div>}
      <div className="ng-row">
        {!fed && (
          <div>
            <label htmlFor="ng-start">{L('ui.epics.goalDialog.whereIsItToday')}</label>
            <input id="ng-start" type="number" step="any" inputMode="decimal" value={start} aria-invalid={!!errors.start} onChange={(e) => setStart(e.target.value)} />
            {errors.start && <div className="ng-err" role="alert">{errors.start}</div>}
          </div>
        )}
        <div>
          <label htmlFor="ng-target">{L('ui.epics.goalDialog.whatIsTheTarget')}</label>
          <input id="ng-target" type="number" step="any" inputMode="decimal" value={target} aria-invalid={!!errors.target} onChange={(e) => setTarget(e.target.value)} />
          {errors.target && <div className="ng-err" role="alert">{errors.target}</div>}
        </div>
      </div>
    </>
  )
  const agentSelect = (
    <>
      <label htmlFor="ng-agent">{L('ui.epics.goalDialog.whoMeasuresIt')}</label>
      <select id="ng-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-invalid={!!errors.agent}>
        {team.map((a) => <option key={a.id} value={a.id}>{a.name}{a.role ? ` · ${a.role}` : ''}</option>)}
      </select>
      {errors.agent && <div className="ng-err" role="alert">{errors.agent}</div>}
      <div className="lbl">{L('ui.epics.goalDialog.when')}</div>
      <WhenPick value={schedule} onChange={setSchedule} />
    </>
  )

  return (
    <>
      <div className="rv-shade" onClick={tryClose} />
      <div className="ng" role="dialog" aria-modal="true" aria-label={goal ? L('ui.epics.goalDialog.editGoal') : L('ui.epics.goalDialog.newGoal')}>
        <div className="ng-body">
          <h3>{goal ? L('ui.epics.goalDialog.editGoal') : L('ui.epics.goalDialog.newGoal')}</h3>
          <label htmlFor="ng-what">{L('ui.epics.goalDialog.whatDoYouWantToReach')}</label>
          <input id="ng-what" type="text" value={title} maxLength={MAX_GOAL_TITLE} autoFocus aria-invalid={!!errors.title} placeholder={L('ui.epics.goalDialog.eGCustomersLeaveSupportSatisfied')} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()} />
          {errors.title && <div className="ng-err" role="alert">{errors.title}</div>}

          {fed ? (
            <div className="ng-sub fd-fixed">
              {numberFields}
              <p className="fd-fixed-note">{L('ui.epics.goalDialog.measuredByASourceTheNumber')}</p>
            </div>
          ) : (
            <>
          <div className="lbl" id="ng-how">{L('ui.epics.goalDialog.howWillWeKnowWeGotThere')}</div>
          <div className="ng-opts" role="radiogroup" aria-labelledby="ng-how">
            {opt('work', L('ui.epics.goalDialog.whenThisGoalsEpicsAreAccepted'), L('ui.epics.goalDialog.boardCountsByItselfWithEvery'))}
            {opt('number', L('ui.epics.goalDialog.whenANumberReachesTheTarget'), L('ui.epics.goalDialog.youOrAnAgentWriteTheNumber'))}
            {how === 'number' && (
              <div className="ng-sub">
                {numberFields}
                <div className="lbl">{L('ui.epics.goalDialog.whoWritesTheNumberDown')}</div>
                <div className="ng-guard">
                  <button type="button" className="ng-tag" aria-pressed={!agentMeasures} onClick={() => setAgentMeasures(false)}>{L('ui.epics.goalDialog.me')}</button>
                  <button type="button" className="ng-tag" aria-pressed={agentMeasures} disabled={noAgents} onClick={() => setAgentMeasures(true)}>{L('ui.epics.goalDialog.agentOnASchedule')}</button>
                </div>
                {agentMeasures && agentSelect}
              </div>
            )}
            {opt('check', L('ui.epics.goalDialog.whenAConditionHolds'), noAgents ? L('ui.epics.goalDialog.needsAnAgentOnTheTeamToCheck') : L('ui.epics.goalDialog.agentChecksEverySoOftenAnd'), noAgents)}
            {how === 'check' && (
              <div className="ng-sub">
                <label htmlFor="ng-cond">{L('ui.epics.goalDialog.whatIsTheCondition')}</label>
                <input id="ng-cond" type="text" value={label} maxLength={160} aria-invalid={!!errors.label} placeholder={L('ui.epics.goalDialog.eGNoCustomerWaitsOver1Day')} onChange={(e) => setLabel(e.target.value)} />
                {errors.label && <div className="ng-err" role="alert">{errors.label}</div>}
                {agentSelect}
              </div>
            )}
          </div>
            </>
          )}

          {how !== 'work' && (
            <>
              <div className="lbl">{L('ui.epics.goalDialog.withoutLettingItGetWorse')}<small>{L('ui.epics.goalDialog.optionalTheGoalDoesntCount')}</small></div>
              {guardOn ? (
                <>
                  <input type="text" value={glabel} maxLength={120} aria-label={L('ui.epics.goalDialog.whatCantGetWorse')} aria-invalid={!!errors.glabel} placeholder={L('ui.epics.goalDialog.eGResponseTime')} onChange={(e) => setGlabel(e.target.value)} />
                  {errors.glabel && <div className="ng-err" role="alert">{errors.glabel}</div>}
                  <div className="ng-row" style={{ marginTop: 10 }}>
                    <select value={gdir} onChange={(e) => setGdir(e.target.value as 'below' | 'above')} aria-label={L('ui.epics.goalDialog.direction')}>
                      <option value="below">{L('ui.epics.goalDialog.hasToStayBelow')}</option>
                      <option value="above">{L('ui.epics.goalDialog.hasToStayAbove')}</option>
                    </select>
                    <div>
                      <input type="number" step="any" inputMode="decimal" value={glimit} aria-label={L('ui.epics.goalDialog.limit')} aria-invalid={!!errors.glimit} onChange={(e) => setGlimit(e.target.value)} />
                      {errors.glimit && <div className="ng-err" role="alert">{errors.glimit}</div>}
                    </div>
                  </div>
                  <div className="ng-guard" style={{ marginTop: 10 }}><button type="button" className="ng-tag" onClick={() => setGuardOn(false)}>{L('ui.epics.goalDialog.removeTheGuard')}</button></div>
                </>
              ) : (
                <div className="ng-guard"><button type="button" className="ng-tag" onClick={() => setGuardOn(true)}>+ {L('ui.epics.goalDialog.addAGuard')}</button></div>
              )}
            </>
          )}
        </div>
        <div className="ng-foot">
          {asking ? (
            <LeaveAsk onStay={stay} onLeave={onClose} />
          ) : (
            <>
              <button className="bd-btn quiet" disabled={busy} onClick={tryClose}>{L('ui.epics.goalDialog.cancel')}</button>
              <button className="bd-btn ink" disabled={busy} onClick={() => void submit()}>{goal ? L('ui.epics.goalDialog.save') : L('ui.epics.goalDialog.createGoal')}</button>
            </>
          )}
        </div>
      </div>
    </>
  )
}
