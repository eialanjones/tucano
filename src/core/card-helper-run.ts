// The replies in the thread where a card is being put together with an agent (card-helper.ts): what they may do, the
// one tool that changes the draft, and how the draft stands once they end.
import type { CardDraft, DraftSaid } from '../shared/cards'
import { L } from '../shared/lang'
import { isTeam, type Conversation, type Message, type Person } from '../shared/types'
import { agentsFor } from './access-policy'
import { answerFrom, type Who } from './card-draft'
import type { CardDrafts } from './card-drafts'
import { READ_THREAD, SEARCH_THREADS, type PromptOpts } from './context'
import type { Db } from './db'
import type { Draft } from './db-card-drafts'
import { DOCS_LIST, DOCS_READ, DOCS_SEARCH } from './docs-tools'
import { ALWAYS_LOAD, type ToolDef } from './gateway'
import { VER_OBJETIVOS } from './goal-proposals'
import { SEARCH_MEMORIES } from './memory'
import { VER_QUADRO } from './board-sight'
import { VER_ROTINAS } from './routine-team'
import { READ_SKILL } from './skills'
import { READ_WEB_PAGE, SEARCH_WEB } from './web-tools'
import { WIKI_TOOL_NAMES } from './wiki'

export const CARD_TOOL = 'montar_cartao'
const MAX_SAID = 4_000
// The card as it went with the last message of each draft's thread: what the person changed since is theirs, even
// while the message waited its turn. Lost with a restart, when the card as the reply starts stands in for it.
export const sentCards = new Map<string, CardDraft | undefined>()

// The app's own tools such a reply keeps, all of them reads. An allowlist: a tool added later is off until listed here.
// The runner adds its own two (the images and the files attached to the conversation).
const READS: ReadonlySet<string> = new Set([
  SEARCH_MEMORIES.name,
  SEARCH_THREADS.name,
  READ_THREAD.name,
  ...WIKI_TOOL_NAMES,
  DOCS_LIST,
  DOCS_SEARCH,
  DOCS_READ,
  VER_QUADRO.name,
  VER_OBJETIVOS.name,
  VER_ROTINAS.name,
  READ_SKILL.name,
  SEARCH_WEB.name,
  READ_WEB_PAGE.name
])

const str = (key: string) => ({ type: 'string', description: L(key) })

// The same definition every time: a changed one would end the thread's kept session.
const CARD_DEF: ToolDef = {
  name: CARD_TOOL,
  get description() {
    return L('core.cardHelper.toolDescription')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        titulo: str('core.cardHelper.arg.title'),
        porque: str('core.cardHelper.arg.why'),
        projeto: str('core.cardHelper.arg.project'),
        prioridade: { type: 'integer', minimum: 0, maximum: 3, description: L('core.cardHelper.arg.priority') },
        prazo: str('core.cardHelper.arg.due'),
        subtarefas: {
          type: 'array',
          description: L('core.cardHelper.arg.subtasks'),
          items: { type: 'object', properties: { titulo: str('core.cardHelper.arg.subtaskTitle'), quem: str('core.cardHelper.arg.who'), depois: { type: 'integer', description: L('core.cardHelper.arg.after') } }, required: ['titulo'] }
        },
        fala: str('core.cardHelper.arg.say'),
        pergunta: str('core.cardHelper.arg.question'),
        opcoes: { type: 'array', items: { type: 'string' }, description: L('core.cardHelper.arg.options') }
      },
      required: ['titulo', 'subtarefas', 'fala']
    }
  },
  _meta: { ...ALWAYS_LOAD }
}

// Who and what a card may name, by real id: places in a list would shift between the turns of a kept thread.
export function nameable(db: Db, person: Person) {
  return {
    agents: agentsFor(db, person, db.agents()).filter((a) => !a.deleted && !a.archived && isTeam(a)),
    people: db.people(),
    epics: db.epics(person.id).filter((e) => e.state !== 'done')
  }
}

export interface CardPutting {
  tool?: ToolDef // unset: another agent, or the draft is gone: the reply only reads
  put(args: Record<string, unknown>): { text: string; error?: boolean }
  said(): string | undefined // what the tool last told the person, for a reply that ends without text
}

