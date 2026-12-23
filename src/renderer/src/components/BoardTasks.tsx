// Small pieces of a task's card shared around the app, and the box that picks when a routine works on it.
import { useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { type Schedule } from '../../../shared/types'
import { type Agent } from '../store'
import { routineWords } from './routines-view'
import { AgentAvatar } from './ui'

export const Face = ({ agent, size = 22, busy }: { agent: Agent | undefined; size?: number; busy?: boolean }): ReactNode => (agent ? <span className="bd-av"><AgentAvatar agent={agent} size={size} busy={busy} /></span> : <span className={`bd-none ${size > 24 ? 'md' : ''}`} />)
export const Check = (): ReactNode => <svg className="bd-ck" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" /><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>

// ---------- repeat until it's done ----------

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const WEEKDAYS = [1, 2, 3, 4, 5]
const sameDays = (a: number[], b: number[]): boolean => a.length === b.length && b.every((d) => a.includes(d))

// When the agent works on it: every day or Monday to Friday, at one time. A schedule that was made elsewhere
// (other days) shows no choice picked and keeps its days until one is chosen.
// A schedule made in Rotinas with more than days and one time (several times, once, a date, a day of the
// month) would come back flattened to days and one time, so it is only shown there, in words.
export function WhenBox({ from, action, busy, onSubmit }: { from?: Schedule; action: string; busy: boolean; onSubmit: (s: Schedule) => void }): ReactNode {
  const [days, setDays] = useState(from?.days ?? WEEKDAYS)
  const [time, setTime] = useState(from?.time ?? '09:00')
  if (from && (from.times || from.once || from.date || from.monthDay)) {
    return (
      <>
        <span>{routineWords({ schedule: from })}</span>
        <small className="bd-rep-hint">{L('ui.boardTasks.thisScheduleWasMadeInRoutines')}</small>
      </>
    )
  }
  return (
    <div className="bd-rep">
      <span className="bd-pick" role="group" aria-label={L('ui.boardTasks.onWhichDays')}>
        <button type="button" aria-pressed={sameDays(days, EVERY_DAY)} onClick={() => setDays(EVERY_DAY)}>{L('ui.boardTasks.everyDay')}</button>
        <button type="button" aria-pressed={sameDays(days, WEEKDAYS)} onClick={() => setDays(WEEKDAYS)}>{L('ui.boardTasks.monToFri')}</button>
      </span>
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={L('ui.boardTasks.time')} />
      <button type="button" className="bd-btn soft sm" disabled={busy || !time} onClick={() => onSubmit({ days, time })}>{action}</button>
    </div>
  )
}
