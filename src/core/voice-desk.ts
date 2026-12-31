// What a voice (a meeting's or a call's) follows of the work it asked its agent for: what came back in that thread,
// however late, and what waits for a person's yes. The yes goes through the same gate as the watch's: only someone
// who may see and decide that approval, and never what is pasted or connected in the app.
import type { Approval, Message } from '../shared/types'
import type { Db } from './db'
import type { People } from './people'
import { approvalTitle, watchGate } from './watch'

export interface VoicePlace {
  agentId: string
  conversationId: string
  threadId: string
}

export interface VoiceNews {
  id: string // of the reply
  text: string
  state: 'done' | 'asking' | 'failed' // asking: it needs an answer from the person
  at: number // when it ended
}

export interface VoiceAsk {
  id: string // of the approval
  what: string // in a few plain words, with why the agent wants it
  many?: number // how many things it reaches, counted from the call itself
  inApp?: true // only decided on the screen
}

export interface VoiceDesk {
  news(at: VoicePlace, since: number): VoiceNews[] // oldest first
  asks(at: VoicePlace, personId: string): VoiceAsk[] // oldest first, only what this person may decide
  owed(at: VoicePlace): boolean // somebody it asked still owes an answer, or it is still at it
  decide(id: string, personId: string, yes: boolean): 'ok' | 'in-app' | 'gone'
}

// The longest list in the call's arguments, however deep: "apagar 12 alunos".
export function reaches(v: unknown, depth = 0): number {
  if (depth > 6 || !v || typeof v !== 'object') return 0
  const inner = Object.values(v).map((x) => reaches(x, depth + 1))
  return Math.max(Array.isArray(v) ? v.length : 0, 0, ...inner)
}

const OVER: Record<string, VoiceNews['state']> = { done: 'done', waiting_input: 'asking', failed: 'failed', limit_reached: 'failed', stopped: 'failed' }

export function voiceDesk(o: { db: Db; people: People; decide(id: string, decision: 'approved' | 'refused', by: string): void }): VoiceDesk {
  const { db, people } = o
  const replies = (at: VoicePlace): Message[] => db.recentMessages(at.conversationId, 50, at.threadId).filter((m) => m.author.kind === 'agent' && m.author.id === at.agentId && !!m.run)
  // Words from before a decision: the reply that asked for a yes, or asked a question, is over once that is settled, and
  // what came of it is another reply.
  const stale = (m: Message): boolean => {
    if (m.run!.status !== 'done') return false
    if (db.question(m.id)) return true
    const asked = m.run!.approvalId ? db.approval(m.run!.approvalId) : undefined
    return !!asked && (asked.decidedAt ?? Infinity) >= (m.run!.endedAt ?? m.at)
  }
  // Its own approvals in the thread, and those of whoever it asked from there.
  const waiting = (at: VoicePlace): Approval[] => {
    const asked = db.openDelegationsFrom(at.agentId, at.conversationId, at.threadId)
    return db.approvalsWaiting().filter((a) => {
      const thread = db.message(a.messageId)?.threadId
      if (a.agentId === at.agentId && a.conversationId === at.conversationId && thread === at.threadId) return true
      return asked.some((d) => d.to === a.agentId && d.conversationId === a.conversationId && (d.threadId ?? d.rootId) === thread)
    })
  }
  return {
    news: (at, since) =>
      replies(at)
        .flatMap((m) => {
          if (stale(m)) return []
          const state = OVER[m.run!.status]
          const ended = m.run!.endedAt ?? m.at
          return state && ended > since && (m.text.trim() || state === 'failed') ? [{ id: m.id, text: m.text, state, at: ended }] : []
        })
        .sort((a, b) => a.at - b.at),
    asks: (at, personId) => {
      const person = db.person(personId)
      if (!person) return []
      return waiting(at).flatMap((a) => {
        if (!people.canSeeApproval(person, a) || !people.canDecide(person, a)) return []
        const gate = watchGate(db, people, person, a.id, 'approved', true)
        const many = reaches(a.args)
        return [{ id: a.id, what: [approvalTitle(a), a.why.trim()].filter(Boolean).join(': ').slice(0, 500), ...(many > 1 ? { many } : {}), ...('ok' in gate ? {} : { inApp: true as const }) }]
      })
    },
    owed: (at) => db.openDelegationsFrom(at.agentId, at.conversationId, at.threadId).length > 0 || replies(at).some((m) => m.run!.status === 'working'),
    decide: (id, personId, yes) => {
      const person = db.person(personId)
      if (!person) return 'gone'
      const gate = watchGate(db, people, person, id, yes ? 'approved' : 'refused', true)
      if (!('ok' in gate)) return 'error' in gate && gate.error === 'only-in-app' ? 'in-app' : 'gone'
      o.decide(id, yes ? 'approved' : 'refused', personId)
      return 'ok'
    }
  }
}
