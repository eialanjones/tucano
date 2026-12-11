// A goal's or an epic's card under a Tuca reply (src/core/goal-proposals.ts): what it would make, or only
// what it would change (as it was → as it will be), in the board's own words. The card around it, with
// Aplicar and Descartar, is Tuca.tsx's.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Guard, Measure } from '../../../../shared/goals'
import type { Agent, EpicChange, EpicCard as EpicProposal, GoalChange, GoalCard as GoalProposal } from '../../../../shared/types'
import { navigate } from '../../store'
import { Icon } from '../ui'
import { scheduleWords } from '../routines-view'
import { fmt, withUnit } from './epics'

type Parts = { head: ReactNode; body: ReactNode; done: ReactNode; apply: string }
type AgentOf = (id: string) => Agent | undefined

const none = (): string => L('ui.epics.goalProposal.none')

// How we will know it got there, as the new-goal dialog says it.
function howWords(m: Measure): string {
  if (m.how === 'work') return L('ui.epics.goalProposal.whenThisGoalsEpicsAreAccepted')
  if (m.how === 'check') return L('ui.epics.goalProposal.whenThisHoldsLabel', { label: m.label ?? '' })
  const from = m.start !== undefined ? L('ui.epics.goalProposal.todayWithunit', { withUnit: withUnit(m.start, m.unit) }) : ''
  return L('ui.epics.goalProposal.whenTheNumberReachesWithunit', { label: m.label, hasLabel: m.label != null, withUnit: withUnit(m.target ?? 0, m.unit), from })
}
function whoWords(m: Measure, agentOf: AgentOf): string {
  if (m.how === 'work') return L('ui.epics.goalProposal.boardCountsByItself')
  if (!m.agentId) return L('ui.epics.goalProposal.youWriteItDown')
  const when = m.schedule ? ` (${scheduleWords(m.schedule)})` : ''
  return `${agentOf(m.agentId)?.name ?? L('ui.epics.goalProposal.agent')}${when}`
}
const guardWords = (g: Guard | null | undefined): string => (g ? `${g.label} ${g.direction === 'below' ? L('ui.epics.goalProposal.below') : L('ui.epics.goalProposal.above')} ${fmt(g.limit)}` : none())
const goalState = (s: GoalChange['state']): string => (s === 'archived' ? L('ui.epics.goalProposal.archived') : L('ui.epics.goalProposal.active'))
const epicState = (s: EpicChange['state']): string => (s === 'done' ? L('ui.epics.goalProposal.done') : L('ui.epics.goalProposal.open'))

function Rows({ rows }: { rows: [string, string, string][] }): ReactNode {
  if (!rows.length) return null
  return (
    <div className="proposal-rows small">
      {rows.map(([label, before, after]) => (
        <div key={label}>
          <span className="muted">{label}</span>
          <span>
            <s className="muted">{before || '—'}</s> → <b>{after || '—'}</b>
          </span>
        </div>
      ))}
    </div>
  )
}
function Facts({ facts }: { facts: [string, string | undefined][] }): ReactNode {
  return (
    <div className="gp-facts small">
      {facts.filter(([, v]) => !!v).map(([label, value]) => (
        <div key={label}>
          <span className="muted">{label}</span>
          <span>{value}</span>
        </div>
      ))}
    </div>
  )
}
const Head = ({ icon, title, sub }: { icon: 'gauge' | 'layers'; title: string; sub: string }): ReactNode => (
  <>
    <span className="proposal-icon">
      <Icon name={icon} size={18} />
    </span>
    <div className="grow">
      <strong>{title}</strong>
      <span className="muted small">{sub}</span>
    </div>
  </>
)
const onBoard = (epic?: string): ReactNode => (
  <button className="link" onClick={() => navigate({ kind: 'board', tab: 'epics', ...(epic ? { epic } : {}) })}>
    {L('ui.epics.goalProposal.seeOnTheBoard')}
  </button>
)

function goalParts(p: GoalProposal, agentOf: AgentOf, title: string): Parts {
  const g = p.goal
  if (!p.goalId) {
    return {
      head: <Head icon="gauge" title={g.title ?? ''} sub={L('ui.epics.goalProposal.newGoal')} />,
      body: (
        <Facts
          facts={[
            [L('ui.epics.goalProposal.howWeWillKnow'), g.measure && howWords(g.measure)],
            [L('ui.epics.goalProposal.whoMeasures'), g.measure && whoWords(g.measure, agentOf)],
            [L('ui.epics.goalProposal.withoutLettingItGetWorse'), g.guard ? guardWords(g.guard) : undefined],
            [L('ui.epics.goalProposal.inFocus'), p.focus ? L('ui.epics.goalProposal.becomesTheGoalInFocus') : undefined]
          ]}
        />
      ),
      done: onBoard(),
      apply: L('ui.epics.goalProposal.createGoal')
    }
  }
  const b = p.before ?? {}
  const rows: [string, string, string][] = []
  if (g.title !== undefined) rows.push([L('ui.epics.goalProposal.goal'), b.title ?? '', g.title])
  if (g.measure !== undefined) {
    const was = b.measure
    if (!was || howWords(was) !== howWords(g.measure)) rows.push([L('ui.epics.goalProposal.howWeWillKnow'), was ? howWords(was) : '', howWords(g.measure)])
    if (!was || whoWords(was, agentOf) !== whoWords(g.measure, agentOf)) rows.push([L('ui.epics.goalProposal.whoMeasures'), was ? whoWords(was, agentOf) : '', whoWords(g.measure, agentOf)])
  }
  if (g.guard !== undefined) rows.push([L('ui.epics.goalProposal.withoutLettingItGetWorse'), guardWords(b.guard), guardWords(g.guard)])
  if (g.state !== undefined) rows.push([L('ui.epics.goalProposal.status'), goalState(b.state), goalState(g.state)])
  return {
    head: <Head icon="gauge" title={g.title ?? title} sub={L('ui.epics.goalProposal.changeToTheGoal')} />,
    body: (
      <>
        <Rows rows={rows} />
        {p.focus && <p className="hint">{L('ui.epics.goalProposal.itBecomesTheGoalInFocus')}</p>}
      </>
    ),
    done: onBoard(),
    apply: L('ui.epics.goalProposal.applyChange')
  }
}

