// Before a person gets a card: the agent's own boss decides what it can, an open question another agent already
// asked is shared instead of repeated, and nothing waits on the person for days.
//  - heldForBoss: ask_user to a person from an agent in a tree makes no card when the agent has a boss it can reach or
//    one waiting on this work: the question is the boss's. The head of an area (or an agent whose boss is out of
//    reach) gets through only with `so_pessoa`. `tentei` opens nothing: it is only shown on the card.
//  - sameAsk / follow / wakeFollowers: one question, one card. Another agent's open question to the same person that
//    says the same thing is offered; the agent that agrees waits on it ("follower") and is woken with the answer.
//  - sweepStale: a question open for days closes and its agent is woken to settle it with its boss (one per sweep).
import { L } from '../shared/lang'
import { bossOf, directReports, MAX_CHAIN, reportsOf } from '../shared/org'
import { INTERNAL_BROWSER_LINK, MAX_CONTEXT_LENGTH, questionHeadline, questionsAsText, questionsOf, type AskContext } from '../shared/questions'
import type { CoreEvent } from '../shared/rpc'
import type { AlsoFor, Agent, Conversation, Delegation, Message, Person, Run } from '../shared/types'
import type { Db } from './db'
import { People } from './people'

// Why only a person can decide: the cases that go to the person from the start.
export const SO_PESSOA = ['dinheiro', 'preco_ou_regra', 'contrato', 'promessa_a_cliente', 'apagar_dados', 'so_ela_consegue'] as const

const STALE_MS = 3 * 24 * 3_600_000 // a question open this long closes, and its agent settles it with the boss
const HOUR = 3_600_000
const META_STALE = 'ask-stale' // { agentId: when its last stale question was closed }: one per agent per hour
const MIN_SHARED = 4 // distinctive words two questions share to be the same one
const MIN_SHARE = 0.35 // ... and this part of the smaller one's words

// ask_user's own fields for all this.
export function askFirstSchema(): Record<string, unknown> {
  return {
    so_pessoa: { type: 'string', enum: [...SO_PESSOA], description: L('core.askFirst.fieldSoPessoa') },
    tentei: { type: 'string', maxLength: MAX_CONTEXT_LENGTH, description: L('core.askFirst.fieldTentei') },
    pergunta_aberta: { type: 'string', description: L('core.askFirst.fieldOpen') }
  }
}

export interface AskFirstArgs {
  soPessoa: boolean
  tentei: string
  open: string // the short code of an open question to share, or "nenhuma"
}

export function readAskFirst(args: Record<string, unknown>): AskFirstArgs {
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  return { soPessoa: (SO_PESSOA as readonly string[]).includes(text(args['so_pessoa'])), tentei: text(args['tentei']), open: text(args['pergunta_aberta']) }
}

// The person who typed the message this reply answers, when one did. A card answered (the decisions alone, nothing
// typed with them), a message the board wrote and a reply with no message of a person's are not that.
export function typedBy(db: Db, msg: Pick<Message, 'run'>): string | undefined {
  const to = msg.run?.replyTo ? db.message(msg.run.replyTo) : undefined
  if (!to || to.author.kind !== 'person' || to.origin === 'board') return undefined
  const card = db.recentMessages(to.conversationId, 60, to.threadId ?? null).find((m) => m.author.kind === 'agent' && m.run?.answerMessage === to.id)
  return card && !card.run?.answerTyped ? undefined : to.author.id
}

const inTree = (agents: Agent[], a: Agent): boolean => !!bossOf(agents, a) || directReports(agents, a.id).length > 0

// The boss a matter goes to before a person: one already waiting on this work (`waiting`), or one the agent can reach.
function bossFirst(i: { agent: Agent; agents: Agent[]; team: Agent[]; chain: Delegation[] }): { boss: Agent; waiting: boolean } | undefined {
  const boss = bossOf(i.agents, i.agent)
  if (!boss) return undefined
  const waiting = i.chain.some((c) => c.from === boss.id)
  return waiting || i.team.some((a) => a.id === boss.id) ? { boss, waiting } : undefined
}

// The same for a raised hand (acionar_pessoa): what the agent is told when its boss comes first. A head, a loose agent
// or one whose boss is out of reach calls the person; so does one that can't delegate any further.
export function heldRaise(i: { agent: Agent; agents: Agent[]; team: Agent[]; chain: Delegation[] }): string | undefined {
  const at = i.agent.kind === 'tuca' ? undefined : bossFirst(i)
  if (!at) return undefined
  if (at.waiting) return L('core.raiseHand.yourBossWaitsOnThisWork', { name: at.boss.name })
  return i.chain.length >= MAX_CHAIN ? undefined : L('core.raiseHand.takeItToYourBoss', { name: at.boss.name, handle: at.boss.handle })
}

