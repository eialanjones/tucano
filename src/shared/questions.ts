// What an agent asks with ask_user: one to four decisions, each a single choice, a multiple
// choice or a free text. The answers are kept on the asking message, one per decision, and
// go to the agent as my next message, one line each.
import { L } from './lang'
import type { Message, Run } from './types'

export type DecisionKind = 'single' | 'multiple' | 'text'
export interface DecisionOption {
  label: string
  description?: string
  recommended?: true // the one the agent recommends: the card can go on with it in one click
}
export interface Decision {
  question: string
  kind: DecisionKind
  options?: DecisionOption[]
  nextSteps?: true // a list of next steps, not a question: nothing starts ticked, and the card sends what the person ticks as a to-do
}
export interface Answer {
  chosen?: number[] // indexes into the options
  other?: string // "Something else", in a single or multiple choice
  text?: string // the answer to a text decision
  skipped?: true
}
// What's on a decision's card before it's confirmed.
export interface AnswerDraft {
  chosen: number[]
  other: string
  text: string
}

// What the question is about, written by the agent for whoever answers: they may see only the card,
// never the conversation (another person's DM, a phone, Telegram). Kept on the asking message's run.
export interface AskLink {
  label: string
  url: string // http(s), or INTERNAL_BROWSER_LINK: opens this conversation's browser panel (only for who sees it)
}
export interface AskContext {
  text: string
  links?: AskLink[]
  fallback?: true // built from the agent's message (a question asked before contexts existed), not written for the card
  unexplained?: true // the agent was refused twice for a missing or dangling context and the question went as it was
  asked?: string // what the person said was missing, the last time they asked for more context
  pending?: true // more context was asked for and the agent hasn't rewritten it yet
  clarifications?: number // how many times more context was asked for (at most MAX_CLARIFICATIONS)
  updatedAt?: number // when the agent last rewrote it on request
}

export const MAX_CONTEXT_LENGTH = 300
export const MAX_LINKS = 3
export const MAX_LINK_LABEL_LENGTH = 60
export const MAX_CLARIFICATIONS = 2
// After this many refusals for the context, the question goes as it is, marked `unexplained`.
export const MAX_CONTEXT_REFUSALS = 2
export const INTERNAL_BROWSER_LINK = 'tucano:browser'

export const MAX_QUESTIONS = 4
export const MIN_OPTIONS = 1
// The card always adds "Something else" (a free answer) after the agent's options: 4 rows at most.
export const MAX_OPTIONS = 3
// A next-steps list is read as a to-do, not as a menu: it takes more lines than a question's
// options, and it has no "Something else" row pushing the count down.
export const MAX_STEPS = 6
// A decision is read at a glance: what's behind it goes in the question's context (AskContext), not here.
export const MAX_QUESTION_LENGTH = 200
export const MAX_LABEL_LENGTH = 80
export const MAX_DESCRIPTION_LENGTH = 200

const KINDS: DecisionKind[] = ['single', 'multiple', 'text']

// "Pode seguir com a recomendação": every decision answered with the option the agent recommends. Only when
// each one has such an option (a free-text decision has none, so the card asks for it as usual).
export function recommendedAnswers(decisions: Decision[]): Answer[] | undefined {
  if (!decisions.length) return undefined
  const answers: Answer[] = []
  for (const d of decisions) {
    const i = d.kind === 'text' ? -1 : (d.options ?? []).findIndex((o) => o.recommended)
    if (i < 0) return undefined
    answers.push({ chosen: [i] })
  }
  return answers
}

// Messages saved before decisions existed have a question string: it reads as one text decision.
export function questionsOf(run: Run | undefined): Decision[] {
  if (run?.questions?.length) return run.questions
  return run?.question ? [{ question: run.question, kind: 'text' }] : []
}

