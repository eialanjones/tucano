// What hangs on the cards: the agents' sessions, the notes, the documents and one line of history for each.
import { boardNow, type NowSettings } from '../../shared/board-now'
import { stepsFor, stepWaits, type FlowWorld } from '../../shared/flow/rules'
import type { FlowBoard, FlowDocRow, FlowEvent, FlowNote, FlowPlace, FlowWork } from '../../shared/flow/types'
import { BOARD_ID, STAGE } from './migrate-board'
import { isOpen, type Team, type Unit } from './migrate-plan'
import type { OldBoard, OldTask } from './migrate-read'

const SUMMARY_TEXT = 300

// The migrated cards as the rules read them (src/shared/flow/rules.ts). Only once they are final: it is indexed once.
export function worldOf(board: FlowBoard, all: Unit[], team: Team, people: Set<string>, now: number): FlowWorld {
  const settings = { paused: false, rhythm: board.pace.rhythm, boardPlan: board.pace.plan, boardHold: board.pace.hold } as NowSettings
  const isAgent = (id: string): boolean => !!team.agents.get(id)?.active
  return {
    board,
    cards: all.map((u) => u.out).filter((c) => !c.archivedAt),
    steps: all.flatMap((u) => [...u.steps.values()]),
    works: [],
    now: boardNow(settings, now),
    at: now,
    isAgent,
    isPerson: (id) => people.has(id),
    // The switch keeps who had each card: access is the new board's matter, asked after it.
    canWork: (id) => isAgent(id) || people.has(id),
    anAgent: (id) => team.agents.has(id),
    jobOf: () => '',
    agents: [...team.agents.keys()].filter(isAgent),
    ownerId: ''
  }
}

export function works(all: Unit[], team: Team, world: FlowWorld, now: number): { works: FlowWork[]; summaries: FlowNote[] } {
  const out: FlowWork[] = []
  const summaries: FlowNote[] = []
  for (const u of all) {
    const from = out.length
    // Who the card is of: its lead, or who made it while others check it.
    const holder = u.out.lead ?? u.out.maker
    const groups = new Map<string, OldTask[]>()
    for (const t of u.tasks) {
      if (!t.workMessageId || !t.agentId) continue
      const key = `${t.agentId}\n${t.workMessageId}`
      groups.set(key, [...(groups.get(key) ?? []), t])
    }
    const last = new Map<string, { at: number; text: string }>() // of the agents with a session on a task still open
    for (const [key, tasks] of groups) {
      const [agentId, messageId] = key.split('\n') as [string, string]
      const open = tasks.filter(isOpen)
      // It goes on only for an agent still on the team that has something of its own to do here.
      const goes = !!open.length && !!team.agents.get(agentId)?.active && (holder === agentId || open.some((t) => u.steps.get(t.id)!.who === agentId))
      const mineNow = goes ? stepsFor(world, u.out, agentId) : []
      const state = !goes ? 'ended' : mineNow.every((s) => stepWaits(world, s)) ? 'waiting' : 'back'
      const said = (open.length ? open : tasks).flatMap((t) => (t.progress?.text ? [t.progress] : [])).sort((a, b) => b.at - a.at)[0]
      const startedAt = Math.min(...tasks.map((t) => t.startedAt ?? t.createdAt))
      const prs = [...new Map(tasks.flatMap((t) => t.progress?.prs ?? []).map((p) => [`${p.repo}#${p.n}`, p])).values()]
      out.push({
        id: `w-${u.id}-${agentId}-${messageId}`,
        cardId: u.id,
        agentId,
        stageId: u.out.stageId,
        messageId,
        state,
        startedAt,
        ...(state === 'ended' ? { endedAt: Math.max(startedAt, ...tasks.map((t) => Math.max(t.doneAt ?? 0, t.progress?.at ?? 0))) } : {}),
        ...(said ? { said: { text: said.text, at: said.at } } : {}),
        backs: Math.max(0, ...open.map((t) => t.progress?.back ?? 0)),
        ...(prs.length ? { prs } : {})
      })
      if (!open.length) continue
      const mine = { at: said?.at ?? startedAt, text: said?.text ?? '' }
      if (mine.at >= (last.get(agentId)?.at ?? 0)) last.set(agentId, mine)
    }
    onlyLatest(out.slice(from))
    if (last.size < 2 || !holder || u.out.stageId === STAGE.done) continue
    const lines = [...last].map(([id, l]) => `- ${team.agents.get(id)?.name ?? id}: ${l.text ? l.text.slice(0, SUMMARY_TEXT) : 'sem andamento registrado.'}`)
    summaries.push({ cardId: u.id, id: `mig-sum-${u.id}`, at: now, by: 'app', text: `Na troca de quadro: antes, mais de um agente trabalhava neste cartão. O último andamento de cada um:\n${lines.join('\n')}` })
  }
  return { works: out, summaries }
}

