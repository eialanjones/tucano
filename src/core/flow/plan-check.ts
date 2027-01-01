// What a plan has to hold to before it is saved, said in sentences the planner can act on. An authorization of one of the
// five sensitive kinds has to point at a person's own message (who said it is read from there, never taken from the planner),
// unless who runs the board let the planner decide that kind alone (FlowFocus.free).
import { UserError } from '../../shared/errors'
import { placesOf, type FlowPlan } from '../../shared/flow/plan'
import { canEdit, hasStarted, roleOn, skipsReady, type FlowWorld } from '../../shared/flow/rules'
import { SENSITIVE, type FlowAllowed, type FlowBoard, type FlowCard, type FlowSensitive } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import type { Message } from '../../shared/types'
import type { Db } from '../db'
import { openCardsOf, plannerTalks, unplaced } from './plan-digest'
import { cardRef, one } from './words-sight'
import { personRole, type FlowDeps } from './world'

export const MAX_NOW = 3
export class PlanRefused extends UserError {
  constructor(readonly problems: string[]) {
    super(problems.map((p) => `- ${p}`).join('\n'))
  }
}

// A person's own words: not the board's, a colleague's answer, a harness's or a line the app wrote.
export const isPersonsWord = (db: Db, board: FlowBoard, m: Message): m is Message & { author: { kind: 'person'; id: string } } =>
  m.author.kind === 'person' && !m.origin && !m.via && !m.stop && !m.call && !m.whatsapp && !m.run?.delegation && personRole(db, board, m.author.id) !== 'none'

// Words that put an authorization in one of the five, read without accents.
const WORDS: Record<FlowSensitive, RegExp> = {
  delete: /\b(apag\w*|exclu\w*|delet\w*|remov\w*|limpar|limpeza|zerar|drop|truncat\w*|purge|wipe|erase)\b/,
  money: /\b(dinheiro|pag(ar|ue|a|amentos?)|cobr\w*|reembols\w*|estorn\w*|transfer\w*|pix|saque|sacar|boletos?|money|payments?|pay|refunds?|payouts?|charges?|withdraw\w*)\b|r\$|us\$/,
  access: /\b(acessos?|permiss\w*|senhas?|convid\w*|bloque\w*|access|permissions?|revo[kg]\w*|passwords?|grant\w*|invit\w*)\b/,
  price: /\b(precos?|valores|contratos?|descontos?|prices?|pricing|contracts?|discounts?)\b/,
  message: /\b(mensagem|mensagens|e-?mail|whatsapp|message|messages|sms)\b.*\b(cliente|clientes|client|clients|customer|customers|lead|leads)\b|\b(enviar|mandar|send)\b.*\b(cliente|clientes|client|customer|customers)\b/
}
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// `by` of each item comes from the message `ref` names, when there is one.
// That person has to be able to change the board, and to have said it to the planner or on this very card.
function authorize(db: Db, board: FlowBoard, card: FlowCard, items: FlowAllowed[]): string[] {
  const out: string[] = []
  const code = cardRef(card)
  const free = board.focus?.free ?? [] // what people let it decide alone
  const talks = new Set(plannerTalks(db, board).map((x) => x.conversationId))
  const threads = new Set(db.flow.works(card.id).map((x) => x.messageId))
  const here = (m: Message): boolean => talks.has(db.messageConversation(m.id) ?? '') || threads.has(m.threadId ?? m.id)
  for (const item of items) {
    delete item.by
    const at = { card: code, what: one(item.what ?? '', 80) }
    if (item.kind && !SENSITIVE.includes(item.kind)) out.push(L('core.flow.planner.badKind', at))
    const m = item.ref ? db.message(item.ref) : undefined
    const said = m && isPersonsWord(db, board, m) && canEdit(personRole(db, board, m.author.id)) && here(m) ? m.author.id : undefined
    if (said) item.by = said
    if (item.kind && !said && !free.includes(item.kind)) out.push(L('core.flow.planner.needRef', at))
    else if (!item.kind && SENSITIVE.some((k) => !free.includes(k) && WORDS[k].test(plain(item.what ?? '')))) out.push(L('core.flow.planner.needKind', at))
  }
  return out
}