// A question that was just asked. Answering part of it saves the message again, which asks nothing new.
export function isNewQuestion(message: Message): boolean {
  return message.run?.status === 'waiting_input' && !message.run.answers && questionsOf(message.run).length > 0
}

// A list of next steps: the card reads as a to-do. Like a question, it opens with nothing picked:
// what comes back is what the person chose, never the agent's own list.
export const isNextSteps = (question: Decision): boolean => question.nextSteps === true

// A next-steps card still open. Unlike a question it holds nothing: the reply is done, the next
// message is a message of its own, and the card can be answered, or ignored, for as long as it's there.
export const hasOpenSteps = (run: Run | undefined): boolean => run?.status === 'done' && run.stepsOpen === true

// A question to a person whose reply no longer waits for it (ended, stopped, its request cancelled).
// Still working counts as waiting: the question is kept a moment before the reply says it waits.
export const questionEnded = (run: Run | undefined): boolean => !!run && run.status !== 'waiting_input' && run.status !== 'working'

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const tooLong = (question: string): string =>
  L(
    `Pergunta longa demais (${question.length} caracteres, o máximo é ${MAX_QUESTION_LENGTH}): ponha o que a pessoa precisa saber em contexto, a análise no texto da sua resposta, e deixe aqui só a decisão.`,
    `Question too long (${question.length} characters, at most ${MAX_QUESTION_LENGTH}): put what the person needs to know in contexto, the analysis in your reply's text, and leave only the decision here.`
  )

export function parseQuestions(args: Record<string, unknown>): { questions: Decision[] } | { error: string } {
  if (args['questions'] === undefined && typeof args['question'] === 'string') {
    const question = trimmed(args['question'])
    if (!question) return { error: L('Faltou a pergunta.', 'Missing the question.') }
    return question.length > MAX_QUESTION_LENGTH ? { error: tooLong(question) } : { questions: [{ question, kind: 'text' }] }
  }
  const list = args['questions']
  if (!Array.isArray(list) || list.length === 0) return { error: L('Faltou a pergunta: mande ao menos uma decisão em questions.', 'Missing the question: send at least one decision in questions.') }
  if (list.length > MAX_QUESTIONS) return { error: L(`No máximo ${MAX_QUESTIONS} decisões por pergunta: divida em mais de uma.`, `At most ${MAX_QUESTIONS} decisions per question: split them up.`) }
  const questions: Decision[] = []
  for (const item of list as Record<string, unknown>[]) {
    const question = trimmed(item?.['question'])
    if (!question) return { error: L('Toda decisão precisa de uma pergunta.', 'Every decision needs a question.') }
    if (question.length > MAX_QUESTION_LENGTH) return { error: tooLong(question) }
    const kind = item['kind'] as DecisionKind
    if (!KINDS.includes(kind)) return { error: L(`"${question}": kind tem que ser single, multiple ou text.`, `"${question}": kind must be single, multiple or text.`) }
    if (kind === 'text') {
      questions.push({ question, kind })
      continue
    }
    // Past the limit, the first ones are kept: "Something else" covers the rest.
    const raw = (Array.isArray(item['options']) ? (item['options'] as Record<string, unknown>[]) : []).slice(0, MAX_OPTIONS)
    if (raw.length < MIN_OPTIONS) return { error: L(`"${question}": de ${MIN_OPTIONS} a ${MAX_OPTIONS} opções.`, `"${question}": ${MIN_OPTIONS} to ${MAX_OPTIONS} options.`) }
    const options: DecisionOption[] = []
    for (const o of raw) {
      const label = trimmed(o?.['label'])
      if (!label) return { error: L(`"${question}": toda opção precisa de um label.`, `"${question}": every option needs a label.`) }
      const description = trimmed(o['description'])
      if (label.length > MAX_LABEL_LENGTH || description.length > MAX_DESCRIPTION_LENGTH)
        return {
          error: L(
            `"${question}": label de até ${MAX_LABEL_LENGTH} caracteres e description de até ${MAX_DESCRIPTION_LENGTH}; o detalhe vai no texto da sua resposta.`,
            `"${question}": label up to ${MAX_LABEL_LENGTH} characters and description up to ${MAX_DESCRIPTION_LENGTH}; the detail goes in your reply's text.`
          )
        }
      // One recommended option per decision: the first one marked.
      const recommended = (o['recommended'] === true || o['recomendada'] === true) && !options.some((x) => x.recommended)
      options.push({ label, ...(description ? { description } : {}), ...(recommended ? { recommended: true as const } : {}) })
    }
    questions.push({ question, kind, options })
  }
  return { questions }
}