// Undefined: a reply like any other, decided by one read of the thread's first message. Otherwise it only reads: the
// thread is an open draft's, or what it answers was sent to put a card together (still so once the draft is gone or
// the card made: a retry or a "continue" of it never gets the other tools back).
export function cardPutting(db: Db, drafts: CardDrafts | undefined, p: { conv: Conversation; threadId: string | undefined; replyTo: string | undefined; agentId: string }): CardPutting | undefined {
  if (!p.threadId) return undefined
  const root = db.message(p.threadId)
  if (root?.board?.kind !== 'draft') return undefined
  const threadId = p.threadId
  const open = db.cardDrafts.byThread(threadId)
  if (!open) {
    const answered = p.replyTo ? db.message(p.replyTo) : undefined
    const asked = answered?.author.kind === 'person' ? answered : (db.recentMessages(p.conv.id, 30, threadId).reverse().find((m) => m.author.kind === 'person') ?? root)
    if (asked.board?.kind !== 'draft') return undefined
  }
  const draft = drafts && open?.helper === p.agentId ? open : undefined
  // Also a message typed straight into the thread, a retry and a reply that goes on: an answer is on its way.
  if (draft && draft.stand !== 'working') drafts!.apply(draft.owner, draft.id, { stand: 'working', error: null })
  // The card as the reply last knew it: what the person changed since stays.
  let base: CardDraft | undefined = sentCards.has(threadId) ? sentCards.get(threadId) : draft?.card
  if (draft) sentCards.delete(threadId)
  let told: string | undefined
  return {
    ...(draft ? { tool: CARD_DEF } : {}),
    said: () => told,
    put(args) {
      const gone = { text: L('core.cardHelper.gone'), error: true }
      const now = db.cardDrafts.byThread(threadId)
      const person = now && db.person(now.owner)
      if (!drafts || !draft || !now || !person || now.id !== draft.id || now.helper !== p.agentId) return gone
      const w = nameable(db, person)
      const who: Who = new Map()
      for (const a of w.agents) who.set(a.id, { agentId: a.id })
      for (const x of w.people) who.set(x.id, { personId: x.id })
      // A day behind the server's: the person's own day may still be yesterday there.
      const floor = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
      const out = answerFrom(args, now.card, who, new Map(w.epics.map((e) => [e.id, e.id])), floor)
      if (!out) return { text: L('core.cardHelper.noTitle'), error: true }
      const said: DraftSaid = { by: 'helper', agentId: p.agentId, at: Date.now(), text: out.say || (out.question ? '' : L('core.cardDrafts.ready')), ...(out.question ? { question: out.question, options: out.options ?? [] } : {}) }
      if (!drafts.apply(now.owner, now.id, { card: out.card, base, said, stand: 'working', error: null })) return gone
      base = out.card
      told = [said.text, said.question].filter(Boolean).join(' ')
      return { text: L('core.cardHelper.done') }
    }
  }
}

// The system prompt says nothing of what the reply can't do.
export function puttingPrompt(o: PromptOpts): PromptOpts {
  const { goalTools: _g, team: _t, builder: _b, builderGuide: _bg, github: _gh, ownAccounts: _o, routines: _r, ...rest } = o
  return { ...rest, canRemember: false, suggests: false, creates: false, waiting: [], ...(o.boardTools ? { boardTools: { tidy: false, direct: false, pulls: false, works: false } } : {}) }
}

// The only tools listed for such a reply, and so the only ones it can call. `exposed`: the connectors' reads.
export function puttingTools(putting: CardPutting, offered: ToolDef[], exposed: ReadonlyMap<string, unknown>, alsoReads: string[]): ToolDef[] {
  const kept = offered.filter((t) => exposed.has(t.name) || READS.has(t.name) || alsoReads.includes(t.name))
  return putting.tool ? [...kept, putting.tool] : kept
}

// How the draft stands once nothing more is coming from its helper. `msg`: the reply that ended; unset: there is none.
export function settleDraft(db: Db, drafts: CardDrafts, d: Draft, msg?: Message): void {
  const run = msg?.run
  // Cut, paused at its cap or about to try again, it goes on by itself; if it never does, the safety net comes without a reply.
  if (d.stand !== 'working' || run?.status === 'working' || run?.status === 'interrupted' || run?.status === 'paused' || run?.retryAt) return
  const set = (change: Parameters<CardDrafts['apply']>[2]): void => void drafts.apply(d.owner, d.id, change)
  // Answered: the helper said something since the reply started or, with none, since the person's last message there.
  const since = msg ? (run?.startedAt ?? msg.at) : d.threadId ? lastAsked(db, d.conversationId!, d.threadId) : undefined
  if (since !== undefined && d.said.some((s) => s.by === 'helper' && s.at >= since)) return set({ stand: null, error: null })
  const text = msg?.text.trim()
  if (run?.status === 'done' && text) return set({ said: { by: 'helper', agentId: d.helper!, text: text.slice(0, MAX_SAID), at: Date.now() }, stand: null, error: null })
  if (run?.status === 'waiting_input' || run?.status === 'waiting_approval') return set({ stand: 'needs', error: null })
  set({ stand: 'failed', error: L('core.cardHelper.failed') })
}

const lastAsked = (db: Db, conversationId: string, threadId: string): number | undefined =>
  (db.recentMessages(conversationId, 30, threadId).reverse().find((m) => m.author.kind === 'person') ?? db.message(threadId))?.at

// After each reply of an agent's (runs.ts executeReply): nothing but a read of the thread's first message unless it was a
// draft's. It never turns a finished reply into a failed one.
export function helperReplied(db: Db, drafts: CardDrafts | undefined, p: { agentId: string; threadId: string | undefined; msg?: Message | undefined }): void {
  try {
    if (!drafts || !p.threadId || db.message(p.threadId)?.board?.kind !== 'draft') return
    const d = db.cardDrafts.byThread(p.threadId)
    if (d && d.helper === p.agentId) settleDraft(db, drafts, d, p.msg)
  } catch (e) {
    console.error('[card-helper]', e)
  }
}
