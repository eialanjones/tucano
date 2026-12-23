// The board's state for the screens: tasks, cards, what waits on the person and who is who, from the store.
import { useEffect, useMemo, useState } from 'react'
import { locale } from '../../../../shared/lang'
import { bossOf } from '../../../../shared/org'
import type { Epic } from '../../../../shared/goals'
import { boardCards, type BoardCard } from '../../board'
import { useWholeDay } from '../../opening-rest'
import { initials, isTeam, loadCards, loadGoals, personName, useStore, type Agent } from '../../store'
import { agentsWork, type AgentsWork } from './agentsWork'
import { buildBoard, type Board } from './model'

export interface CardsData {
  board: Board | null // null until the first read
  failed: boolean
  retry: () => void
  team: Agent[] // the agents that do board work, by name
  agents: Map<string, Agent>
  epics: Epic[] // the projects
  talk: BoardCard[] // every agent's work read off the conversations (for "Com os agentes")
  work: AgentsWork // of those, what has no task behind it
  name: (id: string) => string // an agent's or a person's
  first: (id: string) => string
  initialsOf: (id: string) => string
}

export function useCards(): CardsData {
  const you = useStore((s) => s.you)
  const agentsAll = useStore((s) => s.agents)
  const people = useStore((s) => s.people)
  const me = useStore((s) => s.me)
  const former = useStore((s) => s.former)
  const messages = useStore((s) => s.messages)
  useWholeDay()
  const delegations = useStore((s) => s.delegations)
  const inbox = useStore((s) => s.inbox)
  const approvals = useStore((s) => s.approvals)
  const settings = useStore((s) => s.settings)
  const tasks = useStore((s) => s.tasks)
  const forMe = useStore((s) => s.forMe)
  const cards = useStore((s) => s.cards)
  const failed = useStore((s) => s.cardsError)
  const goals = useStore((s) => s.goals)
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    void loadCards()
    void loadGoals()
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 30_000)
    return () => clearInterval(t)
  }, [])

  const team = useMemo(() => agentsAll.filter(isTeam).sort((a, b) => a.name.localeCompare(b.name, locale())), [agentsAll])
  const agents = useMemo(() => new Map(agentsAll.map((a) => [a.id, a])), [agentsAll])
  const talk = useMemo(
    () => boardCards({ you, agents: agentsAll, messages, delegations, inbox, name: (id) => personName({ you, people, me, former }, id) }, minute * 60_000),
    [you, agentsAll, messages, delegations, inbox, people, me, former, minute]
  )
  const board = useMemo(() => {
    if (!tasks || !cards) return null
    const reviewerId = (settings.rhythm === 'normal' || settings.rhythm === 'fast') && !settings.paused && team.some((a) => a.id === settings.rhythmReviewer) ? (settings.rhythmReviewer ?? undefined) : undefined
    const reviewer = team.find((a) => a.id === reviewerId)
    return buildBoard({
      you,
      now: Math.max(Date.now(), minute * 60_000),
      tasks,
      forMe: forMe ?? [],
      cards,
      talk,
      approvals: new Map([...approvals, ...inbox.approvals].map((a) => [a.id, a])),
      questions: new Map(inbox.questions.map((q) => [q.id, q])),
      team,
      reviewerId,
      bossId: reviewer ? bossOf(team, reviewer)?.id : undefined
    })
  }, [you, tasks, forMe, cards, talk, approvals, inbox, team, settings, minute])

  const work = useMemo(
    () => (board ? agentsWork(board, talk, new Map([...approvals, ...inbox.approvals].map((a) => [a.id, a])), inbox) : { waiting: [], doing: [], done: [] }),
    [board, talk, approvals, inbox]
  )

  const names = useMemo(() => {
    const name = (id: string): string => agents.get(id)?.name ?? (id === you ? me.name : personName({ you, people, me, former }, id))
    return { name, first: (id: string) => name(id).split(' ')[0]!, initialsOf: (id: string) => (id === you ? me.initials : initials(name(id))) }
  }, [agents, you, people, me, former])

  return { board, failed: failed && !board, retry: () => void loadCards(), team, agents, epics: goals?.epics ?? [], talk, work, ...names }
}
