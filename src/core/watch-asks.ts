// The watch's asks: what a person said from the wrist (db-asks.ts), shown as working / done / stopped, and
// tied to the DONE push that answers it. Who may read a reply is still checked by the caller.
import type { Person } from '../shared/types'
import type { NotifyMeta, WatchAsk, WatchSpeech } from '../shared/watch'
import type { Db } from './db'
import { ASK_KEEP_MS } from './db-asks'
import type { People } from './people'
import { briefText } from './watch-inbox'
import { readableMessage } from './watch-reply'

export const ASK_SHOWN = 80
const IDLE_MS = 30 * 60 * 1000 // an open ask with no run after this is dropped (a queued ask has no working run yet)

// The ask cut to 80 chars at a word, with "…".
export function askCut(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= ASK_SHOWN ? t : `${t.slice(0, ASK_SHOWN - 1).replace(/\s+\S*$/, '')}…`
}

// This person's asks for the state: working while an agent's run answers it, done while its reply is unread.
export function asksOf(db: Db, person: Person, now: number): WatchAsk[] {
  const rows = db.openAsks(person.id, now)
  if (!rows.length) return []
  const runs = db.messagesWithRun(['working']).filter((m) => m.run?.replyTo)
  const out: WatchAsk[] = []
  for (const r of rows) {
    const base = { id: r.messageId, agentId: r.agentId, text: askCut(r.text), at: r.at }
    if (r.closedAt === null) {
      // Not closed: working while a run answers it (or just sent and not started); one nothing runs for any more is dropped.
      if (runs.some((m) => m.run?.replyTo === r.messageId) || now - r.at < IDLE_MS) out.push({ ...base, state: 'working' })
    } else out.push(r.replyId ? { ...base, state: 'done', replyId: r.replyId } : { ...base, state: 'stopped' })
  }
  return out
}

// A DONE (replyId set) or a stop (askId set by the run) that answers a watch ask: closes it and says so in the push's meta.
// `to` are the push's targets: an ask of someone else is not this push's.
export function withAsk(db: Db, meta: NotifyMeta, conversationId: string | undefined, to: string[]): NotifyMeta {
  const { askId: candidate, ...rest } = meta
  const from = meta.replyId ? db.message(meta.replyId)?.run?.replyTo : candidate
  let ask = from ? db.askOf(from) : undefined
  // A reply that came back through delegation: the open ask of the one person it went to, in this conversation.
  if (!ask && meta.replyId && to.length === 1 && conversationId) {
    const open = db.openAskIn(to[0]!, conversationId)
    const author = db.message(meta.replyId)?.author
    // Only an ask to that same agent, or to nobody in particular (the Tuca handed it on).
    if (open && (open.agentId === null || (author?.kind === 'agent' && author.id === open.agentId))) ask = open
  }
  // Closed with a reply already, or stopped and this is not a reply: nothing new to say.
  if (!ask || (ask.closedAt !== null && (ask.replyId !== null || !meta.replyId)) || Date.now() - ask.at > ASK_KEEP_MS) return rest
  if (!to.includes(ask.personId)) return rest
  db.closeAsk(ask.messageId, meta.replyId ?? null)
  return { ...rest, askId: ask.messageId, asked: askCut(ask.text) }
}

// The brief for a reply, as this person hears it; `ask` puts their short ask in front (the echo).
export function briefFor(db: Db, people: People, person: Person, replyId: string, ask: boolean, voiceOf: (agentId: string) => string | undefined, own = true): WatchSpeech | null {
  const m = readableMessage(db, people, person, replyId)
  if (!m || m.author.kind !== 'agent' || !m.text.trim()) return null
  const said = ask && m.run?.replyTo ? db.askOf(m.run.replyTo) : undefined
  const echo = said && said.personId === person.id && said.text.length <= ASK_SHOWN ? said.text.trim() : undefined
  const text = briefText(db.agent(m.author.id)?.name ?? '', m.text, echo)
  const voiceId = own ? voiceOf(m.author.id) : undefined
  return { text, ...(voiceId ? { voiceId } : {}) }
}

// The echo brief of a finished watch ask, for the person who asked: what the server makes ahead so the watch finds it ready.
// Warms the agent's own voice (the watch default); a watch with own voices off misses this clip and generates on demand.
export function warmFor(db: Db, people: People, askId: string, replyId: string, voiceOf: (agentId: string) => string | undefined): WatchSpeech | null {
  const person = db.askOf(askId)?.personId
  const p = person ? db.person(person) : undefined
  return p ? briefFor(db, people, p, replyId, true, voiceOf) : null
}
