// What the board's planner reads: the facts of a board put together by code, in about 11 thousand tokens at most, and a
// hash of what matters for a decision (no clocks), so an unchanged board doesn't wake it. Also what is true of the plan
// that calls for the planner (plan-wake.ts).
import { createHash } from 'node:crypto'
import { quotaUsed } from '../../shared/board-now'
import { placesOf, type FlowLane, type FlowPlan } from '../../shared/flow/plan'
import { canEdit, hasStarted, isSettled, laneOf, leadOf, roleOn, skipsReady, stageIndex, stageOf, stepsOf, stepWaits, worksOn, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowCard } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam } from '../../shared/types'
import { dmOwner } from '../people'
import type { Db } from '../db'
import { changeLines } from './changes'
import { frontLead, isPersonsWord } from './plan-check'
import { STALL_MAX } from './stalled'
import { cardRef, dayWords, fence, one } from './words-sight'
import { loadWorld, type FlowDeps } from './world'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const BUDGET = 36_000 // characters: about 11 thousand tokens
const STOPPED_AFTER = DAY

// The board as the planner is judged on it: sessions that began are known also in shadow.
export function planWorld(deps: FlowDeps, board: FlowBoard, now: number): FlowWorld {
  const w = loadWorld(deps.db, board, deps.settings(), now)
  return { ...w, started: deps.db.flow.startedCards(board.id) }
}
export const openCardsOf = (w: FlowWorld): FlowCard[] => w.cards.filter((c) => !isSettled(w.board, c))
// A card a new plan has no say on: it goes ahead of it, or its lead is out of it.
export function unplaced(w: FlowWorld, c: FlowCard): 'first' | 'out' | undefined {
  const blank = { createdAt: w.at, approvedAt: w.at, fronts: [], shelf: [], dated: [], cards: {} } as unknown as FlowPlan
  const lane = laneOf({ ...w, plan: blank }, c)
  return lane === 'first' || lane === 'out' ? lane : undefined
}
export const isStalled = (w: FlowWorld, c: FlowCard): boolean => (c.stalled?.n ?? 0) >= STALL_MAX || worksOn(w, c.id).some((x) => x.stuck?.why === 'stalled')
export const lastAdvance = (w: FlowWorld, c: FlowCard): number => Math.max(c.createdAt, c.stageAt, ...stepsOf(w, c.id).map((s) => s.doneAt ?? 0))

// ---------- what the plan calls for ----------

export interface Signals { done: string[]; stopped: { projectId: string; since: number }[]; ranOut: string[] }
export function signals(db: Db, w: FlowWorld): Signals {
  const out: Signals = { done: [], stopped: [], ranOut: [] }
  const plan = w.plan
  if (!plan) return out
  const had = new Set<string>() // agents that worked on the fronts' cards: past a check, its lead isn't one of them
  const idle = new Set<string>() // front leads with a card still to be taken
  const check = w.board.stages.findIndex((s) => s.other)
  const canStart = (c: FlowCard): boolean => !!(c.ready ?? plan.cards[c.id]?.ready) || skipsReady(w, c) || hasStarted(w, c)
  for (const f of plan.fronts) {
    const cards = f.cardIds.flatMap((id) => db.flow.card(id) ?? [])
    const open = cards.filter((c) => !isSettled(w.board, c))
    const lead = frontLead(db, w.board.id, f)
    if (lead && open.some((c) => !c.lead && !c.maker && !c.did.length && canStart(c))) idle.add(lead)
    for (const c of cards) {
      const working = check < 0 || stageIndex(w.board, c.stageId) < check
      for (const id of [c.maker, ...c.did, working ? c.lead : undefined]) if (id && w.isAgent(id)) had.add(id)
    }
    if (f.cardIds.length && !open.length) out.done.push(f.projectId)
    if (f.level !== 'now' || !open.length || open.some((c) => worksOn(w, c.id).some((x) => x.state === 'going'))) continue
    const since = Math.max(plan.approvedAt ?? plan.createdAt, ...cards.map((c) => (isSettled(w.board, c) ? (c.doneAt ?? c.archivedAt ?? 0) : lastAdvance(w, c))))
    if (w.at - since >= STOPPED_AFTER) out.stopped.push({ projectId: f.projectId, since })
  }
  // Finished everything, and nothing flows up by itself. A card that only waits is not finished.
  const flows = idle
  for (const c of openCardsOf(w)) {
    const lead = leadOf(w, c)
    if (!lead) continue
    const lane = laneOf(w, c)
    if (lane === 'first' || ((lane === 'now' || lane === 'later') && canStart(c))) flows.add(lead)
  }
  out.ranOut = [...had].filter((id) => !flows.has(id) && id !== w.board.focus?.planner && !w.board.focus?.out.includes(id))
  return out
}

