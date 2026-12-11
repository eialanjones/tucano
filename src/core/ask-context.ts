// The context of a question asked with ask_user: written by the agent for whoever answers, who may see only
// the card (another person's DM, the phone, Telegram). Checked here, rewritten on request ("Falta contexto?")
// in a quiet turn of the asking agent, and carried along when the question goes to someone else ("Não é comigo").
import { L } from '../shared/lang'
import { inChannel, type Agent, type Conversation, type Message, type Person, type Question } from '../shared/types'
import { contextHeadline, hasOpenSteps, INTERNAL_BROWSER_LINK, linkHost, looksSecret, MAX_CLARIFICATIONS, MAX_CONTEXT_LENGTH, MAX_CONTEXT_REFUSALS, MAX_LINK_LABEL_LENGTH, MAX_LINKS, parseContext, questionHeadline, questionsOf, type AskContext, type AskLink, type Decision } from '../shared/questions'
import type { CoreEvent } from '../shared/rpc'
import type { Db } from './db'
import { People } from './people'
import type { ToolDef } from './gateway'

export const EXPLICAR_PERGUNTA_NAME = 'explicar_pergunta'

// ask_user's and explicar_pergunta's own fields for the context.
export function contextSchema(): Record<string, unknown> {
  return {
    contexto: {
      type: 'string',
      maxLength: MAX_CONTEXT_LENGTH,
      description: L('core.askContext.whatIsGoingOnAndWhyYouNeed')
    },
    links: {
      type: 'array',
      maxItems: MAX_LINKS,
      description: L('core.askContext.linksThePersonNeedsToOpen'),
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', maxLength: MAX_LINK_LABEL_LENGTH, description: L('core.askContext.shortWhatTheButtonSaysOpen') },
          url: { type: 'string', description: L('core.askContext.httpSLink') }
        },
        required: ['label', 'url']
      }
    }
  }
}

// Offered only in the turn that rewrites a question's context, asked for by the person who answers it.
export const EXPLICAR_PERGUNTA: ToolDef = {
  name: EXPLICAR_PERGUNTA_NAME,
  get description() {
    return L('core.askContext.rewritesTheContextOfTheQuestion')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        ...contextSchema(),
        encerrar: { type: 'boolean', description: L('core.askContext.trueToCloseTheQuestionWhen') },
        motivo: { type: 'string', maxLength: 200, description: L('core.askContext.withEncerrarWhyTheQuestion') }
      }
    }
  }
}

// Whether that person sees where the question was asked: a DM's person, someone in a closed channel or
// pair. Whoever doesn't gets only the card, so the context is all they have.
export function seesConversation(db: Db, person: Person | undefined, conversationId: string): boolean {
  const conv = db.conversation(conversationId)
  if (!person || !conv) return false
  if (conv.people && !inChannel(conv, person.id)) return false
  return new People(db).canSeeConversation(person, conv)
}

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

// Everything the question would show anywhere: a secret in any of it never goes, however many times it was refused.
function carriesSecret(args: Record<string, unknown>, questions: Decision[]): boolean {
  const links = Array.isArray(args['links']) ? (args['links'] as Record<string, unknown>[]) : []
  const all = [trimmed(args['contexto'] ?? args['context']), ...questions.flatMap((q) => [q.question, ...(q.options ?? []).flatMap((o) => [o.label, o.description ?? ''])]), ...links.flatMap((l) => [trimmed(l?.['label'] ?? l?.['rotulo']), trimmed(l?.['url'])])]
  return looksSecret(all.join('\n'))
}

// What went in after the agent was refused enough times: the text as given, and only the links that open.
function asGiven(args: Record<string, unknown>, sees: boolean): AskContext {
  const raw = Array.isArray(args['links']) ? (args['links'] as Record<string, unknown>[]) : []
  const links: AskLink[] = []
  for (const l of raw) {
    const label = clip(trimmed(l?.['label'] ?? l?.['rotulo']), MAX_LINK_LABEL_LENGTH)
    const url = trimmed(l?.['url'])
    const opens = url === INTERNAL_BROWSER_LINK ? sees : !!linkHost(url)
    if (label && opens && links.length < MAX_LINKS) links.push({ label, url })
  }
  return { text: clip(trimmed(args['contexto'] ?? args['context']), MAX_CONTEXT_LENGTH), ...(links.length ? { links } : {}), unexplained: true }
}

// ask_user's context, checked. A refusal counts toward `refusals` (the caller keeps it for the turn); past
// MAX_CONTEXT_REFUSALS the question goes as it is, marked unexplained, so the agent is never stuck asking.
export function checkContext(args: Record<string, unknown>, questions: Decision[], sees: boolean, refusals: number): { context?: AskContext } | { error: string; refused: boolean } {
  const parsed = parseContext(args, questions, sees)
  if (!('error' in parsed)) return parsed
  if (carriesSecret(args, questions)) return { error: parsed.error, refused: false }
  if (refusals < MAX_CONTEXT_REFUSALS) return { error: parsed.error, refused: true }
  return { context: asGiven(args, sees) }
}