// What an agent proposes with next_steps: one multiple decision, with nothing ticked. Same limits
// as a decision's options, but more of them; the card's own row takes a step written by hand.
export function parseNextSteps(args: Record<string, unknown>): { decision: Decision } | { error: string } {
  const question = trimmed(args['question'])
  if (question.length > MAX_QUESTION_LENGTH) return { error: tooLong(question) }
  const list = args['steps']
  if (!Array.isArray(list) || list.length === 0) return { error: L('Faltaram os próximos passos: mande de 1 a ' + MAX_STEPS + ' em steps.', 'Missing the next steps: send 1 to ' + MAX_STEPS + ' of them in steps.') }
  if (list.length > MAX_STEPS) return { error: L(`No máximo ${MAX_STEPS} próximos passos: os que não couberem vão no texto da sua resposta.`, `At most ${MAX_STEPS} next steps: the ones that don't fit go in your reply's text.`) }
  const options: DecisionOption[] = []
  const seen = new Set<string>()
  for (const item of list as Record<string, unknown>[]) {
    const label = trimmed(typeof item === 'string' ? item : item?.['label'])
    const description = trimmed(typeof item === 'string' ? '' : item?.['description'])
    if (!label) return { error: L('Todo próximo passo precisa de um label.', 'Every next step needs a label.') }
    if (label.length > MAX_LABEL_LENGTH || description.length > MAX_DESCRIPTION_LENGTH)
      return {
        error: L(
          `Label de até ${MAX_LABEL_LENGTH} caracteres e description de até ${MAX_DESCRIPTION_LENGTH}; o detalhe vai no texto da sua resposta.`,
          `Label up to ${MAX_LABEL_LENGTH} characters and description up to ${MAX_DESCRIPTION_LENGTH}; the detail goes in your reply's text.`
        )
      }
    const key = label.toLowerCase()
    if (seen.has(key)) return { error: L(`"${label}" está duas vezes na lista: junte os dois num só passo.`, `"${label}" is in the list twice: put both in one step.`) }
    seen.add(key)
    options.push(description ? { label, description } : { label })
  }
  return {
    decision: {
      question: question || L('Por onde eu sigo?', 'What comes next?'),
      kind: 'multiple',
      options,
      nextSteps: true
    }
  }
}

export function isAnswered(answer: Answer | null | undefined): boolean {
  return !!answer && (!!answer.chosen?.length || !!answer.other || !!answer.text || !!answer.skipped)
}

export function draftAnswer(question: Decision, draft: AnswerDraft): Answer | null {
  if (question.kind === 'text') return draft.text.trim() ? { text: draft.text.trim() } : null
  const other = draft.other.trim()
  if (question.kind === 'single') return other ? { other } : draft.chosen.length ? { chosen: draft.chosen } : null
  if (!draft.chosen.length && !other) return null
  return { ...(draft.chosen.length ? { chosen: [...draft.chosen].sort((a, b) => a - b) } : {}), ...(other ? { other } : {}) }
}

export function firstUnanswered(questions: Decision[], answers: (Answer | null)[] | undefined): number {
  return questions.findIndex((_, i) => !isAnswered(answers?.[i]))
}