// ---------- people's words ----------

// What people wrote in these threads or conversations, as far as `reader` may see them: an authorization names one.
export function wordsOf(db: Db, board: FlowBoard, reader: string, where: { conversationId: string; threadId?: string }[], since: number, limit: number): string[] {
  const ownerId = db.ownerId()
  const all = where.flatMap((at) => {
    const conv = db.conversation(at.conversationId)
    return conv?.kind === 'dm' && dmOwner(conv, ownerId) === reader ? db.recentMessages(conv.id, 60, at.threadId) : []
  })
  return [...new Map(all.map((m) => [m.id, m])).values()]
    .filter((m) => m.at > since && isPersonsWord(db, board, m))
    .sort((a, b) => a.at - b.at)
    .slice(-limit)
    .map((m) => `- ref ${m.id} | ${dayWords(m.at)} | ${one(db.person((m.author as { id: string }).id)!.name, 30)}: ${one(m.text, 160)}`)
}
export const plannerTalks = (db: Db, board: FlowBoard): { conversationId: string }[] =>
  db.conversations().filter((c) => c.kind === 'dm' && c.name === board.focus?.planner).map((c) => ({ conversationId: c.id }))

// ---------- the digest ----------

const GROUPS: Record<string, string> = {
  now: 'core.flow.planner.group_now', later: 'core.flow.planner.group_later', none: 'core.flow.planner.group_none', dated: 'core.flow.planner.group_dated',
  first: 'core.flow.planner.group_first', shelf: 'core.flow.planner.group_shelf', out: 'core.flow.planner.group_out'
}
const millions = (n: number): string => `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`
const LEVELS = [{ title: 90, wait: 70, prs: 3 }, { title: 60, wait: 40, prs: 2 }, { title: 40, wait: 0, prs: 1 }]

// A list cut at `max`, saying how many were left out.
const some = (lines: string[], max: number): string[] => (lines.length > max ? [...lines.slice(0, max), L('core.flow.words.leftOut', { n: lines.length - max })] : lines)