// Whether a question for a person is held, and what the agent is told then. `team`: the agents the requester sees;
// `chain`: the work this reply is part of, nearest first, whose askers are already waiting on it. Undefined lets the
// question through.
export function heldForBoss(i: { agent: Agent; agents: Agent[]; team: Agent[]; chain: Delegation[]; args: AskFirstArgs }): string | undefined {
  const { agent, args } = i
  if (agent.kind === 'tuca' || !inTree(i.agents, agent)) return undefined
  const boss = bossOf(i.agents, agent)
  const cases = L('core.askFirst.cases')
  if (!boss) return args.soPessoa ? undefined : L('core.askFirst.asHead', { cases })
  const first = bossFirst(i)
  if (!first) return args.soPessoa ? undefined : L('core.askFirst.bossAway', { name: boss.name, cases })
  if (first.waiting) {
    // Without `to`, ask_user reaches the boss only when the boss handed this work itself (Runner's `boss`).
    const direct = i.chain[0]?.from === boss.id && !i.chain[0].private
    return L('core.askFirst.bossBusy', { name: boss.name, direct, cases })
  }
  return L('core.askFirst.toBoss', { name: boss.name, handle: boss.handle, cases })
}

// The head of an area with a decision only a person can make: it goes to that person even from inside work someone
// handed to it.
export const headForPerson = (agents: Agent[], agent: Agent, args: AskFirstArgs): boolean => args.soPessoa && !bossOf(agents, agent) && directReports(agents, agent.id).length > 0

// Whether `from`, who handed the work down, answers to `agent` (at any depth): a question sent back to it would only
// come up again, so on that work the question goes up from `agent` as if a person had asked.
export const isBelow = (agents: Agent[], agent: Agent, from: Agent): boolean => reportsOf(agents, agent.id).some((a) => a.id === from.id)

// Who gets a head's card when the work is for several people, or for one who left: the one whose DM it is, else the
// first of them still here. In someone else's DM there is no one: it would wait on a yes nobody can give.
export function onePerson(db: Db, requester: Person, askers: string[], dm: string | undefined): Person | undefined {
  const own = db.person(requester.id)
  if (own) return own
  const live = askers.map((id) => db.person(id)).filter((p): p is Person => !!p)
  return dm ? live.find((p) => p.id === dm) : live[0]
}

// "Take over the browser" on the card (a captcha, a sign-in): no boss can do that in this agent's browser.
export const asksTakeover = (args: Record<string, unknown>): boolean => Array.isArray(args['links']) && (args['links'] as unknown[]).some((l) => (l as { url?: unknown } | null)?.url === INTERNAL_BROWSER_LINK)

// What the agent tried, on the card: after the context, and only in the room the context leaves.
export function withTentei(ctx: AskContext | undefined, tentei: string): AskContext | undefined {
  if (!tentei) return ctx
  const text = ctx?.text ?? ''
  const room = MAX_CONTEXT_LENGTH - text.length - (text ? 1 : 0) - L('core.askFirst.beforeAsking', { text: '' }).length
  if (room < 12) return ctx
  const line = L('core.askFirst.beforeAsking', { text: tentei.length > room ? `${tentei.slice(0, room - 1).trimEnd()}…` : tentei })
  return { ...ctx, text: text ? `${text}\n${line}` : line }
}

// ---------- one question, one card ----------

const STOP = new Set(
  ('para pelo pela pelos pelas como mais esta este isso essa esse esse aquele aquela entre sobre depois antes quando porque qual quais quer queremos seria deve devo posso podemos pode fazer feito ainda ja tambem somente apenas outro outra outros outras ' +
    'with that this from have what which should would could about there their them they your will been being into than then when where while also just only other more some such each ' +
    'agent pessoa voce voces preciso precisa preciso need want please').split(' ')
)

// A question's distinctive words: lowercase, no accents, no stopwords, none under 4 letters (numbers of any length kept).
const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => (w.length >= 4 || /^\d+$/.test(w)) && !STOP.has(w)))

const isNumber = (w: string): boolean => /^\d+$/.test(w)

function alike(a: Set<string>, b: Set<string>): boolean {
  // Both questions have numbers and none is shared: they are about different amounts.
  const numbers = [...a].filter(isNumber)
  if (numbers.length && [...b].some(isNumber) && !numbers.some((n) => b.has(n))) return false
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared >= MIN_SHARED && shared >= MIN_SHARE * Math.min(a.size, b.size)
}

