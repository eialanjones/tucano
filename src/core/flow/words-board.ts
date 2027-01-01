// The board's rules and the list of its cards, as an agent reads them. The guide and the stages' guides are written by who
// runs the board: they are rules to follow, so they stay outside the data fence. Read-only.
import { callOrder, canSee, cardWaits, doneStage, inPlan, inStage, isPaused, isSettled, leadOf, nextStage, openBefore, roleOn, sessionOf, stageOf, stepsOf, type FlowWorld } from '../../shared/flow/rules'
import type { FieldKind, FlowCard, FlowStage } from '../../shared/flow/types'
import { L } from '../../shared/lang'
import { isTeam } from '../../shared/types'
import type { Db } from '../db'
import type { Actor } from './world'
import { cardById, cardRef, dayWords, fence, labelIn, nameOf, one, sightOf, timeWords } from './words-sight'

// A field's kind by the word configurar_quadro takes for it: arguments are Portuguese in every language.
export const FIELD_WORDS: Record<FieldKind, string> = { text: 'texto', choice: 'escolha', yesno: 'sim_nao', number: 'numero', money: 'dinheiro', date: 'data', link: 'link', person: 'pessoa' }

const MAX_PROJECTS = 12
const MAX_NAMES = 15
const MAX_PER_STAGE = 25
const MAX_LISTED = 80

export const some = (names: string[], max: number): string => (names.length > max ? `${names.slice(0, max).join(', ')} +${names.length - max}` : names.join(', '))
const fieldName = (w: FlowWorld, id: string): string => one(w.board.fields.find((f) => f.id === id)?.name ?? id, 60)
const paused = (w: FlowWorld, s: FlowStage): string =>
  !isPaused(s, w.at) ? '' : s.paused!.until === null ? L('core.flow.words.pausedNow') : L('core.flow.words.pausedUntil', { until: timeWords(s.paused!.until) })

// The rules of the whole board; empty when they may not be said here.
export function boardRules(db: Db, who: Actor, w: FlowWorld): string {
  const sight = sightOf(db, who, w)
  if (!sight.rules) return ''
  const b = w.board
  const out = [`## ${L('core.flow.words.rulesTitle', { name: one(b.name, 60) })}`]
  if (b.guide.trim()) out.push(b.guide.trim())
  out.push(L(inPlan(b, {}, who.id) ? 'core.flow.words.howItWorksFocus' : 'core.flow.words.howItWorks'))
  out.push(L(b.multi ? 'core.flow.words.stepsShared' : 'core.flow.words.stepsOfLead'))

  out.push(`\n${L('core.flow.words.stagesTitle')}`)
  b.stages.forEach((s, i) => {
    // Who works where is said only when the board may be seen: those people lead other cards.
    const people = !sight.board ? (s.people.includes(who.id) ? L('core.flow.words.youWorkHere') : '') : s.people.length ? some(s.people.map((id) => nameOf(db, who, id)), MAX_NAMES) : ''
    const bits = [
      s.start ? L('core.flow.words.entry') : '',
      s.done ? L('core.flow.words.isDone') : '',
      people ? L('core.flow.words.worksThere', { who: people }) : '',
      s.other ? L('core.flow.words.isCheck') : '',
      s.ok ? L('core.flow.words.needsOk') : '',
      s.need.length ? L('core.flow.words.requires', { fields: s.need.map((id) => fieldName(w, id)).join(', ') }) : '',
      paused(w, s)
    ].filter(Boolean)
    out.push(`${i + 1}. ${one(s.name, 60)}${bits.length ? ` — ${bits.join('; ')}` : ''}`)
  })

  const hint = (h: string): string => (h.trim() ? `: ${one(h, 200)}` : '')
  if (b.types.length) out.push(`\n${L('core.flow.words.typesTitle')}`, ...b.types.map((t) => `- ${one(t.name, 60)}${hint(t.hint)}`))
  if (b.categories.length) out.push(`\n${L('core.flow.words.categoriesTitle')} ${b.categories.map((c) => one(c.name, 60)).join(', ')}`)
  if (b.fields.length)
    out.push(`\n${L('core.flow.words.fieldsTitle')}`, ...b.fields.map((f) => `- ${one(f.name, 60)} (${FIELD_WORDS[f.kind]}${f.options.length ? `: ${f.options.map((o) => one(o, 60)).join(' | ')}` : ''})${hint(f.hint)}`))

  if (sight.board) {
    const projects = db.flow.projects(b.id).filter((p) => !p.doneAt).map((p) => one(p.name, 80))
    // Anyone who edits names a project: the names are data, never part of the rules.
    if (projects.length) out.push(`\n${L('core.flow.words.projectsTitle')}`, fence([some(projects, MAX_PROJECTS)]))
    const agents = db.agents().filter(isTeam)
    const inside = agents.filter((a) => canSee(roleOn(b, { id: a.id, agent: true })))
    const takePart = inside.length && inside.length === agents.length ? L('core.flow.words.allAgents') : some(inside.map((a) => one(a.name, 60)), MAX_NAMES)
    const admins = [...db.people().filter((p) => p.id === db.ownerId() || b.access.people[p.id] === 'admin'), ...agents.filter((a) => b.access.agents[a.id] === 'admin')].map((x) => one(x.name, 60))
    out.push(`\n${L('core.flow.words.takePart', { agents: takePart || L('core.flow.words.noOne'), admins: some(admins, MAX_NAMES) })}`)
  }
  return out.join('\n')
}

