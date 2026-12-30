// The new board worked out from the old one, with no writing: cards, who leads each, its steps and its stage. The rules
// are the approved plan's ("Migração"). Links between cards are in migrate-links.ts, the rest in migrate-rest.ts.
import { onTrain } from '../../shared/board-work'
import { byRank, cardPriority, inCard, taskPriority, type Rank } from '../../shared/cards'
import { stageOf as stageOn } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowStep, FlowWait } from '../../shared/flow/types'
import { BOARD_ID, STAGE, STAGE_RANK } from './migrate-board'
import type { OldAgent, OldBoard, OldCard, OldTask } from './migrate-read'
import type { Report } from './migrate-types'

const MONTH_MS = 30 * 86_400_000

export interface Unit {
  id: string
  owner: string
  card?: OldCard // unset: a task that had no card
  tasks: OldTask[] // in the order they are to be done
  rank: Rank
  out: FlowCard
  steps: Map<string, FlowStep> // by task id
}
export interface Team {
  agents: Map<string, OldAgent>
  reviewers: Set<string>
  publisher?: string
  publisherLeads: 'majority' | 'never'
}

export const isOpen = (t: OldTask): boolean => t.state !== 'done'
const agentWork = (t: OldTask): boolean => isOpen(t) && !!t.agentId && !t.personId
export const roleKey = (role: string): string => role.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

// Ascending and never equal, so values that stood in one order can be handed out again in another.
function spread(values: number[]): number[] {
  let last = -Infinity
  return [...values].sort((a, b) => a - b).map((v) => (last = v > last ? v : last + 1))
}

// The app's order inside a card, then moved only as far as needed to put each task after the open one it waits on.
function ordered(tasks: OldTask[]): OldTask[] {
  const left = [...tasks].sort(inCard)
  const waiting = new Set(left.filter(isOpen).map((t) => t.id))
  const out: OldTask[] = []
  while (left.length) {
    const i = left.findIndex((t) => !t.blockedBy || !waiting.has(t.blockedBy) || !isOpen(t))
    const [t] = left.splice(Math.max(0, i), 1) // -1: they wait on each other, the app's order stays
    waiting.delete(t!.id)
    out.push(t!)
  }
  return out
}

export function units(old: OldBoard): Unit[] {
  const inside = new Map<string, OldTask[]>(old.cards.map((c) => [c.id, []]))
  const loose: OldTask[] = []
  for (const t of old.tasks) (t.cardId ? inside.get(t.cardId) : undefined)?.push(t) ?? loose.push(t)
  const make = (id: string, owner: string, card: OldCard | undefined, tasks: OldTask[], rank: Rank): Unit =>
    ({ id, owner, ...(card ? { card } : {}), tasks: ordered(tasks), rank, out: {} as FlowCard, steps: new Map() })
  const all = [
    ...old.cards.map((c) => make(c.id, c.owner, c, inside.get(c.id)!, { priority: cardPriority(c, inside.get(c.id)!), position: c.position })),
    ...loose.map((t) => make(`t-${t.id}`, t.owner, undefined, [t], { priority: taskPriority(t), position: t.createdAt }))
  ]
  all.sort((a, b) => byRank(a.rank, b.rank) || a.id.localeCompare(b.id))
  // The new board has one number for the order: the old numbers, handed out again in the order the app shows.
  const places = spread(all.map((u) => u.rank.position))
  all.forEach((u, i) => (u.rank = { priority: u.rank.priority, position: places[i]! }))
  return all
}

// Who has the most of these; on a tie who is at work on one, then who has the one that comes first.
function most(tasks: OldTask[], by: (t: OldTask) => string): string | undefined {
  const seen = new Map<string, { n: number; doing: boolean; first: number }>()
  for (const t of tasks) {
    const s = seen.get(by(t)) ?? { n: 0, doing: false, first: Infinity }
    seen.set(by(t), { n: s.n + 1, doing: s.doing || t.state === 'doing', first: Math.min(s.first, t.position) })
  }
  return [...seen].sort(([a, x], [b, y]) => y.n - x.n || Number(y.doing) - Number(x.doing) || x.first - y.first || a.localeCompare(b))[0]?.[0]
}

export interface Choice {
  lead?: string
  orphan?: string // the agent, archived or with no access, whose work needs a colleague
  person?: string // only a person has work left
}
export const dedicated = (id: string, team: Team): boolean => team.reviewers.has(id) || id === team.publisher

