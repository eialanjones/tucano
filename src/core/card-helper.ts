// Putting a card together with one of the agents (card-drafts.ts `ask`, when the draft has a helper): the person's
// words go to the agent as a message in their DM, in the draft's own thread, with what the draft holds. It answers with
// montar_cartao (card-helper-run.ts), which also says what a reply in that thread may do.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { MAX_CARD_TEXT, MAX_CARD_TITLE, type CardDraftState } from '../shared/cards'
import { agentMayFor } from '../shared/doc-access'
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import { modelInfo, type Agent, type ImageUpload, type Person } from '../shared/types'
import { block, calendar, cardJson, clean, MAX_GIVEN } from './card-draft'
import type { CardDrafts, GivenFile } from './card-drafts'
import { nameable, sentCards, settleDraft } from './card-helper-run'
import type { Draft } from './db-card-drafts'
import { dmWith } from './goals'

const GRACE_MS = 60_000 // a message just sent may not have its reply lined up yet
const AGAIN_MS = 10_000 // a second tap, before the first one's reply is lined up
const MAX_TALK = 12

// Written by people and kept in the message: it calls no one with @.
const quiet = (s: string): string => s.replace(/(^|[^\w@/])@(?=[\p{L}\p{N}])/gu, '$1')

export function helperBusy(drafts: CardDrafts, d: Draft): boolean {
  if (d.stand !== 'working' || !d.helper) return false
  return Date.now() - d.updatedAt < AGAIN_MS || (!!d.conversationId && !!d.threadId && drafts.deps.helper.replying(d.helper, d.conversationId, d.threadId))
}

// The safety net: 'working' with no reply running or on its way (it never started, or a restart dropped it). True: settled.
export function settleLost(drafts: CardDrafts, d: Draft): boolean {
  if (d.stand !== 'working' || !d.helper || Date.now() - d.updatedAt < GRACE_MS) return false
  if (d.conversationId && d.threadId && drafts.deps.helper.replying(d.helper, d.conversationId, d.threadId)) return false
  settleDraft(drafts.deps.db, drafts, d)
  return true
}

// Why this agent can't be asked right now, in the person's words.
function refusal(drafts: CardDrafts, agent: Agent | undefined): string | undefined {
  if (!agent) return L('core.cardHelper.agentGone')
  if (drafts.deps.helper.paused()) return L('core.cardHelper.paused')
  if (agent.specialty?.state === 'studying') return L('core.cardHelper.studying', { name: agent.name })
  // Hermes' daemon keeps the tool list from one turn to the next: the thread's tools can't be set reply by reply.
  if (modelInfo(agent.modelId)?.engine === 'hermes') return L('core.cardHelper.engine', { name: agent.name })
  return undefined
}

// `words`: what the person just said, already kept on the draft. `today`: YYYY-MM-DD where they are.
export async function askHelper(drafts: CardDrafts, person: Person, draft: Draft, turn: { words?: string; today: string }): Promise<CardDraftState> {
  const { db, delivery } = drafts.deps
  const agent = nameable(db, person).agents.find((a) => a.id === draft.helper)
  const no = refusal(drafts, agent)
  if (no) return drafts.failed(draft, no)
  const conversationId = dmWith(delivery, agent!.id, person.id)
  // With its first message gone, the send would open a new thread: it starts over, with the whole draft.
  const root = draft.conversationId === conversationId && draft.threadId ? db.message(draft.threadId) : undefined
  const id = randomUUID()
  const threadId = root?.id ?? id
  // Before anything is awaited or sent: the reply reads the draft by its thread as soon as it starts.
  if (!drafts.apply(person.id, draft.id, { stand: 'working', error: null, conversationId, threadId })) throw new UserError(L('core.cardDrafts.gone'))
  const given = await drafts.given(person, draft)
  const now = db.cardDrafts.of(person.id)
  if (!now || now.id !== draft.id || now.threadId !== threadId) return drafts.current(person.id)!
  const fresh = given.filter((g) => g.file.sentIn !== threadId)
  // All they said since the helper last answered: a message that was refused never reached it.
  const answeredAt = now.said.map((s) => s.by).lastIndexOf('helper')
  const unanswered = now.said.slice(answeredAt + 1).map((s) => s.text).join('\n')
  const words = (root ? unanswered || now.text : now.text).trim() || L('core.cardHelper.onlyFiles')
  const pictures = images(drafts, person, agent!, fresh)
  const text = compose(drafts, { draft: now, person, agentId: agent!.id, words, today: turn.today, follow: !!root, given: fresh, shown: new Set(pictures.map((p) => p.fileId)) })
  const title = clean(now.card?.title || now.text, MAX_CARD_TITLE) || L('core.cardHelper.onlyFiles')
  sentCards.set(threadId, now.card)
  drafts.deps.helper.send(conversationId, text, pictures.map((p) => p.upload), root?.id, person.id, {
    id,
    fresh: true, // never the answer to a question the agent left open
    board: { kind: 'draft', by: 'person', title, body: turn.words ?? words }
  })
  if (!db.message(id)) return drafts.failed(now, L('core.cardHelper.notSent'))
  drafts.sent(person.id, now.id, fresh.map((g) => g.file.id), threadId)
  setTimeout(() => {
    const d = db.cardDrafts.byId(now.id)
    if (d) settleLost(drafts, d)
  }, GRACE_MS + 5_000).unref()
  return drafts.current(person.id)!
}

