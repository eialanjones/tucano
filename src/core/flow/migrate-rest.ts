// What hangs on the cards: the agents' sessions, the notes, the documents and one line of history for each.
import type { FlowDocRow, FlowEvent, FlowNote, FlowPlace, FlowWork } from '../../shared/flow/types'
import { BOARD_ID, STAGE } from './migrate-board'
import { isOpen, type Team, type Unit } from './migrate-plan'
import type { OldBoard, OldTask } from './migrate-read'

const SUMMARY_TEXT = 300

export function works(all: Unit[], team: Team): { works: FlowWork[]; summaries: FlowNote[]; now: (now: number) => void } {
  const out: FlowWork[] = []
  const summaries: FlowNote[] = []
  const pending: { u: Unit; lines: string[] }[] = []
  for (const u of all) {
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
      const goes = !!open.length && !!team.agents.get(agentId)?.active && (u.out.lead === agentId || open.some((t) => u.steps.get(t.id)!.who === agentId))
      const state = !goes ? 'ended' : u.out.after.length || open.every((t) => u.steps.get(t.id)!.wait) ? 'waiting' : 'back'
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
    if (last.size < 2 || !u.out.lead || u.out.stageId === STAGE.done) continue
    const lines = [...last].map(([id, l]) => `- ${team.agents.get(id)?.name ?? id}: ${l.text ? l.text.slice(0, SUMMARY_TEXT) : 'sem andamento registrado.'}`)
    pending.push({ u, lines })
  }
  return {
    works: out,
    summaries,
    now: (now) =>
      summaries.push(...pending.map(({ u, lines }) => ({ cardId: u.id, id: `mig-sum-${u.id}`, at: now, by: 'app', text: `Na troca de quadro: antes, mais de um agente trabalhava neste cartão. O último andamento de cada um:\n${lines.join('\n')}` })))
  }
}

export function hung(old: OldBoard, all: Unit[]): { notes: FlowNote[]; reviewNotes: FlowNote[]; docs: FlowDocRow[] } {
  const unitOf = new Map<string, Unit>()
  for (const u of all) for (const t of u.tasks) unitOf.set(t.id, u)
  const reviewNotes: FlowNote[] = all.flatMap((u) =>
    u.tasks.flatMap((t) => (t.reviewNote ? [{ cardId: u.id, stepId: t.id, id: `mig-rn-${t.id}`, at: t.delivery?.at ?? t.createdAt, by: t.reviewerAgentId ?? 'app', text: t.reviewNote }] : []))
  )
  const notes: FlowNote[] = [
    ...old.cardNotes.map((n) => ({ cardId: n.cardId, id: n.id, at: n.at, by: n.by, text: n.text })),
    ...old.epicNotes.map((n) => ({ projectId: n.epicId, id: n.id, at: n.at, by: n.by, text: n.text }))
  ]
  const docs: FlowDocRow[] = old.cardDocs.flatMap((d) => {
    const u = d.taskId ? unitOf.get(d.taskId) : undefined
    const place: FlowPlace | undefined = d.cardId ? { cardId: d.cardId } : u ? { cardId: u.id, stepId: d.taskId! } : d.epicId ? { projectId: d.epicId } : undefined
    if (!place) return []
    return [{ ...place, id: d.id, ...(d.docId ? { docId: d.docId } : {}), ...(d.url ? { url: d.url } : {}), ...(d.name ? { name: d.name } : {}), by: d.by, at: d.at }]
  })
  return { notes, reviewNotes, docs }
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