// A notification's body: the first sentence of the context, else the question itself.
export const questionBody = (text: string, context: AskContext | undefined): string => contextHeadline(context) ?? text

// A context as someone who can't see the conversation may get it: the conversation's browser panel isn't theirs to open.
export function forOutsider(context: AskContext): AskContext {
  if (!context.links?.some((l) => l.url === INTERNAL_BROWSER_LINK)) return context
  const { links, ...rest } = context
  const open = links!.filter((l) => l.url !== INTERNAL_BROWSER_LINK)
  return open.length ? { ...rest, links: open } : rest
}

// What the Runner lends to the work below, bound to itself.
export interface AskHost {
  db: Db
  emit: (e: CoreEvent) => void
  update: (m: Message, patch: Partial<Message>) => void
  post: (conversationId: string, threadId: string | undefined, text: string) => void
  knock: (q: Question, agentName: string) => void
  notify: (title: string, body: string, conversationId: string, threadId: string | undefined, to: string) => void // a notice to one person (the requester of a redirect that waits for their yes)
  decidable: (messageId: string, by: Person) => Message // throws, in the person's words, when it isn't theirs to answer
  answerFor: (asked: Message, text: string, by: Person) => Promise<void> // sent as their message, answering it
  close: (asked: Message) => void // as the card's Cancelar does
  deadlineMs: () => Promise<number>
  paused: () => boolean
  clarifying: (askedId: string) => boolean // a quiet turn for it is queued or running now
  clarify: (agent: Agent, conv: Conversation, asked: Message, task: string) => void // the asking agent's quiet turn
}

// An open question `by` may answer, never a next-steps card.
function openQuestion(host: AskHost, id: string, by: Person): Message {
  const asked = host.decidable(id, by)
  if (hasOpenSteps(asked.run) || asked.run?.status !== 'waiting_input') throw new Error(L('core.askContext.thatQuestionWasAlreadyAnswered'))
  return asked
}

// "Falta contexto?": the agent rewrites the card's context, and the question stays open meanwhile.
export function askForContext(host: AskHost, id: string, request: string, by: Person): void {
  const { db, emit } = host
  const said = request.trim()
  if (!said) throw new Error(L('core.askContext.sayWhatYouAreMissingToDecide'))
  if (said.length > MAX_CONTEXT_LENGTH) throw new Error(L('core.askContext.writeItInUpToMaxcontextlength', { maxContextLength: MAX_CONTEXT_LENGTH }))
  const asked = openQuestion(host, id, by)
  const before = asked.run!.askContext
  // Pending with no turn on it (the app restarted meanwhile): it may be asked again.
  // A turn already at work on this card (even one asked before a redirect) finishes first.
  if (host.clarifying(id)) throw new Error(L('core.askContext.agentIsAlreadyRewritingThis'))
  if ((before?.clarifications ?? 0) >= MAX_CLARIFICATIONS)
    throw new Error(L('core.askContext.moreContextWasAlreadyAsked', { maxClarifications: MAX_CLARIFICATIONS }))
  const agent = asked.author.kind === 'agent' ? db.agent(asked.author.id) : undefined
  const conv = db.conversation(asked.conversationId)
  if (!agent || agent.archived || !conv) throw new Error(L('core.askContext.agentThatAskedIsNoLonger'))
  if (host.paused()) throw new Error(L('core.askContext.agentsArePausedResumeThem'))
  const askContext: AskContext = { ...(before ?? { text: '' }), pending: true, asked: said, clarifications: (before?.clarifications ?? 0) + 1 }
  host.update(asked, { run: { ...asked.run!, askContext } })
  emit({ type: 'inbox' })
  const what = questionHeadline(questionsOf(asked.run))
  host.clarify(
    agent,
    conv,
    asked,
    L('core.askContext.nameIsLookingAtYourQuestion', { name: by.name, what, said })
  )
}