export function answerLabel(question: Decision, answer: Answer): string {
  if (answer.skipped) return L('(pulou)', '(skipped)')
  if (question.kind === 'text') return answer.text ?? ''
  const chosen = [...(answer.chosen ?? [])].sort((a, b) => a - b).map((i) => question.options?.[i]?.label).filter(Boolean)
  // A step written by hand is one more step, not the "Something else" of a menu.
  if (answer.other) chosen.push(`${isNextSteps(question) ? L('Outro passo', 'Another step') : L('Outra coisa', 'Something else')}: ${answer.other}`)
  return chosen.join(', ')
}

// A Markdown list: one line each, in my message bubble as well as for the agent.
export function formatAnswers(questions: Decision[], answers: (Answer | null)[] | undefined): string {
  // One text question reads as a reply, as it did before decisions: the agent knows what it asked.
  const lone = questions.length === 1 && questions[0]!.kind === 'text' ? answers?.[0] : undefined
  if (lone && isAnswered(lone)) return answerLabel(questions[0]!, lone)
  return questions
    .map((q, i) => {
      const answer = answers?.[i]
      return answer && isAnswered(answer) ? `- ${q.question} → ${answerLabel(q, answer)}` : ''
    })
    .filter(Boolean)
    .join('\n')
}

export function questionHeadline(questions: Decision[]): string {
  const first = questions[0]?.question ?? ''
  return questions.length > 1 ? `${first} (+${questions.length - 1})` : first
}

// For the agent's context: a lone text question reads exactly as a question did before.
export function describeQuestions(questions: Decision[]): string {
  return numberedQuestions(questions, '; ')
}

// For a text-only place (the phone): the question alone, or one numbered line per decision.
export function questionsAsText(questions: Decision[]): string {
  return numberedQuestions(questions, '\n')
}

function numberedQuestions(questions: Decision[], separator: string): string {
  if (questions.length === 1 && !questions[0]!.options) return questions[0]!.question
  return questions.map((q, i) => `${i + 1}. ${q.question}${q.options ? ` (${q.options.map((o) => o.label).join(' | ')})` : ''}`).join(separator)
}

// ---------- the context of a question ----------

// The host a link really goes to, as the person must see it ("vercel.com"), or undefined for a link
// that isn't http(s) (javascript:, file:, data: never show as a button).
export function linkHost(url: string): string | undefined {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return u.hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return undefined
  }
}

// Services a label may name, with the domains that are really theirs.
const BRANDS: Record<string, string[]> = {
  vercel: ['vercel.com', 'vercel.app'],
  github: ['github.com', 'githubusercontent.com'],
  google: ['google.com', 'googleusercontent.com', 'goo.gl'],
  gmail: ['google.com', 'gmail.com'],
  microsoft: ['microsoft.com', 'live.com', 'office.com', 'microsoftonline.com'],
  stripe: ['stripe.com'],
  asaas: ['asaas.com'],
  'mercado pago': ['mercadopago.com', 'mercadopago.com.br', 'mercadolivre.com.br'],
  notion: ['notion.so', 'notion.com'],
  slack: ['slack.com'],
  figma: ['figma.com'],
  openai: ['openai.com', 'chatgpt.com'],
  anthropic: ['anthropic.com', 'claude.ai'],
  cloudflare: ['cloudflare.com'],
  railway: ['railway.app', 'railway.com'],
  supabase: ['supabase.com', 'supabase.co'],
  hotmart: ['hotmart.com'],
  meta: ['facebook.com', 'meta.com', 'instagram.com'],
  facebook: ['facebook.com', 'meta.com'],
  instagram: ['instagram.com'],
  whatsapp: ['whatsapp.com', 'wa.me'],
  telegram: ['telegram.org', 't.me'],
  apple: ['apple.com', 'icloud.com']
}
const ownedBy = (host: string, domains: string[]): boolean => domains.some((d) => host === d || host.endsWith(`.${d}`))