// Where a person themselves put cards since the planner's last plan: parked, or brought back to be worked.
function personsPlaces(db: Db, w: FlowWorld, cards: FlowCard[]): Map<string, 'park' | 'bring'> {
  const out = new Map<string, 'park' | 'bring'>()
  // A day that came holds nothing any more.
  const put = (id: string, lane: string, until: number | undefined): void => {
    if (out.has(id) || (lane === 'dated' && (until ?? 0) <= w.at)) return
    out.set(id, lane === 'shelf' || lane === 'dated' ? 'park' : 'bring')
  }
  let v = db.flow.activePlan(w.board.id)
  for (let hops = 0; v?.small && hops < 100; v = v.was?.plan ? db.flow.plan(v.was.plan) : undefined, hops++) {
    if (!db.person(v.by)) continue
    for (const [id, c] of Object.entries(v.cards)) {
      const place = c.at === v.createdAt ? placesOf(v).get(id) : undefined
      if (place) put(id, place.lane, place.until)
    }
  }
  const since = v?.createdAt ?? -1
  for (const c of cards) if (c.lane && c.lane.at > since && db.person(c.lane.by)) put(c.id, c.lane.k, c.lane.until)
  return out
}

export const frontLead = (db: Db, boardId: string, f: { projectId: string; lead?: string }): string | undefined => f.lead ?? db.flow.projects(boardId).find((p) => p.id === f.projectId)?.lead