// What holds on the stage the card is in: read before working there and before moving it.
// `passing`: a later stage whose work the agent does without the card going there first.
export function stageRules(db: Db, who: Actor, w: FlowWorld, stage: FlowStage, passing = false): string {
  if (!sightOf(db, who, w).rules) return ''
  const b = w.board
  const out = [`## ${L(passing ? 'core.flow.words.passingStage' : 'core.flow.words.stageTitle', { name: one(stage.name, 60) })}`]
  if (stage.guide.trim()) out.push(stage.guide.trim())
  if (stage.exit.trim()) out.push(L('core.flow.words.exitWhen', { exit: one(stage.exit, 400) }))
  if (stage.need.length) out.push(L('core.flow.words.fieldsBeforeLeaving', { fields: stage.need.map((id) => fieldName(w, id)).join(', ') }))
  if (stage.other) out.push(L('core.flow.words.stageIsCheck'))
  if (stage.ok) out.push(L('core.flow.words.stageAsksOk'))
  if (stage.limit) out.push(L('core.flow.words.stageLimit', { limit: stage.limit, n: inStage(w, stage.id).length }))
  if (stage.each) out.push(L('core.flow.words.stageEach', { n: stage.each }))
  if (isPaused(stage, w.at)) out.push(paused(w, stage))
  const next = nextStage(b, stage.id)
  if (passing) return out.join('\n')
  if (next) out.push(L('core.flow.words.nextStage', { name: one(next.name, 60) }))
  if (w.now.doing === 'paused') out.push(L('core.flow.words.paceAppPaused'))
  else if (w.now.doing === 'stop') out.push(L('core.flow.words.paceStopped'))
  else if (w.now.doing === 'off') out.push(L('core.flow.words.paceOff'))
  return out.join('\n')
}

// The rules again, for a session that was told an older version of them; empty when nothing changed.
export function rulesUpdate(db: Db, who: Actor, w: FlowWorld, c: FlowCard): string {
  const work = sessionOf(w, c.id, who.id)
  if (!work || (work.version ?? 0) >= w.board.version) return ''
  const rules = boardRules(db, who, w)
  return rules ? `${L('core.flow.words.rulesChanged')}\n\n${rules}` : ''
}

export interface ListFilter {
  stage?: string // name or id
  lead?: string // name, handle or id
  project?: string
  text?: string
  mine?: boolean
}

const key = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^@/, '').trim()

// A card in a list: who has it and what holds it.
export function cardLine(db: Db, who: Actor, w: FlowWorld, c: FlowCard): string {
  const lead = leadOf(w, c)
  const steps = stepsOf(w, c.id)
  const before = openBefore(w, c)
  const bits = [
    lead ? L('core.flow.words.leadIs', { who: nameOf(db, who, lead) }) : L('core.flow.words.noLead'),
    steps.length ? L('core.flow.words.stepCount', { done: steps.filter((s) => s.doneAt).length, total: steps.length }) : '',
    c.urgent ? L('core.flow.words.urgent') : '',
    c.dueAt ? L('core.flow.words.due', { date: dayWords(c.dueAt) }) : '',
    c.suggestedBy ? L('core.flow.words.suggestion') : '',
    c.you ? L('core.flow.words.withPersonNow', { who: nameOf(db, who, c.you.who) }) : '',
    cardWaits(w, c) ? L('core.flow.words.allWaiting') : '',
    c.halt?.all && !isSettled(w.board, c) ? L('core.flow.words.halted') : '',
    before.length ? L('core.flow.words.after', { cards: before.map((x) => `[${cardRef(x)}]`).join(' ') }) : ''
  ].filter(Boolean)
  return `- ${labelIn(sightOf(db, who, w), c)} · ${bits.join(' · ')}`
}