// The publisher's share of a card's open agent tasks, when it is more than half.
export function publisherShare(u: Unit, team: Team): { n: number; of: number } | undefined {
  const work = u.tasks.filter(agentWork)
  const n = work.filter((t) => t.agentId === team.publisher).length
  return n * 2 > work.length ? { n, of: work.length } : undefined
}

// The role that has most of the open work leads, whether its agents are still on the team or not: the lead is its
// member with most of it, else (`orphan`) a colleague of that role is found later.
export function pickLead(u: Unit, team: Team): Choice {
  const active = (t: OldTask): boolean => !!team.agents.get(t.agentId!)?.active
  const role = (t: OldTask): string => roleKey(team.agents.get(t.agentId!)?.role ?? '') || `id:${t.agentId}`
  const work = u.tasks.filter(agentWork)
  if (work.length) {
    if (team.publisherLeads === 'majority' && publisherShare(u, team) && team.agents.get(team.publisher!)?.active) return { lead: team.publisher! }
    const others = work.filter((t) => !dedicated(t.agentId!, team))
    const pool = others.length ? others : work
    const roles = new Map<string, OldTask[]>()
    for (const t of pool) roles.set(role(t), [...(roles.get(role(t)) ?? []), t])
    const rank = (tasks: OldTask[]): number[] => [tasks.length, Number(tasks.some(active)), Number(tasks.some((t) => t.state === 'doing')), -Math.min(...tasks.map((t) => t.position))]
    const [, chosen] = [...roles].sort(([a, x], [b, y]) => {
      const [i, j] = [rank(x), rank(y)]
      const at = i.findIndex((v, k) => v !== j[k])
      return at < 0 ? a.localeCompare(b) : j[at]! - i[at]!
    })[0]!
    const lead = most(chosen.filter(active), (t) => t.agentId!)
    return lead ? { lead } : { orphan: most(chosen, (t) => t.agentId!)! }
  }
  const open = u.tasks.filter(isOpen)
  if (open.length) return open.every((t) => t.personId) ? { person: most(open, (t) => t.personId!)! } : {}
  // All done: whoever did most of it, for the card's history.
  // One who only has no access to the new board did it all the same.
  const did = u.tasks.filter((t) => t.agentId && (active(t) || team.agents.get(t.agentId)?.out))
  const lead = most(did.filter((t) => !dedicated(t.agentId!, team)), (t) => t.agentId!) ?? most(did, (t) => t.agentId!)
  return lead ? { lead } : {}
}

// Another agent's open checking or publishing is done when the card gets to that stage, unless something the lead has to
// do before then waits on it: then it stays that agent's, in the list.
export function deferred(u: Unit, lead: string | undefined, team: Team): { stages: Map<string, string>; kept: Set<string> } {
  const stages = new Map<string, string>()
  const kept = new Set<string>()
  if (!lead || !team.agents.has(lead)) return { stages, kept }
  for (const t of u.tasks) {
    if (!t.agentId || t.personId || t.agentId === lead) continue
    // A finished check is marked as one too: without the stage, its reviewer would count as having made the card.
    if (team.reviewers.has(t.agentId)) stages.set(t.id, STAGE.check)
    else if (isOpen(t) && t.agentId === team.publisher) stages.set(t.id, STAGE.publish)
  }
  const rank = (id: string): number => STAGE_RANK[stages.get(id) ?? STAGE.queue]!
  const earlierWaits = (id: string, mine: number, seen: Set<string>): boolean =>
    u.tasks.some((d) => isOpen(d) && d.blockedBy === id && !seen.has(d.id) && !!seen.add(d.id) && (rank(d.id) < mine || earlierWaits(d.id, mine, seen)))
  for (let changed = true; changed; ) {
    changed = false
    for (const id of [...stages.keys()]) {
      if (!u.tasks.some((t) => t.id === id && isOpen(t)) || !earlierWaits(id, rank(id), new Set([id]))) continue
      stages.delete(id)
      kept.add(id)
      changed = true
    }
  }
  return { stages, kept }
}

// How many open steps fall to the lead: its own and every other agent's that was not put elsewhere.
export const leadLoad = (u: Unit, d: { stages: Map<string, string>; kept: Set<string> }): number =>
  u.tasks.filter((t) => isOpen(t) && !t.personId && !d.stages.has(t.id) && !d.kept.has(t.id)).length

