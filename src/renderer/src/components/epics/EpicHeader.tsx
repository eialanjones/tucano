// Above the columns on an epic's page, on the same four tracks as the columns: how far the epic is and how
// much is left. Its briefing and editing it sit behind the card's "⋯" (EpicBrief.tsx): the agents read the
// briefing every time, the person only now and then, and the page stays light.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { progressOf, type Epic, type EpicNote, type Goal } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import type { Agent } from '../../store'
import { Bar, Legend } from './Bar'
import { BurnCard } from './Burn'
import { EpicMenu } from './EpicBrief'
import { fmt, waitingTasks } from './epics'
import { burnOutlook } from './outlook'

interface Props {
  epic: Epic
  goal: Goal
  tasks: Task[] // the epic's own
  allTasks: Task[]
  notes: EpicNote[] // newest first
  agents: Map<string, Agent>
  now: number
  onEdit: () => void
  onDecide: (t: Task) => void
  onAddTask: () => void
}

export function EpicHeader({ epic, goal, tasks, allTasks, notes, agents, now, onEdit, onDecide, onAddTask }: Props): ReactNode {
  const p = progressOf(tasks)
  const waiting = waitingTasks(tasks)
  const first = waiting[0]
  const unlocks = first ? allTasks.filter((x) => x.blockedBy === first.id && x.state !== 'done').length : 0
  const bet = goal.measure.how === 'number' && epic.bet !== undefined ? L('ui.epics.epicHeader.betDropFmt', { bet: epic.bet >= 0, fmt: fmt(Math.abs(epic.bet)), hasLabel: !!goal.measure.label, label: goal.measure.label }) : ''
  const owner = epic.agentId ? agents.get(epic.agentId) : undefined
  const outlook = burnOutlook(tasks, now, L('ui.epics.epicHeader.epic'))
  return (
    <div className="ep-grid above">
      <section className="ep-card w2 has-menu">
        <EpicMenu epic={epic} notes={notes} tasks={allTasks} agents={agents} onEdit={onEdit} />
        <div className="ep-eyebrow">{epic.state === 'done' ? L('ui.epics.epicHeader.epicDone') : L('ui.epics.epicHeader.epicProgress')}</div>
        {p.total ? (
          <>
            <div className="ep-num" style={{ marginTop: 10 }}><b>{L('ui.epics.epicHeader.acceptedOfTotal', { accepted: p.accepted, total: p.total })}</b><small>{L('ui.epics.epicHeader.tasksAccepted')}</small></div>
            <Bar p={p} />
            <Legend p={p} />
          </>
        ) : (
          <>
            <div className="ep-num" style={{ marginTop: 10 }}><b>{L('ui.epics.epicHeader.noTasks')}</b></div>
            <div className="ep-sub">{L('ui.epics.epicHeader.splitTheEpicIntoSmallTasks')}</div>
          </>
        )}
        {(bet || owner) && <div className="ep-sub">{[bet, owner ? L('ui.epics.epicHeader.nameLooksAfterThisEpic', { name: owner.name }) : ''].filter(Boolean).join(' ')}</div>}
        <div className="ep-gap" />
        {first ? (
          <div className="ep-you" role="status">
            <span className="dot" />
            <span><b>{waiting.length === 1 ? L('ui.epics.epicHeader.n1DecisionWaitsForYou') : L('ui.epics.epicHeader.waitingcountDecisionsWait', { waitingCount: waiting.length })}</b>{unlocks > 0 ? ' ' + (unlocks === 1 ? L('ui.epics.epicHeader.oneTaskDependsOnIt') : L('ui.epics.epicHeader.unlocksTasksDependOnIt', { unlocks })) : ''}</span>
            <span className="bd-grow" />
            <button className="bd-btn ink sm" onClick={() => onDecide(first)}>{L('ui.epics.epicHeader.seeAndDecide')}</button>
          </div>
        ) : !p.total ? (
          <div className="ep-you clear"><span className="dot" /><span>{L('ui.epics.epicHeader.startByWritingTheFirstTask')}</span><span className="bd-grow" /><button className="bd-btn ink sm" onClick={onAddTask}>{L('ui.epics.epicHeader.splitIntoTasks')}</button></div>
        ) : (
          <div className="ep-you clear"><span className="dot" /><span>{L('ui.epics.epicHeader.nothingWaitsForYouTheTeam')}</span></div>
        )}
      </section>
      <BurnCard outlook={outlook} />
    </div>
  )
}