// An agent goes on with one session on a card: the latest. The others end, and their PRs go with the one that stays.
function onlyLatest(onCard: FlowWork[]): void {
  const open = onCard.filter((w) => w.state !== 'ended').sort((a, b) => b.startedAt - a.startedAt || (b.said?.at ?? 0) - (a.said?.at ?? 0))
  const kept = new Map<string, FlowWork>()
  for (const w of open) {
    const latest = kept.get(w.agentId)
    if (!latest) {
      kept.set(w.agentId, w)
      continue
    }
    const prs = [...new Map([...(latest.prs ?? []), ...(w.prs ?? [])].map((p) => [`${p.repo}#${p.n}`, p])).values()]
    if (prs.length) latest.prs = prs
    w.state = 'ended'
    w.endedAt = Math.max(w.startedAt, w.said?.at ?? 0)
  }
}

export function hung(old: OldBoard, all: Unit[]): { notes: FlowNote[]; reviewNotes: FlowNote[]; stopped: FlowNote[]; folded: number; docs: FlowDocRow[] } {
  const unitOf = new Map<string, Unit>()
  for (const u of all) for (const t of u.tasks) unitOf.set(t.id, u)
  const reviewNotes: FlowNote[] = []
  let folded = 0
  // What the checker said stays a comment while the card is open. On a finished one it goes into the step's result, so
  // nothing is lost and the conversation stays readable.
  for (const u of all) {
    for (const t of u.tasks) {
      if (!t.reviewNote) continue
      if (u.out.stageId !== STAGE.done) {
        reviewNotes.push({ cardId: u.id, stepId: t.id, id: `mig-rn-${t.id}`, at: t.delivery?.at ?? t.createdAt, by: t.reviewerAgentId ?? 'app', text: t.reviewNote })
        continue
      }
      const step = u.steps.get(t.id)!
      // Only a task that was sent back was "returned"; the others are what was said on accepting.
      const said = `${t.reviewRound ? 'Devolvido' : 'Quem conferiu'}: ${t.reviewNote}`
      step.result = step.result ? `${step.result}\n\n${said}` : said
      folded++
    }
  }
  const stopped: FlowNote[] = all.flatMap((u) =>
    u.tasks.flatMap((t) =>
      t.delivery?.unfinished && t.delivery.text ? [{ cardId: u.id, stepId: t.id, id: `mig-un-${t.id}`, at: t.delivery.at, by: t.agentId ?? 'app', text: `Parou aqui: ${t.delivery.text}` }] : []
    )
  )
  const notes: FlowNote[] = [
    ...old.cardNotes.map((n) => ({ cardId: n.cardId, id: n.id, at: n.at, by: n.by, text: n.text })),
    ...old.epicNotes.map((n) => ({ projectId: n.epicId, ...(n.taskId && unitOf.has(n.taskId) ? { stepId: n.taskId } : {}), id: n.id, at: n.at, by: n.by, text: n.text }))
  ]
  const docs: FlowDocRow[] = old.cardDocs.flatMap((d) => {
    const u = d.taskId ? unitOf.get(d.taskId) : undefined
    const place: FlowPlace | undefined = d.cardId ? { cardId: d.cardId } : u ? { cardId: u.id, stepId: d.taskId! } : d.epicId ? { projectId: d.epicId } : undefined
    if (!place) return []
    return [{ ...place, id: d.id, ...(d.docId ? { docId: d.docId } : {}), ...(d.url ? { url: d.url } : {}), ...(d.name ? { name: d.name } : {}), by: d.by, at: d.at }]
  })
  return { notes, reviewNotes, stopped, folded, docs }
}

// The last word on an open step that neither its wait nor a session carries: a comment on the step.
export function progressNotes(all: Unit[], sessions: FlowWork[]): FlowNote[] {
  return all.flatMap((u) => {
    const kept = new Set(sessions.filter((w) => w.cardId === u.id).flatMap((w) => (w.said ? [w.said.text] : [])))
    return u.tasks.flatMap((t) => {
      const p = t.progress
      // One that only says which task it waits for is read off the link.
      if (!isOpen(t) || !p?.text || (p.kind === 'task' && t.blockedBy) || kept.has(p.text) || u.steps.get(t.id)!.wait?.text.includes(p.text)) return []
      return [{ cardId: u.id, stepId: t.id, id: `mig-pg-${t.id}`, at: p.at, by: t.agentId ?? 'app', text: p.text }]
    })
  })
}

export const events = (all: Unit[], now: number): FlowEvent[] => all.map((u) => ({ id: `mig-ev-${u.id}`, boardId: BOARD_ID, cardId: u.id, at: now, by: 'app', what: 'migrated' }))