// The wait a task carries, when it still holds. One on another task is read off blockedBy (migrate-links.ts).
export function waitOf(t: OldTask, now: number, resolve: (words: string) => string | undefined): FlowWait | undefined {
  const p = t.progress
  if (!isOpen(t) || !p || !(p.waitingOn || p.until !== undefined)) return undefined
  if (p.until !== undefined && p.until <= now) return undefined
  const kind = p.kind ?? 'outside'
  if (kind === 'task' && t.blockedBy) return undefined
  const about = p.about ? resolve(p.about) : undefined
  const words = p.waitingOn || p.text
  return {
    kind,
    text: p.about && !about && !words.includes(p.about) ? `${words} — ${p.about}` : words,
    ...(p.until !== undefined ? { until: p.until } : {}),
    ...(about ? { about } : {}),
    since: p.since ?? p.at,
    ...(p.rounds ? { rounds: p.rounds } : {})
  }
}

function stageOf(u: Unit, stages: Map<string, string>): string {
  if (u.tasks.length && u.tasks.every((t) => !isOpen(t))) return STAGE.done
  const work = u.tasks.filter((t) => agentWork(t) && !stages.has(t.id))
  if (work.some((t) => t.state === 'doing' && !onTrain(t))) return STAGE.doing
  const review = work.filter((t) => t.state === 'review').length
  const train = work.filter((t) => onTrain(t)).length
  if (work.length && review === work.length) return STAGE.check
  if (train && review + train === work.length) return STAGE.publish
  return review || train ? STAGE.doing : STAGE.queue
}

export interface CardContext {
  board: FlowBoard
  old: OldBoard
  team: Team
  now: number
  projects: Set<string>
  report: Report
  resolve: (words: string) => string | undefined // a name in free text to the one agent or person it names
}