// Why a link deserves a second look before the person clicks, in their words; undefined when it looks fine.
// A label that names a service with an address that isn't that service's, a raw IP, a punycode host, plain http.
export function linkRisk(label: string, url: string): string | undefined {
  if (url === INTERNAL_BROWSER_LINK) return undefined
  const host = linkHost(url)
  if (!host) return L('Esse endereço não é um link da web. Não abra.', "That address isn't a web link. Don't open it.")
  const lower = label.toLowerCase()
  for (const [brand, domains] of Object.entries(BRANDS)) {
    if (new RegExp(`(^|[^\\p{L}\\d])${brand}($|[^\\p{L}\\d])`, 'iu').test(lower) && !ownedBy(host, domains))
      return L(`O endereço não é ${domains[0]}. Confira antes de entrar com a sua senha.`, `The address isn't ${domains[0]}. Check it before you sign in.`)
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return L('O link vai pra um número de IP, não pra um site com nome. Confira antes de abrir.', 'The link goes to an IP number, not a named site. Check it before opening.')
  if (host.split('.').some((part) => part.startsWith('xn--'))) return L('O endereço usa letras parecidas com as normais. Confira antes de abrir.', 'The address uses look-alike letters. Check it before opening.')
  if (url.startsWith('http:')) return L('O link não é seguro (sem https). Não digite senha nele.', "The link isn't secure (no https). Don't type a password there.")
  return undefined
}

// A place in the conversation the card can't show: "a mensagem acima", "o link acima", "como eu disse".
// "Acima de R$ 100" is fine: only a reference to where something was said counts.
const DANGLING = /\b(mensagem|link|texto|print|imagem|lista|tabela|explica[çc][ãa]o)\s+(acima|de cima)\b|\b(como|conforme)\s+eu\s+(disse|falei|expliquei|mostrei|mandei)\b|\bveja\s+acima\b|\b(link|message|text|list|table|screenshot)\s+above\b|\bas\s+i\s+(said|mentioned|explained)\b|\bsee\s+above\b/i

export function danglingReference(text: string): boolean {
  return DANGLING.test(text)
}

// Something that looks like a secret: a key, a token, a private key block, a "senha: ...".
const SECRET = [
  /\b(sk|rk|pk)[-_](live|test)?[-_]?[A-Za-z0-9]{16,}/,
  /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{16,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\$aact_[A-Za-z0-9_-]{16,}/,
  /\bAPP_USR-[0-9a-f-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/
]
// "senha: X", "access_token=X", "client_secret=X", "minha senha é X": a name, then a value.
const NAMED = /(senha|password|passwd|token|api[_ -]?key|secret)\s*(?:[:=]|\s(?:é|e|is)\s)\s*([^\s"'<>,;]{8,})/gi
// The value looks like a key (a digit, or upper and lower case mixed), so "Senha: incorreta" or "token: expirado" pass.
const keyLike = (value: string): boolean => /\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value))
export function looksSecret(text: string): boolean {
  if (SECRET.some((r) => r.test(text))) return true
  for (const m of text.matchAll(NAMED)) if (keyLike(m[2] ?? '')) return true
  return false
}

// The context ask_user brings, checked: { context } (or nothing given), or { error } for the agent to fix.
// seesConversation: whether whoever answers can see where it was asked (then a context is welcome, not required).
export function parseContext(args: Record<string, unknown>, questions: Decision[], seesConversation: boolean): { context?: AskContext } | { error: string } {
  const text = trimmed(args['contexto'] ?? args['context'])
  const rawLinks = Array.isArray(args['links']) ? (args['links'] as Record<string, unknown>[]) : []
  const links: AskLink[] = []
  for (const l of rawLinks.slice(0, MAX_LINKS)) {
    const label = trimmed(l?.['label'] ?? l?.['rotulo'])
    const url = trimmed(l?.['url'])
    if (!label || !url) return { error: L('Todo link precisa de label e url.', 'Every link needs a label and a url.') }
    if (label.length > MAX_LINK_LABEL_LENGTH) return { error: L(`Label de link com até ${MAX_LINK_LABEL_LENGTH} caracteres.`, `Link labels up to ${MAX_LINK_LABEL_LENGTH} characters.`) }
    if (url === INTERNAL_BROWSER_LINK) {
      if (!seesConversation)
        return { error: L('Quem vai responder não vê esta conversa e não consegue abrir o painel do navegador dela. Pergunte a quem te fez o pedido.', "Whoever answers doesn't see this conversation and can't open its browser panel. Ask whoever made the request.") }
    } else if (!linkHost(url)) return { error: L(`"${url}" não é um link http(s).`, `"${url}" isn't an http(s) link.`) }
    links.push({ label, url })
  }
  const all = [text, ...questions.flatMap((q) => [q.question, ...(q.options ?? []).flatMap((o) => [o.label, o.description ?? ''])]), ...links.map((l) => l.label)].join('\n')
  // A link's address goes to other screens too: a token in its query string is a secret all the same.
  if (looksSecret(all) || links.some((l) => looksSecret(l.url))) return { error: L('Não coloque senha, chave ou token na pergunta nem no contexto: eles vão pra outras telas (e pro celular). Pra pedir uma chave, use pedir_chave.', "Don't put a password, key or token in the question or its context: they go to other screens (and the phone). To ask for a key, use pedir_chave.") }
  if (text.length > MAX_CONTEXT_LENGTH) return { error: L(`Contexto longo demais (${text.length} caracteres, o máximo é ${MAX_CONTEXT_LENGTH}): diga só o que a pessoa precisa pra decidir.`, `Context too long (${text.length} characters, at most ${MAX_CONTEXT_LENGTH}): say only what the person needs to decide.`) }
  // Only for someone who doesn't see the conversation: whoever does can scroll up.
  const dangling = !seesConversation && danglingReference(all) && !links.length
  if (dangling)
    return { error: L('A pergunta aponta pra algo da conversa ("acima", "como eu disse") que quem responde pode não ver. Escreva o que importa no contexto e ponha os links em links.', 'The question points at something in the conversation ("above", "as I said") the person answering may not see. Write what matters in the context and put the links in links.') }
  if (!text && !seesConversation)
    return { error: L('Quem vai responder não vê esta conversa. Escreva em contexto, em até 2 frases simples, o que está acontecendo e por que precisa da resposta agora; ponha os links em links.', "Whoever answers doesn't see this conversation. Write in contexto, in up to 2 plain sentences, what is going on and why you need the answer now; put the links in links.") }
  if (!text) return links.length ? { context: { text: '', links } } : {}
  return { context: { text, ...(links.length ? { links } : {}) } }
}

// For a question asked before contexts existed, for someone who sees the conversation: the last
// paragraph of the agent's message and the links in it.
export function fallbackContext(messageText: string): AskContext | undefined {
  const paragraphs = messageText.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  const last = paragraphs[paragraphs.length - 1] ?? ''
  const urls = [...new Set(messageText.match(/https?:\/\/[^\s)<>\]"']+/g) ?? [])].slice(0, MAX_LINKS)
  const text = last.length > MAX_CONTEXT_LENGTH ? `${last.slice(0, MAX_CONTEXT_LENGTH - 1).trimEnd()}…` : last
  if (!text && !urls.length) return undefined
  return { text, ...(urls.length ? { links: urls.map((url) => ({ label: linkHost(url) ?? url, url })) } : {}), fallback: true }
}

// The first sentence of a context, for a notification's body.
export function contextHeadline(context: AskContext | undefined): string | undefined {
  const t = context?.text.trim()
  if (!t) return undefined
  const first = t.split(/(?<=[.!?])\s+/)[0] ?? t
  return first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first
}