// Pictures as pictures. A team document's goes only if the agent may read it itself.
function images(drafts: CardDrafts, person: Person, agent: Agent, given: GivenFile[]): { fileId: string; upload: ImageUpload }[] {
  const { db, docs } = drafts.deps
  return given.flatMap((g) => {
    if (typeof g.image !== 'object') return []
    if (g.file.docId) {
      const doc = docs.index.doc(g.file.docId)
      if (!doc || !agentMayFor(agent, db.agents(), person, docs.index.folders(), doc.folderId, 'read')) return []
    }
    try {
      return [{ fileId: g.file.id, upload: { name: g.name, mime: g.image.mime, data: readFileSync(g.image.path).toString('base64') } }]
    } catch {
      return []
    }
  })
}

interface Ask {
  draft: Draft
  person: Person
  agentId: string
  words: string
  today: string
  follow: boolean // the thread has the request, the team and the files sent before
  given: GivenFile[] // the ones not sent in it yet
  shown: ReadonlySet<string> // those whose picture goes with the message
}

// The person's words first; what was written or attached goes in fenced blocks, as data.
function compose(drafts: CardDrafts, ask: Ask): string {
  const { draft: d, person, follow } = ask
  const name = person.name
  const w = nameable(drafts.deps.db, person)
  const c = d.card
  const team = [
    ...w.agents.map((a) => `${a.id} = ${clean(a.name, 80)}${a.role ? ` (${clean(a.role, 120)})` : ''}, ${L('core.cardDraft.agent')}${a.id === ask.agentId ? `, ${L('core.cardHelper.you')}` : ''}`),
    ...w.people.map((x) => `${x.id} = ${clean(x.name, 80)}${x.id === person.id ? `, ${L('core.cardDraft.whoWrote')}` : ''}, ${L('core.cardDraft.person')}`)
  ].join('\n')
  const projects = w.epics.map((e) => `${e.id} = ${clean(e.title, 120)}`).join('\n') || '-'
  const texts = ask.given.filter((g) => !g.image && !g.file.docId).length
  const each = Math.floor(MAX_GIVEN / Math.max(1, texts))
  const files = ask.given.map((g) => {
    const picture = g.image ? L(ask.shown.has(g.file.id) ? 'core.cardDraft.pictureAttached' : 'core.cardDraft.pictureNotShown') : ''
    const body = g.file.docId ? [L('core.cardHelper.teamDoc', { id: g.file.docId }), picture].filter(Boolean).join('\n') : picture || (g.text ?? '').slice(0, each)
    return `### ${clean(g.name, 200)}\n${body}`
  })
  // A new thread halfway (another helper): what was said before it.
  const talk = follow ? [] : d.said.slice(-MAX_TALK).map((s) => `- ${s.by === 'me' ? clean(name, 80) : L('core.cardHelper.helper')}: ${clean(`${s.text}${s.question ? ` ${s.question}` : ''}`, 1_000)}`)
  return quiet(
    [
      `${L(follow ? 'core.cardHelper.followUp' : 'core.cardHelper.lead', { name })}\n${block('PEDIDO', ask.words.slice(0, MAX_CARD_TEXT))}`,
      // Every time: a draft lives for days, and "tomorrow" is read off this list.
      L('core.cardHelper.context', { today: ask.today, calendar: calendar(ask.today) }),
      follow ? '' : `${L('core.cardHelper.team')}\n${block('TIME', team)}\n${L('core.cardHelper.projects')}\n${block('PROJETOS', projects)}`,
      files.length ? `${L('core.cardDraft.given')}\n${block('ANEXOS', files.join('\n\n'))}` : '',
      talk.length ? `${L('core.cardDraft.talk')}\n${block('CONVERSA', talk.join('\n'))}` : '',
      c ? `${L('core.cardDraft.cardNow')}\n${block('CARTAO', cardJson(c, (id) => id || undefined, (id) => id))}` : '',
      L(follow ? 'core.cardHelper.rulesShort' : 'core.cardHelper.rules', { name })
    ]
      .filter(Boolean)
      .join('\n\n')
  )
}