// Writes `u.out` and `u.steps`.
export function buildCard(u: Unit, pick: Choice, d: { stages: Map<string, string>; kept: Set<string> }, c: CardContext): void {
  const { team, now, report } = c
  const loose = u.card ? undefined : u.tasks[0]!
  const open = u.tasks.filter(isOpen)
  const lead = pick.lead ?? pick.person

  const places = spread(u.tasks.map((t) => t.position))
  u.tasks.forEach((t, i) => {
    // What was handed in and what was said on finishing are often two different texts: both stay. A text sent only
    // because the agent stopped moving is not a hand-in (migrate-rest.ts keeps it as a note).
    const stopped = !!t.delivery?.unfinished
    const handed = stopped ? undefined : t.delivery?.text || undefined
    const result = t.result && handed && !t.result.includes(handed) ? `${t.result}\n\nEntrega: ${handed}` : (t.result ?? handed)
    // Handed in and waiting for its owner's ok: only this step stops for it.
    const wait: FlowWait | undefined =
      t.state === 'review' && t.reviewStage === 'person'
        ? { kind: 'person', about: u.owner, text: stopped ? 'Parou no meio: espera você decidir como seguir' : 'Espera o seu OK na entrega', since: t.delivery?.at ?? t.createdAt }
        : waitOf(t, now, c.resolve)
    const who = t.personId ?? (d.kept.has(t.id) ? t.agentId : undefined)
    const stageId = d.stages.get(t.id)
    u.steps.set(t.id, {
      id: t.id,
      cardId: u.id,
      title: t.title,
      ...(t.notes ? { notes: t.notes } : {}),
      ...(who ? { who } : {}),
      ...(stageId ? { stageId } : {}),
      ...(t.dueAt !== undefined ? { dueAt: t.dueAt } : {}),
      ...(wait ? { wait } : {}),
      ...(isOpen(t) ? {} : { doneAt: t.doneAt ?? t.createdAt, doneBy: t.personId ?? t.agentId ?? t.owner }),
      ...(result ? { result } : {}),
      ...(t.personOk && isOpen(t) ? { ok: true as const } : {}),
      ...(t.closedAs === 'repeated' ? { repeated: true as const } : {}),
      ...(t.delivery?.artifactIds?.length ? { artifactIds: t.delivery.artifactIds } : {}),
      position: places[i]!,
      createdAt: t.createdAt,
      ...(t.guide ? { guide: t.guide } : {}),
      ...(t.guideFrom ? { guideFrom: t.guideFrom } : {})
    })
  })

  let stageId = stageOf(u, d.stages)
  // Nothing may be left for a stage the card is already past.
  const earliest = open.flatMap((t) => d.stages.get(t.id) ?? []).sort((a, b) => STAGE_RANK[a]! - STAGE_RANK[b]!)[0]
  if (earliest && STAGE_RANK[stageId]! > STAGE_RANK[earliest]!) {
    stageId = earliest
    report.pulledBack.push({ card: u.card?.title ?? loose!.title, stage: earliest })
  }
  const doneAt = stageId === STAGE.done ? Math.max(...u.tasks.map((t) => t.doneAt ?? t.createdAt)) : undefined
  const createdAt = u.card?.createdAt ?? loose!.createdAt
  const archivedAt = u.card?.archivedAt ?? (doneAt !== undefined && now - doneAt > MONTH_MS ? doneAt : undefined)

  // The card is with a person only when nothing else on it can go on without them.
  const personal = open.filter((t) => t.personId || u.steps.get(t.id)!.wait?.kind === 'person')
  const first = open.length && personal.length === open.length ? personal[0]! : undefined
  const you: FlowCard['you'] = first && {
    who: first.personId ?? u.owner,
    what: first.personId ? first.title : `${first.delivery?.unfinished ? 'Decidir como seguir' : 'Conferir a entrega'}: ${first.title}`,
    at: first.assignedAt ?? first.delivery?.at ?? first.createdAt,
    for: 'steps'
  }

  const epics = new Set(u.tasks.flatMap((t) => (t.epicId ? [t.epicId] : [])))
  const projectId = [u.card?.epicId, epics.size === 1 ? [...epics][0] : undefined].find((id) => id && c.projects.has(id))
  const due = open.flatMap((t) => (t.dueAt !== undefined ? [t.dueAt] : []))
  const people = [...new Set(open.flatMap((t) => (t.personId ? [t.personId] : t.agentId && team.agents.get(t.agentId)?.active ? [t.agentId] : [])))].filter((id) => id !== lead)
  const past = STAGE_RANK[stageId]! > 0
  // Who only checked or published is not among those who made it.
  const did = past ? [...new Set(u.tasks.flatMap((t) => (t.agentId && !d.stages.has(t.id) && (!isOpen(t) || t.state === 'review' || onTrain(t)) ? [t.agentId] : [])))] : []
  const moved = open.flatMap((t) => [t.progress?.at, t.delivery?.at, t.startedAt]).filter((n): n is number => n !== undefined)
  const createdBy = u.card ? u.card.createdBy : loose!.createdBy
  const urgent = u.card?.priority === 0 || cardPriority(u.card, u.tasks) === 0 || open.some((t) => taskPriority(t) === 0)

  u.out = {
    id: u.id,
    boardId: BOARD_ID,
    stageId,
    askedBy: u.owner,
    title: u.card?.title ?? loose!.title,
    ...(u.card?.description ? { description: u.card.description } : {}),
    ...(u.card?.draft ? { draft: true as const } : {}),
    ...(projectId ? { projectId } : {}),
    ...(lead ? { lead } : {}),
    people,
    ...(urgent ? { urgent: true as const } : {}),
    ...(due.length ? { dueAt: Math.min(...due) } : {}),
    vals: {},
    ...(you ? { you } : {}),
    ...(loose?.suggestedBy && isOpen(loose) ? { suggestedBy: loose.suggestedBy } : {}),
    did,
    after: [],
    position: u.rank.position,
    createdAt,
    ...(createdBy ? { createdBy } : {}),
    stageAt: doneAt ?? (moved.length ? Math.max(...moved) : createdAt),
    ...(doneAt !== undefined ? { doneAt } : {}),
    ...(archivedAt !== undefined ? { archivedAt } : {})
  }
  // At a check or a publish the card is as if it had just arrived: who made it is remembered, and leads there only if
  // they work in that stage and, at a check, are not checking their own work. No one leaves the card.
  const here = stageOn(c.board, stageId)
  if (!here || here.done || !past || !lead || !team.agents.has(lead)) return
  const made = u.tasks.filter((t) => t.agentId && !dedicated(t.agentId, team) && team.agents.get(t.agentId)?.active)
  const maker = !dedicated(lead, team) ? lead : (most(made, (t) => t.agentId!) ?? lead)
  u.out.maker = maker
  u.out.did = [...new Set([...did, maker])]
  const stays = (!here.people.length || here.people.includes(lead)) && !(here.other && u.out.did.includes(lead))
  if (!stays) {
    delete u.out.lead
    u.out.people = [lead, ...people]
  }
}
