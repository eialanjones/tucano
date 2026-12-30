// "Dispensar o que não é decisão": everything on the person's "Precisa de você" list that only asks them to look
// (a failure, a goal, a cover's nudge about a wait) leaves the list at once.
// It is the same "seen" the list already knows (attention-items.ts): the row is acted on while its key stays, so the
// item stays out until it goes away and comes back as a new episode (a new delivery, a new failure).
// What has something to do stays: approvals, questions, suggested tasks, what waits for their approval, deliveries, a
// task given to them, a raised hand and a stuck wait (one more day, or back to To do). "OK" on the row takes off one
// of the last four (dismissNeed).
import { randomUUID } from 'node:crypto'
import { DECISION_TYPES, NEEDS_ANSWER, type AttentionItem } from '../shared/attention'
import { attentionItems, type ItemsDeps } from './attention-items'

const STUCK_WAIT = /^wait:[^:]+:stuck:/
// Of the new board's rows, only someone who lost it asks to be looked at: each of the others is a card with a next step.
const CARD = /^flow:(?!.*:out$)/

function dismiss(deps: ItemsDeps, personId: string, item: AttentionItem, now: number): void {
  const row = deps.db.noticeByKey(personId, item.id)
  if (row) {
    if (!row.actedAt) return deps.db.noticeActed(personId, item.id, now)
    // Listed again after an earlier OK, and not told yet: this OK is about what came since.
    deps.db.forgetActed(personId, item.id)
  }
  // A live item the log never recorded (rare: the sweep logs each one): a row that is already acted on keeps it out.
  deps.db.logNotice({ id: randomUUID(), personId, at: item.at, type: item.type, origin: 'board', ...(item.agentId ? { agentId: item.agentId } : {}), ...(item.conversationId ? { conversationId: item.conversationId } : {}), title: item.title, body: item.why ?? '', key: item.id, level: 'off', reasons: [], inputs: {}, channels: [], batch: false, sentAt: now, escalated: true, actedAt: now })
}

// "OK" on one row: only the notice goes. A delivery stays to check and a task stays theirs, both on the board.
// False when the row is no longer on their list, or waits on an answer.
export function dismissNeed(deps: ItemsDeps, personId: string, key: string): boolean {
  const item = attentionItems(deps, personId).find((i) => i.id === key)
  if (!item || NEEDS_ANSWER.includes(item.type)) return false
  dismiss(deps, personId, item, deps.now?.() ?? Date.now())
  return true
}

// The keys that left the list, so "Desfazer" can bring exactly those back.
export function dismissNonDecisions(deps: ItemsDeps, personId: string): string[] {
  const now = deps.now?.() ?? Date.now()
  const keys: string[] = []
  const items = attentionItems(deps, personId).filter((i) => !DECISION_TYPES.includes(i.type) && i.type !== 'task_for_me' && !STUCK_WAIT.test(i.id) && !CARD.test(i.id))
  // All or nothing: a failure halfway would leave rows hidden with no keys for "Desfazer".
  deps.db.tx(() => {
    for (const item of items) {
      dismiss(deps, personId, item, now)
      keys.push(item.id)
    }
  })
  return keys
}

// "Desfazer": the dismissed keys wait on the person again. Only their own rows, only these keys.
export function restoreDismissed(deps: ItemsDeps, personId: string, keys: string[]): void {
  for (const key of keys.slice(0, 2000)) deps.db.noticeUnacted(personId, key)
}
