// The agents' work that has no task behind it: what "Com os agentes" shows, and what Quadro announces in one line.
// Pure, and computed once (useCards), so the tab's count and the line never disagree.
import type { Approval, Inbox } from '../../../../shared/types'
import { familyOf, type BoardCard } from '../../board'
import { repliesIndex, workCardId } from '../epics/epics'
import type { Board } from './model'

// One thing that waits on the person and shows nowhere on Quadro.
export interface AgentWait {
  key: string
  card?: BoardCard // absent: an ask whose conversation we have no card for
  approval?: Approval
  question?: Inbox['questions'][number]
}

export interface AgentsWork {
  waiting: AgentWait[]
  doing: BoardCard[]
  done: BoardCard[]
}

// `approvals`: any that a card may point at; `inbox`: only what waits on the person.
export function agentsWork(b: Board, talk: BoardCard[], approvals: Map<string, Approval>, inbox: Inbox): AgentsWork {
  const { questions } = inbox
  // What Quadro already asks about is left out, so nothing is answered in two places.
  const onBoard = new Set<string>()
  const seen = new Set<string>()
  for (const a of b.asked.values()) {
    onBoard.add(a.card.id)
    if (a.approval) seen.add(a.approval.id)
    if (a.question) seen.add(a.question.id)
  }
  const byQuestion = new Map(questions.map((q) => [q.id, q]))
  const waiting: AgentWait[] = []
  for (const card of talk) {
    if ((card.column !== 'you' && card.column !== 'stuck') || onBoard.has(card.id)) continue
    const approval = card.state === 'approval' ? approvals.get(card.last?.run?.approvalId ?? '') : undefined
    const question = card.state === 'question' && card.last ? byQuestion.get(card.last.id) : undefined
    if (approval) seen.add(approval.id)
    if (question) seen.add(question.id)
    waiting.push({ key: card.id, card, ...(approval ? { approval } : {}), ...(question ? { question } : {}) })
  }
  // Cards only cover team agents and loaded messages: an ask outside them still has to be seen.
  for (const approval of inbox.approvals) if (!seen.has(approval.id)) waiting.push({ key: approval.id, approval })
  for (const question of questions) if (!seen.has(question.id)) waiting.push({ key: question.id, question })

  // The work of a task (and every part of it) is on Quadro already.
  const byId = new Map(talk.map((c) => [c.id, c]))
  const byReply = repliesIndex(talk)
  const covered = new Set<string>()
  const routines = new Set<string>()
  for (const t of b.all) {
    if (t.routineId) routines.add(t.routineId)
    const id = t.workMessageId ? workCardId(t.workMessageId, byId, byReply) : undefined
    if (id) for (const part of familyOf(talk, id, byId)) covered.add(part)
  }
  // Routine runs would bury the rest: only the ones working on a task stay (their asks are above, whatever they are).
  const other = (c: BoardCard): boolean => !covered.has(c.id) && (c.by.kind !== 'routine' || routines.has(c.by.id ?? ''))
  return { waiting, doing: talk.filter((c) => c.column === 'doing' && other(c)), done: talk.filter((c) => c.column === 'done' && other(c)) }
}