const ageWords = (ms: number): string => {
  const min = Math.max(1, Math.round(ms / 60_000))
  return min < 60 ? L('core.askFirst.ageMinutes', { n: min }) : min < 1440 ? L('core.askFirst.ageHours', { n: Math.round(min / 60) }) : L('core.askFirst.ageDays', { n: Math.round(min / 1440) })
}

// An answer may reach another conversation only where everyone who sees that one also sees the asked one.
export function sharable(db: Db, follower: Conversation, asked: Conversation | undefined): boolean {
  if (!asked) return false
  if (follower.id === asked.id) return true
  const people = new People(db)
  return db.people().every((p) => !people.canSeeConversation(p, follower) || people.canSeeConversation(p, asked))
}

// The questions another agent left open for `target` that `requester` may see (and so be quoted), and that the
// follower's conversation may share (sharable), the oldest first.
function openFor(db: Db, i: { me: Agent; requester: Person; target: Person; follower: Conversation }): Message[] {
  const people = new People(db)
  const out: Message[] = []
  for (const q of db.openQuestions()) {
    if (q.agentId === i.me.id || q.askedTo !== i.target.id || q.confirm === 'pending') continue
    const m = db.message(q.id)
    const agent = db.agent(q.agentId)
    const asked = db.conversation(q.conversationId)
    if (m?.run?.status !== 'waiting_input' || !agent || agent.archived || !people.canSeeConversation(i.requester, asked) || !sharable(db, i.follower, asked)) continue
    out.push(m)
  }
  return out
}

// The agent that asked it.
export const askerOf = (db: Db, m: Message): Agent | undefined => (m.author.kind === 'agent' ? db.agent(m.author.id) : undefined)

const askedText = (m: Message): string => `${questionsOf(m.run).map((d) => d.question).join(' ')} ${m.run?.askContext?.text ?? ''}`

// What to do with a question for a person when others may have asked it already: let it through (undefined), show the
// agent the alike ones to choose from, or join the open question it names.
export function sameAsk(db: Db, i: { me: Agent; requester: Person; target: Person; typed: boolean; args: AskFirstArgs; text: string; follower: Conversation }): { text: string; error?: true } | { joins: Message } | undefined {
  const code = i.args.open.toLowerCase()
  if (i.typed || code === 'nenhuma') return undefined
  const open = openFor(db, i)
  if (code) {
    const joins = code.length >= 6 ? open.find((m) => m.id.toLowerCase().startsWith(code)) : undefined
    return joins ? { joins } : { text: L('core.askFirst.noSuchOpen', { code: i.args.open }), error: true }
  }
  const mine = wordsOf(i.text)
  const like = open.filter((m) => alike(mine, wordsOf(askedText(m))))
  if (!like.length) return undefined
  const list = like.map((m) => L('core.askFirst.openLine', { code: m.id.slice(0, 8), agent: askerOf(db, m)?.name ?? '', question: questionHeadline(questionsOf(m.run)), age: ageWords(Date.now() - m.at) })).join('\n')
  return { text: L('core.askFirst.alikeOpen', { list, count: like.length, code: like[0]!.id.slice(0, 8) }) }
}

export interface AskFirstHost {
  db: Db
  emit: (e: CoreEvent) => void
  update: (m: Message, patch: Partial<Message>) => void
  post: (conversationId: string, threadId: string | undefined, text: string) => void
  close: (asked: Message, o?: { stale?: true }) => void // as the card's Cancelar does (wakes its followers); stale: closed for lack of an answer
  paused: () => boolean
  defer: () => void // followers were left to wake after the pause
  wake: (agent: Agent, conv: Conversation, o: { threadId?: string; origin?: Run['origin']; work?: string; task: string }) => void
}

// The agent waits on `asked`: recorded there, and named on the card's context.
export function follow(host: AskFirstHost, asked: Message, f: AlsoFor): void {
  const run = asked.run!
  const alsoFor = [...(run.alsoFor ?? []).filter((x) => !(x.agentId === f.agentId && x.threadId === f.threadId)), f]
  const names = [...new Set(alsoFor.map((x) => host.db.agent(x.agentId)?.name).filter((n): n is string => !!n))]
  const line = L('core.askFirst.alsoWait', { names: names.join(', '), n: names.length })
  const ctx = run.askContext
  const base = ctx?.also && ctx.text.endsWith(ctx.also) ? ctx.text.slice(0, ctx.text.length - ctx.also.length).trimEnd() : (ctx?.text ?? '')
  host.update(asked, { run: { ...run, alsoFor, askContext: { ...ctx, text: base ? `${base}\n${line}` : line, also: line } } })
  host.emit({ type: 'inbox' })
}