// explicar_pergunta, in the turn askForContext started: the waiting question's context, rewritten (or the question closed).
export function explainQuestion(host: AskHost, askedId: string, args: Record<string, unknown>, agent: Agent): { ok: string } | { error: string } {
  const { db, emit } = host
  const asked = db.message(askedId)
  const q = db.question(askedId)
  if (!asked?.run || asked.run.status !== 'waiting_input' || (q && q.state !== 'open'))
    return { error: L('core.askContext.thatQuestionWasAlreadyAnswered2') }
  if (args['encerrar'] === true) {
    const why = trimmed(args['motivo'])
    // The reason is posted in the conversation: a key or password never goes there.
    if (looksSecret(why)) return { error: L('core.askContext.rewriteTheReasonWithoutKeys') }
    host.close(asked)
    host.post(asked.conversationId, asked.threadId, why ? L('core.askContext.nameClosedTheQuestionWhy', { name: agent.name, why: why.replace(/[.\s]+$/, '') }) : L('core.askContext.nameClosedTheQuestionItIs', { name: agent.name }))
    return { ok: L('core.askContext.questionClosedEndNowWith') }
  }
  // Whoever answers it: the person it's for, or (no question kept: work handed down) the agent above, who didn't read this.
  const sees = q ? seesConversation(db, db.person(q.askedTo), q.conversationId) : false
  // Only what is rewritten is checked: the decisions can't change here, and were checked (for secrets too) when asked.
  const parsed = parseContext(args, [], sees)
  if ('error' in parsed) return parsed
  if (!parsed.context?.text) return { error: L('core.askContext.writeTheContextInContexto') }
  const before = asked.run.askContext
  const askContext: AskContext = {
    text: parsed.context.text,
    ...(parsed.context.links ? { links: parsed.context.links } : {}),
    ...(before?.asked ? { asked: before.asked } : {}),
    ...(before?.clarifications ? { clarifications: before.clarifications } : {}),
    updatedAt: Date.now()
  }
  host.update(asked, { run: { ...asked.run, askContext } })
  emit({ type: 'inbox' })
  return { ok: L('core.askContext.contextUpdatedOnTheCardThe') }
}

// The quiet turn ended (done, failed or stopped) without rewriting it: the card stops waiting for it.
export function clarifyEnded(host: AskHost, askedId: string): void {
  const asked = host.db.message(askedId)
  const context = asked?.run?.askContext
  if (!asked?.run || !context?.pending) return
  // explainQuestion drops `pending` when it rewrites the context, so this turn never did: the try goes back to the person.
  const { pending: _pending, ...rest } = context
  const clarifications = Math.max(0, (context.clarifications ?? 0) - 1)
  host.update(asked, { run: { ...asked.run, askContext: { ...rest, clarifications } } })
  host.emit({ type: 'inbox' })
}

const notMine = (): string =>
  L('core.askContext.imNotTheOneWhoAnswersThis')

// "Não é comigo": the question goes to that person, with its context; to no one, the agent hears in my name that
// it isn't for me, and finds out who.
export async function redirectQuestion(host: AskHost, id: string, to: string | undefined, by: Person): Promise<void> {
  const { db, emit } = host
  const asked = openQuestion(host, id, by)
  if (!to) {
    // What was ticked on the card is mine: it never goes with the question, nor with my answer.
    const { answers: _drafts, ...run } = asked.run!
    if (asked.run!.answers) host.update(asked, { run })
    return host.answerFor(asked, notMine(), by)
  }
  // Awaited first: nothing is read before it, so the question and message are read fresh after it.
  const deadlineMs = await host.deadlineMs()
  const message = openQuestion(host, id, by) // answered meanwhile: throws here
  const q = db.question(id)
  if (!q || q.state !== 'open') throw new Error(L('core.askContext.thisQuestionCantBePassed'))
  const target = db.person(to)
  if (!target) throw new Error(L('core.askContext.thatPersonIsNoLongerInThis'))
  if (target.id === by.id) throw new Error(L('core.askContext.pickSomeoneElseTheQuestion'))
  if (target.id === q.askedTo) throw new Error(L('core.askContext.questionIsAlreadyForName', { name: target.name }))
  // Someone who can't see the conversation, passed on by someone who isn't the requester: the requester says yes first.
  const awaitingYes = !seesConversation(db, target, q.conversationId) && target.id !== q.requestedBy && by.id !== q.requestedBy
  const { toldAt: _told, confirm: _confirm, ...kept } = q
  const next: Question = { ...kept, askedTo: target.id, state: 'open', deadlineAt: Date.now() + deadlineMs, ...(awaitingYes ? { confirm: 'pending' as const } : {}) }
  db.saveQuestion(next)
  // What was ticked on the card is mine: it never goes with the question, nor with my answer.
  const { answers: _drafts, ...run } = message.run!
  // The previous person's request for more context was theirs: the card starts fresh for the new one.
  const fresh = run.askContext ? (({ asked: _asked, pending: _pending, updatedAt: _updated, ...rest }) => ({ ...rest, clarifications: 0 }))(run.askContext) : undefined
  const context = fresh && !seesConversation(db, target, q.conversationId) ? forOutsider(fresh) : fresh
  host.update(message, { run: { ...run, askedTo: target.id, ...(context ? { askContext: context } : {}) } })
  host.post(
    q.conversationId,
    q.threadId,
    awaitingYes
      ? L('core.askContext.nameWantsToPassTheQuestion', { name: by.name, name2: target.name })
      : L('core.askContext.namePassedTheQuestionToName2', { name: by.name, name2: target.name })
  )
  if (awaitingYes) host.notify(L('core.askContext.nameWantsToAskName2', { name: db.agent(q.agentId)?.name ?? L('core.askContext.agent'), name2: target.name }), questionBody(q.text, context), q.conversationId, q.threadId, q.requestedBy)
  else host.knock(next, db.agent(q.agentId)?.name ?? L('core.askContext.agent'))
  emit({ type: 'inbox' })
}
