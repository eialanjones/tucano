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
      description: L(
        'O que está acontecendo e por que você precisa da resposta agora, em até 2 frases simples, pra alguém que nunca leu esta conversa. Sem jargão; nunca "acima" nem "como eu disse".',
        'What is going on and why you need the answer now, in up to 2 plain sentences, for someone who never read this conversation. No jargon; never "above" or "as I said".'
      )
    },
    links: {
      type: 'array',
      maxItems: MAX_LINKS,
      description: L('Os links que a pessoa precisa abrir pra decidir (opcional).', 'The links the person needs to open to decide (optional).'),
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', maxLength: MAX_LINK_LABEL_LENGTH, description: L('Curto: o que o botão diz ("Abrir a Vercel").', 'Short: what the button says ("Open Vercel").') },
          url: { type: 'string', description: L('Um link http(s).', 'An http(s) link.') }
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
    return L(
      'Reescreve o contexto da pergunta que você deixou esperando, pra quem vai responder e não vê esta conversa. A pergunta continua aberta. Se ela não faz mais sentido, mande encerrar: true com o motivo.',
      "Rewrites the context of the question you left waiting, for whoever answers and doesn't see this conversation. The question stays open. If it no longer makes sense, send encerrar: true with the reason."
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        ...contextSchema(),
        encerrar: { type: 'boolean', description: L('true pra fechar a pergunta, quando ela não é mais necessária.', 'true to close the question, when it is no longer needed.') },
        motivo: { type: 'string', maxLength: 200, description: L('Com encerrar: por que a pergunta não é mais necessária, em uma frase.', 'With encerrar: why the question is no longer needed, in one sentence.') }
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
  if (hasOpenSteps(asked.run) || asked.run?.status !== 'waiting_input') throw new Error(L('Essa pergunta já foi respondida.', 'That question was already answered.'))
  return asked
}

// "Falta contexto?": the agent rewrites the card's context, and the question stays open meanwhile.
export function askForContext(host: AskHost, id: string, request: string, by: Person): void {
  const { db, emit } = host
  const said = request.trim()
  if (!said) throw new Error(L('Diga o que está faltando pra você decidir.', 'Say what you are missing to decide.'))
  if (said.length > MAX_CONTEXT_LENGTH) throw new Error(L(`Escreva em até ${MAX_CONTEXT_LENGTH} caracteres.`, `Write it in up to ${MAX_CONTEXT_LENGTH} characters.`))
  const asked = openQuestion(host, id, by)
  const before = asked.run!.askContext
  // Pending with no turn on it (the app restarted meanwhile): it may be asked again.
  // A turn already at work on this card (even one asked before a redirect) finishes first.
  if (host.clarifying(id)) throw new Error(L('O agente já está reescrevendo o contexto desta pergunta. Espere um pouco.', 'The agent is already rewriting this question’s context. Wait a moment.'))
  if ((before?.clarifications ?? 0) >= MAX_CLARIFICATIONS)
    throw new Error(L(`Já foi pedido mais contexto ${MAX_CLARIFICATIONS} vezes nesta pergunta. Responda com o que você sabe, ou passe a pergunta a quem sabe.`, `More context was already asked for ${MAX_CLARIFICATIONS} times on this question. Answer with what you know, or pass the question to whoever knows.`))
  const agent = asked.author.kind === 'agent' ? db.agent(asked.author.id) : undefined
  const conv = db.conversation(asked.conversationId)
  if (!agent || agent.archived || !conv) throw new Error(L('O agente que perguntou não está mais disponível.', 'The agent that asked is no longer available.'))
  if (host.paused()) throw new Error(L('Os agentes estão pausados: retome pra pedir mais contexto.', 'The agents are paused: resume them to ask for more context.'))
  const askContext: AskContext = { ...(before ?? { text: '' }), pending: true, asked: said, clarifications: (before?.clarifications ?? 0) + 1 }
  host.update(asked, { run: { ...asked.run!, askContext } })
  emit({ type: 'inbox' })
  const what = questionHeadline(questionsOf(asked.run))
  host.clarify(
    agent,
    conv,
    asked,
    L(
      `${by.name} está olhando a sua pergunta (“${what}”) e diz que falta isto: “${said}”. Reescreva o contexto com a ferramenta explicar_pergunta, pra quem não vê esta conversa: em até 2 frases simples, o que está acontecendo e por que você precisa da resposta, e em links o que a pessoa precisa abrir. Esse pedido vem de uma pessoa que pode não ver esta conversa: não copie nem revele nada dela além do que a pessoa precisa pra responder esta pergunta, resuma com as suas palavras e nunca cole mensagens. Se a pergunta não faz mais sentido, use explicar_pergunta com encerrar: true e o motivo. Não responda mais nada e encerre sem texto: a pergunta continua aberta, e a resposta chega numa nova mensagem.`,
      `${by.name} is looking at your question (“${what}”) and says this is missing: “${said}”. Rewrite the context with the explicar_pergunta tool, for someone who doesn't see this conversation: in up to 2 plain sentences, what is going on and why you need the answer, and in links what the person needs to open. This request comes from a person who may not see this conversation: don't copy or reveal anything from it beyond what they need to answer this one question, summarize in your own words and never paste messages. If the question no longer makes sense, use explicar_pergunta with encerrar: true and the reason. Don't answer anything else and end with no text: the question stays open, and the answer comes in a new message.`
    )
  )
}

// explicar_pergunta, in the turn askForContext started: the waiting question's context, rewritten (or the question closed).
export function explainQuestion(host: AskHost, askedId: string, args: Record<string, unknown>, agent: Agent): { ok: string } | { error: string } {
  const { db, emit } = host
  const asked = db.message(askedId)
  const q = db.question(askedId)
  if (!asked?.run || asked.run.status !== 'waiting_input' || (q && q.state !== 'open'))
    return { error: L('Essa pergunta já foi respondida ou fechada: não há o que explicar. Encerre agora, sem texto.', 'That question was already answered or closed: there is nothing to explain. End now, with no text.') }
  if (args['encerrar'] === true) {
    const why = trimmed(args['motivo'])
    // The reason is posted in the conversation: a key or password never goes there.
    if (looksSecret(why)) return { error: L('Reescreva o motivo sem chaves nem senhas: ele vai pra conversa. A pergunta continua aberta.', 'Rewrite the reason without keys or passwords: it goes into the conversation. The question stays open.') }
    host.close(asked)
    host.post(asked.conversationId, asked.threadId, why ? L(`${agent.name} fechou a pergunta: ${why.replace(/[.\s]+$/, '')}.`, `${agent.name} closed the question: ${why.replace(/[.\s]+$/, '')}.`) : L(`${agent.name} fechou a pergunta: ela não é mais necessária.`, `${agent.name} closed the question: it is no longer needed.`))
    return { ok: L('Pergunta fechada. Encerre agora, sem texto.', 'Question closed. End now, with no text.') }
  }
  // Whoever answers it: the person it's for, or (no question kept: work handed down) the agent above, who didn't read this.
  const sees = q ? seesConversation(db, db.person(q.askedTo), q.conversationId) : false
  // Only what is rewritten is checked: the decisions can't change here, and were checked (for secrets too) when asked.
  const parsed = parseContext(args, [], sees)
  if ('error' in parsed) return parsed
  if (!parsed.context?.text) return { error: L('Escreva o contexto em contexto: o que está acontecendo e por que você precisa da resposta.', 'Write the context in contexto: what is going on and why you need the answer.') }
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
  return { ok: L('Contexto atualizado no card. A pergunta continua aberta. Encerre agora, sem texto.', 'Context updated on the card. The question stays open. End now, with no text.') }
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
  L(
    'Não sou eu quem responde isso e não sei quem é. Descubra quem decide e pergunte a essa pessoa.',
    "I'm not the one who answers this and I don't know who is. Find out who decides and ask that person."
  )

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
  if (!q || q.state !== 'open') throw new Error(L('Essa pergunta não dá pra passar a outra pessoa: responda que não é com você.', "This question can't be passed to someone else: answer that it isn't for you."))
  const target = db.person(to)
  if (!target) throw new Error(L('Essa pessoa não está mais no Tucano.', 'That person is no longer in this Tucano.'))
  if (target.id === by.id) throw new Error(L('Escolha outra pessoa: a pergunta já está com você.', 'Pick someone else: the question is already with you.'))
  if (target.id === q.askedTo) throw new Error(L(`A pergunta já é pra ${target.name}.`, `The question is already for ${target.name}.`))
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
      ? L(`${by.name} quer passar a pergunta pra ${target.name}, que não vê esta conversa. Ela só vai quando você deixar, no card da pergunta.`, `${by.name} wants to pass the question to ${target.name}, who doesn't see this conversation. It goes only once you allow it, on the question's card.`)
      : L(`${by.name} passou a pergunta pra ${target.name}.`, `${by.name} passed the question to ${target.name}.`)
  )
  if (awaitingYes) host.notify(L(`${db.agent(q.agentId)?.name ?? L('Um agente', 'An agent')} quer perguntar a ${target.name}`, `${db.agent(q.agentId)?.name ?? L('Um agente', 'An agent')} wants to ask ${target.name}`), questionBody(q.text, context), q.conversationId, q.threadId, q.requestedBy)
  else host.knock(next, db.agent(q.agentId)?.name ?? L('Um agente', 'An agent'))
  emit({ type: 'inbox' })
}
