// One epic as a row on the board's four tracks: its name and why, where it stands (the bar, or what the
// number did after it), and a word for what it needs.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { movedAfter, progressOf, type Epic, type Goal, type Reading } from '../../../../shared/goals'
import type { Task } from '../../../../shared/types'
import type { Agent } from '../../store'
import { Face } from '../BoardTasks'
import { Bar } from './Bar'
import { fmt } from './epics'

export function EpicRow({ n, epic, goal, tasks, readings, agent, onOpen }: { n: number; epic: Epic; goal: Goal; tasks: Task[]; readings: Reading[]; agent: Agent | undefined; onOpen: () => void }): ReactNode {
  const p = progressOf(tasks)
  const number = goal.measure.how === 'number'
  const bet = number && epic.bet !== undefined ? L('ui.epics.epicRow.betWasToDropFmt', { bet: epic.bet >= 0, fmt: fmt(Math.abs(epic.bet)) }) : ''
  // While the epic is open the bet is still on: "bet: rise 4", not "the bet was".
  const betNow = number && epic.bet !== undefined ? L('ui.epics.epicRow.betDropFmt', { bet: epic.bet >= 0, fmt: fmt(Math.abs(epic.bet)) }) : ''
  const moved = number ? movedAfter(epic, readings) : undefined
  const name = goal.measure.label || L('ui.epics.epicRow.number')

  let middle: ReactNode
  if (epic.state === 'done' && number) {
    // What happened after it, never why: the number moved, and nothing here says the epic moved it.
    middle = moved !== undefined
      ? <><span className="ep-bet">{L('ui.epics.epicRow.afterItNameWentDown', { name, moved: moved >= 0 })} <b>{fmt(Math.abs(moved))}</b></span>{bet && <small>{bet}</small>}</>
      : <><span className="ep-bet">{L('ui.epics.epicRow.done')}</span><small>{[L('ui.epics.epicRow.noNewReadingYet'), bet].filter(Boolean).join(' · ')}</small></>
  } else if (!p.total) {
    middle = <><Bar p={p} unk={1} small /><small>{[L('ui.epics.epicRow.noTasksYet'), betNow].filter(Boolean).join(' · ')}</small></>
  } else {
    const parts = [L('ui.epics.epicRow.acceptedOfTotalAccepted', { accepted: p.accepted, total: p.total })]
    if (p.doing) parts.push(L('ui.epics.epicRow.doingInProgress', { doing: p.doing }))
    else if (!p.accepted && !p.waiting) parts.push(L('ui.epics.epicRow.hasntStarted'))
    if (betNow) parts.push(betNow)
    middle = <><Bar p={p} small /><small>{parts.filter(Boolean).join(' · ')}</small></>
  }

  const pill = epic.state === 'done' ? <span className="ep-pill none">{L('ui.epics.epicRow.done')}</span>
    : p.waiting ? <span className="ep-pill you">{L('ui.epics.epicRow.waitsForYou')}</span>
    : !p.total ? <span className="ep-pill none">{L('ui.epics.epicRow.splitIntoTasks')}</span>
    : p.accepted === p.total ? <span className="ep-pill ok">{L('ui.epics.epicRow.allAccepted')}</span>
    : p.doing || p.accepted ? <span className="ep-pill ok">{L('ui.epics.epicRow.moving')}</span>
    : <span className="ep-pill none">{L('ui.epics.epicRow.queued')}</span>

  return (
    <button className={`ep-row ${epic.state === 'done' ? 'done' : ''}`} onClick={onOpen} aria-label={L('ui.epics.epicRow.epicNTitle', { n, title: epic.title })}>
      <span className="c1">
        <span className="ix">{n}</span>
        <span className="tx"><span className="t">{epic.title}</span>{epic.why && <span className="w">{epic.why}</span>}</span>
      </span>
      <span className="c2">{middle}</span>
      <span className="c3">
        {pill}
        <span className="bd-grow" />
        {agent && <Face agent={agent} size={24} />}
        <span className="ep-chev" aria-hidden="true">›</span>
      </span>
    </button>
  )
}
