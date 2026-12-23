// "Dispensar o que não é decisão": everything on the person's "Precisa de você" list that only asks them to look
// (a failure, a goal, a cover's nudge about a wait) leaves the list at once.
// It is the same "seen" the list already knows (attention-items.ts): the row is acted on while its key stays, so the
// item stays out until it goes away and comes back as a new episode (a new delivery, a new failure).
// A task given to them stays until it is done, handed back or passed on. What has something to do stays: approvals, questions, suggested tasks, what waits for their approval, deliveries, a
// raised hand ("Já resolvi" takes it off) and a stuck wait (it waits on a choice: one more day, or back to To do).
import { randomUUID } from 'node:crypto'
import { DECISION_TYPES } from '../shared/attention'
import { attentionItems, type ItemsDeps } from './attention-items'

const STUCK_WAIT = /^wait:[^:]+:stuck:/

// The keys that left the list, so "Desfazer" can bring exactly those back.
export function dismissNonDecisions(deps: ItemsDeps, personId: string): string[] {
  const now = deps.now?.() ?? Date.now()
  const keys: string[] = []
  const items = attentionItems(deps, personId).filter((i) => !DECISION_TYPES.includes(i.type) && i.type !== 'task_for_me' && !STUCK_WAIT.test(i.id))
  // All or nothing: a failure halfway would leave rows hidden with no keys for "Desfazer".
  deps.db.tx(() => {
    for (const item of items) {
      const row = deps.db.noticeByKey(personId, item.id)
      if (row) {
        if (!row.actedAt) deps.db.noticeActed(personId, item.id, now)
      } else {
        // A live item the log never recorded (rare: the sweep logs each one): a row that is already acted on keeps it out.
        deps.db.logNotice({ id: randomUUID(), personId, at: item.at, type: item.type, origin: 'board', ...(item.agentId ? { agentId: item.agentId } : {}), ...(item.conversationId ? { conversationId: item.conversationId } : {}), title: item.title, body: item.why ?? '', key: item.id, level: 'off', reasons: [], inputs: {}, channels: [], batch: false, sentAt: now, escalated: true, actedAt: now })
      }
      keys.push(item.id)
    }
  })
  return keys
}

// "Desfazer": the dismissed keys wait on the person again. Only their own rows, only these keys.
export function restoreDismissed(deps: ItemsDeps, personId: string, keys: string[]): void {
  for (const key of keys.slice(0, 2000)) deps.db.noticeUnacted(personId, key)
}