export function planDigest(deps: FlowDeps, board: FlowBoard, now: number, reader?: string): { text: string; hash: string } {
  const { db } = deps
  const w = planWorld(deps, board, now)
  const plan = w.plan
  const places = plan ? placesOf(plan) : undefined
  const since = plan ? (plan.approvedAt ?? plan.createdAt) : now - 7 * DAY
  const open = openCardsOf(w)
  const spent = db.flow.spent(board.id)
  const projects = db.flow.projects(board.id)
  const projectName = (id: string | undefined): string => {
    const p = projects.find((x) => x.id === id)
    return p ? one(p.name, 40) : ''
  }
  const who = (id: string | undefined): string => (id ? one(db.agent(id)?.name ?? db.person(id)?.name ?? L('core.flow.words.someone'), 30) : L('core.flow.words.noOne'))
  const signal = signals(db, w)
  const readyOf = (c: FlowCard): boolean => !!(c.ready ?? plan?.cards[c.id]?.ready)
  // One the app hasn't read yet says only its name.
  const unread = `: ${L('core.flow.changes.state.unread')}`
  const prs = new Map(open.map((c) => [c.id, changeLines(db, board, c, now).map((l) => l.replace(/^- /, '').replace(unread, ''))]))

  const line = (c: FlowCard, level: (typeof LEVELS)[number]): string => {
    const steps = stepsOf(w, c.id)
    const waits = steps.filter((s) => !s.doneAt && stepWaits(w, s))
    const flags = [
      c.urgent ? L('core.flow.planner.urgent') : '',
      c.ordered ? L('core.flow.planner.ordered') : '',
      c.pinned ? L('core.flow.planner.pinned') : '',
      c.dueAt ? L('core.flow.planner.due', { day: dayWords(c.dueAt).slice(5) }) : '',
      steps.length ? `${steps.filter((s) => s.doneAt).length}/${steps.length}` : '',
      readyOf(c) ? L('core.flow.planner.ready') : hasStarted(w, c) ? L('core.flow.planner.started') : L('core.flow.planner.notReady'),
      spent.get(c.id) ? millions(spent.get(c.id)!) : '',
      L('core.flow.planner.idle', { n: Math.floor((now - lastAdvance(w, c)) / DAY) }),
      isStalled(w, c) ? L('core.flow.planner.stalled') : '',
      c.you && c.you.for !== 'steps' ? L('core.flow.planner.withPerson', { who: who(c.you.who) }) : ''
    ].filter(Boolean)
    const first = waits[0]?.wait
    if (first)
      flags.push(L('core.flow.planner.waits', { kind: first.kind, days: Math.floor((now - first.since) / DAY) }) + (level.wait ? ` "${one(first.text, level.wait)}"` : '') + (waits.length > 1 ? ` +${waits.length - 1}` : ''))
    const changes = prs.get(c.id)!
    if (changes.length) flags.push(changes.slice(-level.prs).join('; ') + (changes.length > level.prs ? ` +${changes.length - level.prs}` : ''))
    return `[${cardRef(c)}] ${one(c.title, level.title)} | ${one(stageOf(board, c.stageId)?.name ?? '', 20)} | ${who(leadOf(w, c))} | ${projectName(places?.get(c.id)?.projectId ?? c.projectId) || '-'} | ${flags.join(', ')}`
  }

  // Cards by group, the ones a plan places first.
  const groupOf = (c: FlowCard): string => {
    const free = unplaced(w, c)
    if (free) return free
    const lane: FlowLane = plan ? laneOf(w, c) : 'later'
    if (lane !== 'now' && lane !== 'later') return lane === 'first' ? 'now' : lane
    const front = places?.get(c.id)?.front
    return plan && front !== undefined ? `front ${front}` : plan ? lane : 'none'
  }
  const order = [...(plan?.fronts.map((_, i) => `front ${i}`) ?? []), 'now', 'later', 'none', 'dated', 'first', 'shelf', 'out']
  const heading = (g: string): string => {
    if (g.startsWith('front ')) return L('core.flow.planner.groupFront', { name: projectName(plan!.fronts[Number(g.slice(6))]!.projectId) })
    return L(GROUPS[g]!)
  }
  const grouped = order.map((g) => ({ g, cards: open.filter((c) => groupOf(c) === g).sort((a, b) => a.position - b.position) })).filter((x) => x.cards.length)

  // ---------- the rest ----------

  const section = (title: string, lines: string[]): string => (lines.length ? `${title}\n${lines.join('\n')}` : '')
  const codes = (cards: FlowCard[], max = 40): string[] => (cards.length ? [some(cards.map((c) => cardRef(c)), max).join(' ')] : [])
  const fronts = (plan?.fronts ?? []).map((f, i) => {
    const cards = f.cardIds.flatMap((id) => db.flow.card(id) ?? [])
    const p = projects.find((x) => x.id === f.projectId)
    return `${i + 1}. ${projectName(f.projectId)} (${L(f.level === 'now' ? 'core.flow.planner.levelNow' : 'core.flow.planner.levelNext')}, ${who(f.lead ?? p?.lead)}): ${cards.filter((c) => isSettled(board, c)).length}/${f.cardIds.length}${signal.stopped.some((x) => x.projectId === f.projectId) ? `, ${L('core.flow.planner.frontStopped')}` : ''}. ${one(f.doneWhen ?? p?.doneWhen ?? '', 120)}`
  })
  const byProject = new Map<string, number>()
  for (const [id, tokens] of spent) {
    const c = db.flow.card(id)
    const project = places?.get(id)?.projectId ?? c?.projectId
    if (project) byProject.set(project, (byProject.get(project) ?? 0) + tokens)
  }
  const projectLines = projects.filter((p) => !p.doneAt).map((p) => `- ${one(p.name, 120)} | ${who(p.lead)} | ${millions(byProject.get(p.id) ?? 0)} | ${p.doneWhen ? one(p.doneWhen, 90) : L('core.flow.planner.noDoneWhen')}`)
  const team = w.agents.filter((id) => id !== board.focus?.planner && !board.focus?.out.includes(id) && canEdit(roleOn(board, { id, agent: true })))
  const agentLines = team.map((id) => {
    const mine = open.filter((c) => leadOf(w, c) === id)
    const lanes = mine.map((c) => (plan ? laneOf(w, c) : 'later'))
    const count = (...l: FlowLane[]): number => lanes.filter((x) => l.includes(x)).length
    return `- ${who(id)}: ${L('core.flow.planner.load', { now: count('now', 'first'), later: count('later') })}${signal.ranOut.includes(id) ? `, ${L('core.flow.planner.ranOut')}` : ''}`
  })
  const finished = w.cards.filter((c) => isSettled(board, c) && (c.doneAt ?? 0) > since)
  const created = open.filter((c) => c.createdAt > since)
  const events = db.flow.events({ boardId: board.id, limit: 2000 }).filter((e) => e.at > since)
  const urgentBy = events.filter((e) => e.what === 'urgent_by_agent').flatMap((e) => {
    const c = open.find((x) => x.id === e.cardId)
    return c?.urgent ? [`- [${cardRef(c)}] ${who(e.by)}: ${one(String(e.data?.['reason'] ?? ''), 120)}`] : []
  })
  const shelved = open.filter((c) => c.lane?.k === 'shelf' && c.lane.at > since && db.agent(c.lane.by)).map((c) => `- [${cardRef(c)}] ${who(c.lane!.by)}${c.lane!.why ? `: ${one(c.lane!.why, 100)}` : ''}`)
  const discovered = events.filter((e) => e.what === 'discovered').length
  const notReady = open
    .filter((c) => !unplaced(w, c) && !readyOf(c) && !hasStarted(w, c) && !c.urgent && !c.ordered && (!plan || ['now', 'later'].includes(laneOf(w, c))))
    .sort((a, b) => (places?.get(a.id)?.front ?? 99) - (places?.get(b.id)?.front ?? 99) || a.position - b.position)
  const used = quotaUsed(deps.settings(), now)
  const reads = reader ?? db.ownerId()
  const words = wordsOf(db, board, reads, plannerTalks(db, board), since, 8)

  const head = [
    L('core.flow.planner.head', { board: one(board.name, 40), day: dayWords(now), mode: board.focus?.mode ?? 'off' }),
    board.focus?.free?.length ? L('core.flow.planner.free', { kinds: board.focus.free.map((k) => L(`core.flow.planner.kind_${k}`)).join(', ') }) : '',
    plan ? L('core.flow.planner.planSince', { day: dayWords(since) }) : L('core.flow.planner.noPlan'),
    db.flow.proposedPlan(board.id) ? L('core.flow.planner.proposedWaiting') : '',
    used === undefined ? '' : L('core.flow.planner.quota', { pct: Math.round(used) })
  ].filter(Boolean).join('\n')
  const facts = [
    section(L('core.flow.planner.fronts'), some(fronts, 20)),
    section(L('core.flow.planner.projects'), some(projectLines, 30)),
    section(L('core.flow.planner.agents'), some(agentLines, 30)),
    section(L('core.flow.planner.finished'), codes(finished)),
    section(L('core.flow.planner.created'), codes(created)),
    discovered ? L('core.flow.planner.discovered', { n: discovered }) : '',
    section(L('core.flow.planner.urgentByAgents'), some(urgentBy, 10)),
    section(L('core.flow.planner.shelvedByAgents'), some(shelved, 10)),
    section(L('core.flow.planner.stalledCards'), codes(open.filter((c) => isStalled(w, c)))),
    section(L('core.flow.planner.notReadyNext'), codes(notReady, 30)),
    section(L('core.flow.planner.words'), words)
  ].filter(Boolean)

  // Titles and waits get shorter before a card loses its line; one that does is still named by its code.
  const fixed = head.length + facts.join('\n\n').length
  const codeRoom = open.length * 11
  let cards: string[] = []
  for (const level of LEVELS) {
    cards = grouped.map((x) => section(heading(x.g), x.cards.map((c) => line(c, level))))
    if (fixed + cards.join('\n\n').length <= BUDGET) break
  }
  if (fixed + cards.join('\n\n').length > BUDGET) {
    let left = BUDGET - fixed - codeRoom
    const short: FlowCard[] = []
    cards = grouped.map((x) => {
      const lines = x.cards.flatMap((c) => {
        const text = line(c, LEVELS.at(-1)!)
        if (text.length >= left) {
          left = 0
          short.push(c)
          return []
        }
        left -= text.length + 1
        return [text]
      })
      return section(heading(x.g), lines)
    })
    cards.push(`${L('core.flow.planner.byCode', { n: short.length })}\n${short.map((c) => cardRef(c)).join(' ')}`)
  }

  // What a decision would turn on: no ages, tokens, quota, times of waits, or PR states a restart or an old reading changes.
  const lasting = [L('core.flow.changes.state.merged'), L('core.flow.changes.state.live'), L('core.flow.changes.state.closed')].map((s) => `: ${s}`)
  const decides = [
    plan?.id ?? '',
    open.map((c) => [c.id, c.stageId, c.lead ?? '', c.projectId ?? '', !!c.urgent, c.dueAt ?? 0, readyOf(c), isStalled(w, c), c.you?.who ?? '', c.lane?.k ?? '',
      stepsOf(w, c.id).map((s) => `${s.doneAt ? 'x' : ''}${s.wait && !s.doneAt ? `${s.wait.kind}:${s.wait.about ?? ''}` : ''}`).join(), prs.get(c.id)!.filter((l) => lasting.some((end) => l.endsWith(end))).join()]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    projects.map((p) => [p.id, !!p.doneAt, p.lead ?? '', p.doneWhen ?? '']),
    signal.done, signal.stopped.map((x) => x.projectId), signal.ranOut.slice().sort(),
    words.map((x) => x.split(' | ')[0])
  ]
  const hash = createHash('sha1').update(JSON.stringify(decides)).digest('hex')
  return { text: `${head}\n\n${fence([...facts, ...cards.filter(Boolean)].join('\n\n').split('\n'))}`, hash }
}

// A team agent that is the board's planner and may be called.
export function plannerOf(db: Db, board: FlowBoard): string | undefined {
  const id = board.focus && board.focus.mode !== 'off' ? board.focus.planner : undefined
  const agent = id ? db.agent(id) : undefined
  return agent && isTeam(agent) && !agent.archived ? agent.id : undefined
}