function Tasks({ p, agentOf }: { p: EpicProposal; agentOf: AgentOf }): ReactNode {
  if (!p.tasks?.length) return null
  return (
    <div className="gp-tasks small">
      <span className="muted">{p.epicId ? L('ui.epics.goalProposal.newTasks') : L('ui.epics.goalProposal.firstTasks')}</span>
      <ol>
        {p.tasks.map((t) => (
          <li key={t.title}>
            <span>{t.title}</span>
            {t.agentId && agentOf(t.agentId) && <span className="muted">{agentOf(t.agentId)!.name}</span>}
          </li>
        ))}
      </ol>
    </div>
  )
}

function epicParts(p: EpicProposal, agentOf: AgentOf, title: string): Parts {
  const e = p.epic
  const who = (id: string | null | undefined): string => (id ? (agentOf(id)?.name ?? L('ui.epics.goalProposal.agent2')) : none())
  const bet = (n: number | null | undefined): string => (n === null || n === undefined ? none() : fmt(n))
  const sub = p.goalTitle ? L('ui.epics.goalProposal.inTheGoalGoaltitle', { goalTitle: p.goalTitle }) : ''
  if (!p.epicId) {
    return {
      head: <Head icon="layers" title={e.title ?? ''} sub={L('ui.epics.goalProposal.newEpicSub', { sub }).trim()} />,
      body: (
        <>
          <Facts
            facts={[
              [L('ui.epics.goalProposal.why'), e.why],
              [L('ui.epics.goalProposal.doneWhen'), e.doneWhen],
              [L('ui.epics.goalProposal.leftOut'), e.outOfScope],
              [L('ui.epics.goalProposal.inCharge'), e.agentId ? who(e.agentId) : undefined],
              [L('ui.epics.goalProposal.bet'), typeof e.bet === 'number' ? L('ui.epics.goalProposal.moveTheNumberByFmt', { fmt: fmt(e.bet) }) : undefined]
            ]}
          />
          <Tasks p={p} agentOf={agentOf} />
        </>
      ),
      done: p.appliedId ? onBoard(p.appliedId) : undefined,
      apply: p.tasks?.length ? L('ui.epics.goalProposal.createEpicAndTasks') : L('ui.epics.goalProposal.createEpic')
    }
  }
  const b = p.before ?? {}
  const rows: [string, string, string][] = []
  if (p.from) rows.push([L('ui.epics.goalProposal.goal'), p.from.title, p.goalTitle])
  if (e.title !== undefined) rows.push([L('ui.epics.goalProposal.epic'), b.title ?? '', e.title])
  if (e.why !== undefined) rows.push([L('ui.epics.goalProposal.why'), b.why ?? '', e.why])
  if (e.doneWhen !== undefined) rows.push([L('ui.epics.goalProposal.doneWhen'), b.doneWhen ?? '', e.doneWhen])
  if (e.outOfScope !== undefined) rows.push([L('ui.epics.goalProposal.leftOut'), b.outOfScope ?? '', e.outOfScope])
  if (e.agentId !== undefined) rows.push([L('ui.epics.goalProposal.inCharge'), who(b.agentId), who(e.agentId)])
  if (e.bet !== undefined) rows.push([L('ui.epics.goalProposal.bet'), bet(b.bet), bet(e.bet)])
  if (e.state !== undefined) rows.push([L('ui.epics.goalProposal.status'), epicState(b.state), epicState(e.state)])
  return {
    head: <Head icon="layers" title={e.title ?? title} sub={L('ui.epics.goalProposal.changeToTheEpicSub', { sub }).trim()} />,
    body: (
      <>
        <Rows rows={rows} />
        <Tasks p={p} agentOf={agentOf} />
      </>
    ),
    done: onBoard(p.epicId),
    apply: L('ui.epics.goalProposal.applyChange')
  }
}

// `title`: the goal's or epic's own title as it is now, for a change that doesn't rename it.
export const goalProposalParts = (p: GoalProposal | EpicProposal, agentOf: AgentOf, title: string): Parts => (p.kind === 'goal' ? goalParts(p, agentOf, title) : epicParts(p, agentOf, title))

// What was done, in a few words (the receipt line and the group's summary).
export function goalProposalLabel(p: GoalProposal | EpicProposal, title: string, done: boolean): string {
  const name = (p.kind === 'goal' ? p.goal.title : p.epic.title) ?? title
  if (p.kind === 'goal') {
    if (p.goalId) return done ? L('ui.epics.goalProposal.iChangedTheGoalName', { name }) : L('ui.epics.goalProposal.changeTheGoalName', { name })
    return done ? L('ui.epics.goalProposal.iMadeTheGoalName', { name }) : L('ui.epics.goalProposal.createTheGoalName', { name })
  }
  if (p.epicId) return done ? L('ui.epics.goalProposal.iChangedTheEpicName', { name }) : L('ui.epics.goalProposal.changeTheEpicName', { name })
  return done ? L('ui.epics.goalProposal.iMadeTheEpicName', { name }) : L('ui.epics.goalProposal.createTheEpicName', { name })
}