// `only`: an adjustment, judged on the cards it touches. Writes `by` on the authorizations it verifies.
export function checkPlan(deps: FlowDeps, world: FlowWorld, plan: FlowPlan, only?: Set<string>): string[] {
  const { db } = deps
  const board = world.board
  const w: FlowWorld = { ...world, started: db.flow.startedCards(board.id), plan }
  const out: string[] = []
  const open = openCardsOf(w)
  const byId = new Map(open.map((c) => [c.id, c]))
  const projects = db.flow.projects(board.id)
  const code = (id: string): string => (byId.has(id) ? cardRef(byId.get(id)!) : one(id, 40))
  const list = (ids: string[]): string => ids.map(code).join(' ')
  const judged = (id: string): boolean => !only || only.has(id)
  const agent = (id: string): boolean => w.isAgent(id) && canEdit(roleOn(board, { id, agent: true })) && !board.focus?.out.includes(id)
  const worker = (id: string): boolean => w.canWork(id) && !board.focus?.out.includes(id) // a front may be a person's

  const placed = [...plan.fronts.flatMap((f) => f.cardIds), ...plan.shelf.map((x) => x.cardId), ...plan.dated.map((x) => x.cardId)]
  const named = [...placed, ...Object.keys(plan.cards), ...plan.asks.flatMap((a) => a.cardIds), ...plan.cleanUp.flatMap((x) => [x.cardId, ...(x.kind === 'merge' ? [x.into ?? ''] : [])])]
  // What an adjustment carries from before may be done by now: only a new plan answers for every card it names.
  const unknown = [...new Set(named.filter((id) => !byId.has(id) && judged(id)))]
  if (unknown.length) out.push(L('core.flow.planner.unknownCards', { cards: list(unknown) }))
  if (!only) {
    const twice = [...new Set(placed.filter((id, i) => placed.indexOf(id) !== i))]
    if (twice.length) out.push(L('core.flow.planner.twice', { cards: list(twice) }))
    if (plan.cleanUp.some((x) => x.into === x.cardId || (x.kind === 'merge' && !x.into))) out.push(L('core.flow.planner.badMerge'))
    const seen = new Set<string>()
    for (const f of plan.fronts) {
      const p = projects.find((x) => x.id === f.projectId)
      if (!p || seen.has(f.projectId)) out.push(L('core.flow.planner.badFront', { name: one(p?.name ?? f.projectId, 60) }))
      seen.add(f.projectId)
      if (p && !(f.doneWhen || p.doneWhen)?.trim()) out.push(L('core.flow.planner.frontDone', { name: one(p.name, 60) }))
      if (f.lead && !worker(f.lead)) out.push(L('core.flow.planner.badLead', { who: one(db.agent(f.lead)?.name ?? db.person(f.lead)?.name ?? f.lead, 40), on: one(p?.name ?? f.projectId, 60) }))
    }
    const now = plan.fronts.filter((f) => f.level === 'now')
    if (now.length > MAX_NOW) out.push(L('core.flow.planner.tooMany', { n: MAX_NOW }))
    const leads = now.map((f) => frontLead(db, board.id, f))
    if (leads.some((id, i) => !id || !worker(id) || leads.indexOf(id) !== i)) out.push(L('core.flow.planner.leads'))
    for (const c of Object.values(plan.cards)) if (c.projectId && !projects.some((p) => p.id === c.projectId)) out.push(L('core.flow.planner.badFront', { name: one(c.projectId, 60) }))
    // A front may be a person's, but a card of it with no lead would be offered to nobody.
    const alone = plan.fronts.filter((f) => !agent(frontLead(db, board.id, f) ?? '')).flatMap((f) => (f.level === 'now' || frontLead(db, board.id, f) ? f.cardIds : [])).filter((id) => byId.get(id) && !byId.get(id)!.lead && !plan.cards[id]?.lead)
    if (alone.length) out.push(L('core.flow.planner.noLead', { cards: list(alone) }))
    const where = new Set(placed)
    const missing = open.filter((c) => !where.has(c.id) && !unplaced(w, c)).map((c) => c.id)
    if (missing.length) out.push(L('core.flow.planner.missing', { n: missing.length, cards: list(missing) }))
  }

  // Prepared: what is worked now and in the next front has to say when it is done.
  const next = plan.fronts.find((f) => f.level === 'next')
  // So has one that comes back on a day: nobody prepares it then.
  const soon = [...[...plan.fronts.filter((f) => f.level === 'now'), ...(next ? [next] : [])].flatMap((f) => f.cardIds), ...plan.dated.map((x) => x.cardId)]
  const bare = soon.filter((id) => {
    const c = byId.get(id)
    return !!c && judged(id) && !plan.cards[id]?.ready && !c.ready && !skipsReady(w, c) && !hasStarted(w, c)
  })
  if (bare.length) out.push(L('core.flow.planner.notPrepared', { cards: list(bare) }))

  const persons = personsPlaces(db, w, open)
  const parked = new Set([...plan.shelf, ...plan.dated].map((x) => x.cardId))
  const placedSet = new Set(placed)
  for (const c of open) {
    if (!judged(c.id) || !placedSet.has(c.id)) continue
    const order = persons.get(c.id)
    if (c.ordered && parked.has(c.id)) out.push(L('core.flow.planner.isOrdered', { card: cardRef(c) }))
    else if (order === 'park' && !parked.has(c.id)) out.push(L('core.flow.planner.personParked', { card: cardRef(c) }))
    else if (order === 'bring' && parked.has(c.id)) out.push(L('core.flow.planner.personBrought', { card: cardRef(c) }))
  }

  for (const [id, entry] of Object.entries(plan.cards)) {
    const c = byId.get(id)
    if (!c || !judged(id)) continue
    // Only what was written now: what was carried from before was judged then.
    if (entry.lead && (entry.at ?? plan.createdAt) === plan.createdAt && entry.lead !== c.lead) {
      if (c.pinned) out.push(L('core.flow.planner.isPinned', { card: cardRef(c) }))
      else if (!agent(entry.lead)) out.push(L('core.flow.planner.badLead', { who: one(db.agent(entry.lead)?.name ?? entry.lead, 40), on: cardRef(c) }))
    }
    if (!entry.ready || entry.ready.at !== plan.createdAt) continue
    if (!entry.ready.doneWhen) out.push(L('core.flow.planner.cardDone', { card: cardRef(c) }))
    out.push(...authorize(db, board, c, entry.ready.allowed))
  }
  return [...new Set(out)]
}