// `ver_quadro`: the board's rules, then its cards by stage, one line each.
export function boardList(db: Db, who: Actor, w: FlowWorld, f: ListFilter = {}): string {
  const sight = sightOf(db, who, w)
  const b = w.board
  const no = (what: string, value: string, names: string[]): string => L('core.flow.words.filterUnknown', { what, value: one(value, 60), names: some(names, 30) || L('core.flow.words.noOne') })

  let stageId: string | undefined
  if (f.stage) {
    const found = sight.rules ? b.stages.find((s) => s.id === f.stage || key(s.name) === key(f.stage!)) : undefined
    if (!found) return sight.rules ? no('etapa', f.stage, b.stages.map((s) => one(s.name, 60))) : L('core.flow.words.filterHidden')
    stageId = found.id
  }
  let projectId: string | undefined
  if (f.project) {
    const projects = sight.board ? db.flow.projects(b.id) : []
    const found = projects.find((p) => p.id === f.project || key(p.name) === key(f.project!))
    // Project names are anyone's who edits: listed as data.
    if (!found) return sight.board ? no('projeto', f.project, projects.length ? [fence([some(projects.map((p) => one(p.name, 60)), 30)])] : []) : L('core.flow.words.filterHidden')
    projectId = found.id
  }
  let leadId: string | undefined
  if (f.lead) {
    const all = [...db.agents().filter(isTeam), ...db.people()]
    const found = all.find((x) => x.id === f.lead || key(x.name) === key(f.lead!) || ('handle' in x && key(String(x.handle)) === key(f.lead!)))
    if (!found) return no('responsavel', f.lead, sight.board ? all.map((x) => one(x.name, 60)) : [L('core.flow.tools.notListed')])
    leadId = found.id
  }

  const involved = (c: FlowCard): boolean => c.lead === who.id || c.people.includes(who.id) || stepsOf(w, c.id).some((s) => !s.doneAt && s.who === who.id)
  const want = key(f.text ?? '')
  const cards = w.cards.filter(
    (c) =>
      sight.card(c) &&
      (!stageId || c.stageId === stageId) &&
      (!projectId || c.projectId === projectId) &&
      (!leadId || leadOf(w, c) === leadId) &&
      (!f.mine || involved(c)) &&
      (!want || key(c.title).includes(want) || key(c.description ?? '').includes(want) || cardRef(c) === want)
  )

  const head: string[] = []
  const rules = boardRules(db, who, w)
  if (rules) head.push(rules)
  if (!sight.board) head.push(L('core.flow.words.hiddenFromReaders'))
  if (!cards.length) return [...head, L('core.flow.words.noCards')].join('\n\n')

  const lines: string[] = []
  let listed = 0
  // Where each card is belongs to the board's rules: without them it is one list.
  const groups = sight.rules ? b.stages.map((s) => ({ stage: s, cards: cards.filter((c) => c.stageId === s.id) })) : [{ stage: undefined, cards }]
  for (const g of groups) {
    if (!g.cards.length) continue
    // What is finished is only counted unless it is what was asked for.
    const finished = g.stage?.id === doneStage(b).id && !stageId && !want
    if (g.stage) lines.push(`## ${one(g.stage.name, 60)} (${g.cards.length})`)
    if (finished) {
      lines.push(L('core.flow.words.doneHidden', { stage: one(g.stage!.name, 60) }))
      continue
    }
    const room = Math.max(0, Math.min(stageId ? MAX_LISTED : MAX_PER_STAGE, MAX_LISTED - listed))
    const inOrder = [...g.cards].sort((x, y) => callOrder(b, x, y))
    lines.push(...inOrder.slice(0, room).map((c) => cardLine(db, who, w, c)))
    listed += Math.min(room, g.cards.length)
    if (g.cards.length > room) lines.push(L('core.flow.words.moreCards', { n: g.cards.length - room }))
  }
  return [...head, `## ${L('core.flow.words.cardsTitle')}\n${fence(lines)}`].join('\n\n')
}

// A card of this board that came first or waits on this one, with how it stands.
export function linked(db: Db, who: Actor, w: FlowWorld, id: string): string {
  const other = cardById(db, w, id)
  if (!other) return `[${cardRef({ id })}]`
  const sight = sightOf(db, who, w)
  const stage = sight.rules ? stageOf(w.board, other.stageId) : undefined
  return `${labelIn(sight, other)}${isSettled(w.board, other) ? ` (${L('core.flow.words.finished')})` : stage ? ` (${one(stage.name, 60)})` : ''}`
}