// The question ended: answered (`answer`) or closed without one. Each follower is woken once, in its own thread, with
// what it was waiting for. Paused, nobody starts: the end is kept on the message and the first sweep after wakes them.
export function wakeFollowers(host: AskFirstHost, askedId: string, outcome: { answer?: string; stale?: true }): void {
  const asked = host.db.message(askedId)
  const run = asked?.run
  const left = run?.alsoFor?.filter((f) => !f.wokenAt)
  if (!asked || !run) return
  if (!left?.length) {
    if (run.alsoEnded) host.update(asked, { run: (({ alsoEnded: _ended, ...rest }) => rest)(run) })
    return
  }
  if (host.paused()) {
    host.update(asked, { run: { ...run, alsoEnded: outcome } })
    return host.defer()
  }
  const { alsoEnded: _ended, ...rest } = run
  const at = Date.now()
  host.update(asked, { run: { ...rest, alsoFor: run.alsoFor!.map((f) => (f.wokenAt ? f : { ...f, wokenAt: at })) } })
  const askedConv = host.db.conversation(asked.conversationId)
  for (const f of left) {
    const agent = host.db.agent(f.agentId)
    const conv = host.db.conversation(f.conversationId)
    if (!agent || agent.archived || !conv) continue
    const own = host.db.message(f.messageId)?.run
    // Only where the follower may see the asked conversation does it hear the answer; otherwise it is told how it closed.
    const answer = sharable(host.db, conv, askedConv) ? outcome.answer : undefined
    const task =
      answer !== undefined
        ? L('core.askFirst.followerAnswered', { question: questionsAsText(questionsOf(run)), wanted: f.ask, answer })
        : outcome.answer !== undefined
          ? L('core.askFirst.followerHidden', { question: f.ask })
          : outcome.stale
            ? L('core.askFirst.followerStale', { question: f.ask })
            : L('core.askFirst.followerClosed', { question: f.ask })
    host.wake(agent, conv, { ...(f.threadId ? { threadId: f.threadId } : {}), origin: own?.origin, work: own?.work, task })
  }
}

// Followers whose wake waited for the pause to end.
export function wakePending(host: AskFirstHost): void {
  for (const m of host.db.messagesWithPendingFollowers()) wakeFollowers(host, m.id, m.run!.alsoEnded!)
}

// ---------- nothing stuck on the person ----------

// A question to a person open for days, from an agent in a tree: it closes, and the agent is woken to settle it with its
// boss. One per agent per hour, and one per sweep, so a backlog drains slowly. Nothing while paused or in quiet hours.
export function sweepStale(host: AskFirstHost, now: number, quiet: boolean): void {
  if (host.paused() || quiet) return
  const { db } = host
  const agents = db.agents()
  let last: Record<string, number> = {}
  try {
    last = JSON.parse(db.meta(META_STALE) ?? '{}') as Record<string, number>
  } catch {}
  for (const q of db.openQuestions()) {
    if (now - q.createdAt < STALE_MS || q.confirm === 'pending') continue
    const agent = agents.find((a) => a.id === q.agentId)
    if (!agent || agent.archived || agent.kind === 'tuca' || !inTree(agents, agent) || now - (last[agent.id] ?? 0) < HOUR) continue
    const asked = db.message(q.id)
    const conv = db.conversation(q.conversationId)
    if (!asked?.run || asked.run.status !== 'waiting_input' || !conv) continue
    // Handed work goes on by itself when its question closes (Runner.closeQuestion): it is not woken twice.
    const handed = asked.threadId ? db.delegationAt(asked.threadId) : undefined
    if (asked.run.handed || (handed?.state === 'open' && handed.asking === asked.id)) continue
    const kept = Object.fromEntries(Object.entries(last).filter(([, at]) => now - at < HOUR))
    db.setMeta(META_STALE, JSON.stringify({ ...kept, [agent.id]: now }))
    const boss = bossOf(agents, agent)
    host.post(q.conversationId, q.threadId, boss ? L('core.askFirst.staleLine', { agent: agent.name, boss: boss.name }) : L('core.askFirst.staleLineHead', { agent: agent.name }))
    host.close(asked, { stale: true })
    host.wake(agent, conv, { ...(q.threadId ? { threadId: q.threadId } : {}), origin: asked.run.origin, work: asked.run.work, task: L('core.askFirst.staleTask', { question: questionHeadline(questionsOf(asked.run)) || q.text }) })
    return
  }
}
