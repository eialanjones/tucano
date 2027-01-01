// One card as an agent reads it, and the message that starts its work: everything of the card and all its steps at once,
// so no prompt has to teach the board. Read-only.
import { cardBefore, doerOf, goesTo, inPlan, isFor, isSettled, leadOf, missingFields, isFull, openHere, roleOn, sessionOf, stageIndex, stageOf, stepsFor, stepsOf, stepWaits, waitingFor, worksIn, type FlowWorld } from '../../shared/flow/rules'
import type { FieldValue, FlowCard, FlowDocRow, FlowField, FlowStep } from '../../shared/flow/types'
import { clockWords } from '../../shared/board-work'
import type { Requester } from '../../shared/doc-access'
import { L } from '../../shared/lang'
import type { Person } from '../../shared/types'
import type { Db } from '../db'
import type { Docs } from '../docs'
import { changeLines, endsWithRelease } from './changes'
import { readersOf, standing, type Actor } from './world'
import { boardRules, linked, stageRules } from './words-board'
import { block, blockWords, cardRef, dayWords, fence, nameOf, one, sightOf, stepRef, timeWords } from './words-sight'

// Generous: cut only what would drown the rest. `ver_cartao` (full) goes much further.
const NOTES = { all: 30000, each: 8000, least: 1500 } // the steps' notes share one budget: few steps, whole notes
const BRIEF = { description: 8000, notes: NOTES.each, result: 300, doneSteps: 15, comments: 10, comment: 800, title: 300, guide: 1000 }
// `ver_cartao` answers about this much at most: each cut tighter than the one before until it fits. The description is
// whole in all of them (MAX_CARD_TEXT): nowhere else gives it.
const MOST = 25_000
const FULL = [
  { description: 8000, notes: 8000, result: 4000, doneSteps: 200, comments: 40, comment: 3000, title: 300, guide: 1000 },
  { description: 8000, notes: 3000, result: 1000, doneSteps: 100, comments: 20, comment: 1200, title: 300, guide: 400 },
  { description: 8000, notes: 800, result: 300, doneSteps: 40, comments: 10, comment: 600, title: 200, guide: 150 },
  { description: 8000, notes: 200, result: 120, doneSteps: 15, comments: 5, comment: 300, title: 100, guide: 80 }
]
type Limits = typeof BRIEF
const MAX_VALUE = 300 // a field's value in the start message
const MAX_PROJECT = 500 // each text of its project

export interface BriefOptions {
  docs?: Docs // unset: documents are only counted
  full?: boolean
  since?: number // a session that goes on: only what was said after this, and notes kept short
}

function fieldValue(db: Db, who: Actor, f: FlowField, v: FieldValue, max: number): string {
  if (f.kind === 'person') return nameOf(db, who, String(v))
  if (f.kind === 'yesno') return L(v ? 'core.flow.words.yes' : 'core.flow.words.no')
  return one(String(v), max)
}

function waitWords(db: Db, who: Actor, w: FlowWorld, s: FlowStep): string {
  const wait = s.wait!
  const step = wait.about ? w.steps.find((x) => x.id === wait.about) : undefined
  const about = !wait.about
    ? ''
    : wait.kind === 'task'
      ? step
        ? `[${stepRef(step)}]`
        : linked(db, who, w, wait.about)
      : db.agent(wait.about) || db.person(wait.about)
        ? nameOf(db, who, wait.about)
        : one(wait.about, 80)
  const kind = {
    task: L('core.flow.words.waitCard'),
    event: L('core.flow.words.waitEvent'),
    teammate: L('core.flow.words.waitTeammate'),
    outside: L('core.flow.words.waitOutside'),
    decision: L('core.flow.words.waitDecision'),
    train: L('core.flow.words.waitTrain'),
    person: L('core.flow.words.waitPerson')
  }[wait.kind]
  return [kind, about, one(wait.text, 200), wait.until ? L('core.flow.words.comesBack', { at: timeWords(wait.until) }) : ''].filter(Boolean).join(' · ')
}

// Where the card goes once this agent is done (rules.ts, goesTo). Where the rules may not be said, no later stage is named.
const destination = (w: FlowWorld, c: FlowCard, agentId: string, rules: boolean): number => (rules ? goesTo(w, c, agentId) : stageIndex(w.board, c.stageId) + 1)

// The card's steps as this agent stands to them. Every open one is in exactly one list.
function split(w: FlowWorld, c: FlowCard, agentId: string): { ready: FlowStep[]; waiting: FlowStep[]; later: FlowStep[]; others: FlowStep[]; done: FlowStep[] } {
  const all = stepsOf(w, c.id)
  const mine = stepsFor(w, c, agentId)
  const here = new Set(openHere(w, c).map((s) => s.id))
  const later = all.filter((s) => !s.doneAt && !here.has(s.id) && isFor(w, c, s, agentId))
  const taken = new Set([...mine, ...later].map((s) => s.id))
  return {
    ready: mine.filter((s) => !stepWaits(w, s)),
    waiting: mine.filter((s) => stepWaits(w, s)),
    later,
    others: all.filter((s) => !s.doneAt && !taken.has(s.id)),
    done: all.filter((s) => s.doneAt)
  }
}

// The documents hung on a card and its steps, or on a project: the links, and the ones of the app's Docs this agent may open for who reads.
export function documents(db: Db, who: Actor, rows: FlowDocRow[], docs: Docs | undefined, c?: FlowCard): string[] {
  if (!rows.length) return []
  const agent = db.agent(who.id)
  // Only what the requester and every reader may open. A request someone else changed takes the team's access on top.
  const people = who.outside ? [] : [...new Set([...(c ? [c.askedBy] : []), ...readersOf(db, who)])].map((id) => db.person(id)).filter((p): p is Person => !!p)
  const open = (requester: Requester): [string, string][] => (agent && docs?.ready ? docs.foldersFor(agent, requester, 'read').map((f) => [f.id, f.path]) : [])
  const team = c?.shared || who.shared ? new Set(open(null).map(([id]) => id)) : undefined
  // With no person known, `foldersFor` would answer with the team's access: nothing is named then.
  const paths = new Map(people.length ? open(people.length === 1 ? people[0] : people).filter(([id]) => !team || team.has(id)) : [])
  const out: string[] = []
  const seen = new Set<string>()
  let closed = 0
  for (const r of rows) {
    const id = r.docId ?? r.url ?? r.id
    if (seen.has(id)) continue
    seen.add(id)
    if (r.url) out.push(`- ${r.name ? `${one(r.name, 80)}: ` : ''}${one(r.url, Infinity)}`)
    else {
      const d = r.docId && docs?.ready ? docs.index.doc(r.docId) : undefined
      if (!d || d.trashedAt || !paths.has(d.folderId)) closed++
      else out.push(`- ${one(`${paths.get(d.folderId)}/${d.name}`, 200)}${d.summary && !docs!.unapproved(d) ? ` — ${one(d.summary, 160)}` : ''}`)
    }
  }
  if (closed) out.push(L(docs ? 'core.flow.words.docsClosed' : 'core.flow.words.docsUnlisted', { n: closed }))
  return out
}

// The card and every step of it, inside the data fence. What may not be said here is only its code.
export function cardBrief(db: Db, who: Actor, w: FlowWorld, c: FlowCard, opts: BriefOptions = {}): string {
  if (!opts.full) return written(db, who, w, c, opts, BRIEF)
  let out = ''
  // The fields' values are whole on top of that: nowhere else gives them.
  const most = MOST + Object.values(c.vals).reduce<number>((n, v) => n + String(v).length, 0)
  for (const max of FULL) if ((out = written(db, who, w, c, opts, max)).length <= most) return out
  // Hundreds of steps: the end is left out, and said so. The fence stays closed.
  return `${out.slice(0, out.lastIndexOf('\n', most))}\n${L('core.flow.words.cutHere')} ${L('core.flow.words.seeStepWhole', { card: cardRef(c) })}\nTAREFA>>>`
}

function written(db: Db, who: Actor, w: FlowWorld, c: FlowCard, opts: BriefOptions, max: Limits): string {
  const sight = sightOf(db, who, w)
  if (!sight.card(c)) return `[${cardRef(c)}]\n${L('core.flow.words.hiddenFromReaders')}`
  const again = opts.since !== undefined
  // In full there is no fuller card to point at: a step is read whole with `passo`, the rest only says it was cut.
  const rest = opts.full ? L('core.flow.words.cutHere') : L('core.flow.words.restInVerCartao', { card: cardRef(c) })
  const inStep = (s: FlowStep): string => L('core.flow.words.restInStep', { card: cardRef(c), step: stepRef(s) })
  const leftOut = (n: number): string => L(opts.full ? 'core.flow.words.leftOut' : 'core.flow.words.earlierOnes', { n })
  const b = w.board
  const stage = stageOf(b, c.stageId)
  const lead = leadOf(w, c)
  const out: string[] = [`${L('core.flow.words.cardTitle')} [${cardRef(c)}] ${one(c.title, 200)}`]

  const facts = [
    sight.rules && stage ? L('core.flow.words.inStage', { name: one(stage.name, 60) }) : '',
    lead ? L('core.flow.words.leadIs', { who: nameOf(db, who, lead) }) : L('core.flow.words.noLead'),
    L('core.flow.words.askedBy', { who: nameOf(db, who, c.askedBy) }),
    c.createdBy ? L('core.flow.words.createdBy', { who: nameOf(db, who, c.createdBy) }) : '',
    c.urgent ? L('core.flow.words.urgent') : '',
    c.halt?.all && !isSettled(b, c) ? L('core.flow.words.halted') : '',
    c.dueAt ? L('core.flow.words.due', { date: dayWords(c.dueAt) }) : '',
    c.doneAt ? L('core.flow.words.doneOn', { date: dayWords(c.doneAt) }) : '',
    c.archivedAt ? L('core.flow.words.archivedOn', { date: dayWords(c.archivedAt) }) : ''
  ].filter(Boolean)
  out.push(facts.join(' · '))
  if (c.people.length) out.push(L('core.flow.words.alsoTakePart', { who: c.people.map((id) => nameOf(db, who, id)).join(', ') }))
  if (c.shared) out.push(L('core.flow.words.sharedRequest'))
  if (c.ready && inPlan(b, c, who.id)) {
    out.push(`${L('core.flow.words.readyDoneWhen')} ${one(c.ready.doneWhen, 1000)}`)
    if (c.ready.allowed.length) out.push(L('core.flow.words.readyAllowed'), ...c.ready.allowed.map((a) => {
      const by = [a.by ? nameOf(db, who, a.by) : '', a.ref ? one(a.ref, 200) : ''].filter(Boolean).join(' · ')
      return `- ${one(a.what, 300)}${by ? ` (${by})` : ''}`
    }))
  }
  if (c.suggestedBy) out.push(L('core.flow.words.suggestion'))
  if (c.you && c.you.for !== 'steps') out.push(L(c.you.for === 'ok' ? 'core.flow.words.waitsOkOf' : 'core.flow.words.waitsAnswerOf', { who: nameOf(db, who, c.you.who), what: one(c.you.what, 300) }))

  if (sight.rules) {
    const type = b.types.find((t) => t.id === c.typeId)
    const category = b.categories.find((x) => x.id === c.categoryId)
    if (type) out.push(L('core.flow.words.typeIs', { name: one(type.name, 60) }))
    if (category) out.push(L('core.flow.words.categoryIs', { name: one(category.name, 60) }))
    const values = b.fields.flatMap((f) => (c.vals[f.id] === undefined || c.vals[f.id] === '' ? [] : [`${one(f.name, 60)}: ${fieldValue(db, who, f, c.vals[f.id]!, opts.full ? Infinity : MAX_VALUE)}`]))
    const more = !opts.full && Object.values(c.vals).some((v) => String(v).length > MAX_VALUE)
    if (values.length) out.push(`${L('core.flow.words.fieldsTitle')} ${values.join(' · ')}${more ? ` ${rest}` : ''}`)
    const project = c.projectId ? db.flow.project(c.projectId) : undefined
    if (project) {
      out.push(L('core.flow.words.projectIs', { name: one(project.name, 80) }))
      if (project.why) out.push(`  ${L('core.flow.words.projectWhy')} ${one(project.why, MAX_PROJECT)}`)
      if (project.doneWhen) out.push(`  ${L('core.flow.words.projectDoneWhen')} ${one(project.doneWhen, MAX_PROJECT)}`)
      if (project.outOfScope) out.push(`  ${L('core.flow.words.projectOutOfScope')} ${one(project.outOfScope, MAX_PROJECT)}`)
      if (sight.board && [project.why, project.doneWhen, project.outOfScope].some((t) => (t?.length ?? 0) > MAX_PROJECT)) out.push(`  ${L('core.flow.words.projectWhole', { name: one(project.name, 80) })}`)
    }
  }
  if (c.description && !again) out.push(L('core.flow.words.descriptionTitle'), block(c.description, max.description, rest))

  const { ready, waiting, later, others, done } = split(w, cardBefore(w, c, destination(w, c, who.id, sight.rules)), who.id)
  const noted = [...ready, ...waiting].filter((s) => s.notes).length
  const notesMax = opts.full ? max.notes : again ? 300 : Math.max(NOTES.least, Math.min(max.notes, Math.floor(NOTES.all / Math.max(1, noted))))
  const line = (s: FlowStep, extra: string[] = [], notes = true): string[] => {
    const tags = [
      ...extra,
      s.ok && !s.doneAt ? L('core.flow.words.stepNeedsOk') : '',
      s.dueAt && !s.doneAt ? L('core.flow.words.due', { date: dayWords(s.dueAt) }) : ''
    ].filter(Boolean)
    const head = `- [${stepRef(s)}] ${one(s.title, max.title)}${tags.length ? ` (${tags.join('; ')})` : ''}`
    const more = notes && s.notes ? [block(s.notes, notesMax, inStep(s))] : []
    // How a person does it: only for who asks to see the whole card.
    if (opts.full && s.guide) more.push(`    ${L('core.flow.words.howAPersonDoes')} ${one([s.guide.label, s.guide.url ?? '', ...s.guide.steps].filter(Boolean).join(' · '), max.guide)}`)
    return [head, ...more]
  }
  const section = (title: string, lines: string[]): void => void (lines.length && out.push('', title, ...lines))

  section(L('core.flow.words.yourStepsNow', { n: ready.length }), ready.flatMap((s) => line(s)))
  section(L('core.flow.words.yourStepsWaiting'), waiting.flatMap((s) => line(s, [waitWords(db, who, w, s)])))
  section(L('core.flow.words.yourStepsLater'), later.flatMap((s) => line(s, [sight.rules ? L('core.flow.words.onlyInStage', { name: one(stageOf(b, s.stageId!)?.name ?? '', 60) }) : L('core.flow.words.onlyLater')], false)))
  section(
    L('core.flow.words.stepsOfOthers'),
    others.flatMap((s) => {
      const doer = doerOf(w, c, s)
      return line(s, [doer ? nameOf(db, who, doer) : '', s.wait && stepWaits(w, s) ? waitWords(db, who, w, s) : ''].filter(Boolean), false)
    })
  )
  const shownDone = done.slice(-max.doneSteps)
  section(L('core.flow.words.stepsDone', { n: done.length }), [
    ...(done.length > shownDone.length ? [leftOut(done.length - shownDone.length)] : []),
    ...(opts.full && done.some((s) => (s.result?.length ?? 0) > max.result) ? [L('core.flow.words.seeStepWhole', { card: cardRef(c) })] : []),
    ...shownDone.map((s) => `- [${stepRef(s)}] ${one(s.title, Math.min(200, max.title))}${s.result ? ` → ${one(s.result, max.result)}` : ''}`)
  ])

  section(L('core.flow.words.comesBefore'), c.after.map((id) => `- ${linked(db, who, w, id)}`))
  section(L('core.flow.words.waitsForThis'), waitingFor(w, c.id).map((x) => `- ${linked(db, who, w, x.id)}`))
  section(L('core.flow.words.documentsTitle'), documents(db, who, db.flow.docs({ cardId: c.id }), opts.docs, c))

  section(L('core.flow.changes.title'), changeLines(db, b, c, w.at))

  const notes = db.flow.notes({ cardId: c.id }).filter((n) => !again || n.at > opts.since!)
  const shown = notes.slice(-max.comments)
  section(L(again ? 'core.flow.words.newComments' : 'core.flow.words.comments'), [
    ...(notes.length > shown.length ? [leftOut(notes.length - shown.length)] : []),
    ...shown.flatMap((n) => [`- ${dayWords(n.at)} ${nameOf(db, who, n.by)}${n.stepId ? ` [${stepRef({ id: n.stepId })}]` : ''}:`, block(n.text, max.comment, rest)])
  ])
  return fence(out)
}

// One step whole, for what the card had to cut: its notes, result, how a person does it and what was said on it.
export function stepBrief(db: Db, who: Actor, w: FlowWorld, c: FlowCard, s: FlowStep): string {
  if (!sightOf(db, who, w).card(c)) return `[${cardRef(c)}]\n${L('core.flow.words.hiddenFromReaders')}`
  const doer = s.doneAt ? s.doneBy : doerOf(w, c, s)
  const facts = [
    s.doneAt ? L('core.flow.words.stepDoneOn', { date: dayWords(s.doneAt) }) : '',
    doer ? nameOf(db, who, doer) : '',
    s.ok && !s.doneAt ? L('core.flow.words.stepNeedsOk') : '',
    s.dueAt && !s.doneAt ? L('core.flow.words.due', { date: dayWords(s.dueAt) }) : '',
    s.wait && !s.doneAt ? waitWords(db, who, w, s) : ''
  ].filter(Boolean)
  const out = [`[${stepRef(s)}] ${one(s.title, 300)}${facts.length ? ` (${facts.join('; ')})` : ''}`]
  if (s.notes) out.push(block(s.notes, FULL[0]!.description))
  if (s.result) out.push(L('core.flow.words.resultTitle'), block(s.result, FULL[0]!.description))
  if (s.guide) out.push(`${L('core.flow.words.howAPersonDoes')} ${one([s.guide.label, s.guide.url ?? '', ...s.guide.steps].filter(Boolean).join(' · '), 2000)}`)
  const notes = db.flow.notes({ cardId: c.id }).filter((n) => n.stepId === s.id)
  const shown = notes.slice(-10)
  if (notes.length) out.push(L('core.flow.words.comments'))
  if (notes.length > shown.length) out.push(L('core.flow.words.leftOut', { n: notes.length - shown.length }))
  for (const n of shown) out.push(`- ${dayWords(n.at)} ${nameOf(db, who, n.by)}:`, block(n.text, 2000, L('core.flow.words.cutHere')))
  return fence(out)
}

// What to call, in order, to finish: depends on where the card is and on whose the open steps are.
function howToFinish(db: Db, who: Actor, w: FlowWorld, c: FlowCard): string {
  const sight = sightOf(db, who, w)
  const card = cardRef(c)
  const b = w.board
  const out = [`## ${L('core.flow.words.howTitle')}`]
  // Nothing to do on it yet: say only that.
  if (c.suggestedBy) return [...out, blockWords(db, who, w, { why: 'suggested' }, c)].join('\n')
  if (c.you && c.you.for !== 'steps') return [...out, blockWords(db, who, w, { why: 'person', who: c.you.who }, c)].join('\n')

  const stage = stageOf(b, c.stageId)
  if (!stage || stage.done) return [...out, blockWords(db, who, w, { why: 'done' }, c)].join('\n')

  const { ready, waiting } = split(w, cardBefore(w, c, destination(w, c, who.id, sight.rules)), who.id)
  const codes = (steps: FlowStep[]): string => steps.map((s) => `"${stepRef(s)}"`).join(', ')
  const say = (id: string, values: Record<string, string | number> = {}): void => void out.push(`- ${L(id, { ...values })}`)

  const planned = inPlan(b, c, who.id)
  if (planned && c.ready?.allowed.length) say('core.flow.words.readyWins')
  if (ready.length) say(planned ? 'core.flow.words.doAllFocus' : 'core.flow.words.doAll', { n: ready.length })
  else if (waiting.length) say('core.flow.words.allYoursWait')
  else if (!stepsOf(w, c.id).length) say('core.flow.words.noChecklist')
  else say('core.flow.words.noneOfYours')

  const onlyWaits = !ready.length && waiting.length > 0
  // A step that needs an ok stays open after it is marked, so the card can't move in this turn.
  const asksOk = ready.some((s) => s.ok)
  if (ready.length) say('core.flow.words.markSteps', { card, steps: codes(ready) })
  else say('core.flow.words.sayProgress', { card })
  if (asksOk) say('core.flow.words.okSteps', { who: nameOf(db, who, c.askedBy) })
  if (!onlyWaits) say(planned ? 'core.flow.words.ifBlockedFocus' : 'core.flow.words.ifBlocked', { card, now: clockWords(w.at) })
  say('core.flow.words.ifNeedsPerson')
  say(planned ? 'core.flow.words.otherThingsFocus' : 'core.flow.words.otherThings', { card })

  out.push(...moveLines(db, who, w, c))
  say('core.flow.words.beforeEnding')
  return out.join('\n')
}

// The agent's steps it can do in this session, down to where it takes the card.
export function readySteps(db: Db, who: Actor, w: FlowWorld, c: FlowCard): FlowStep[] {
  return split(w, cardBefore(w, c, destination(w, c, who.id, sightOf(db, who, w).rules)), who.id).ready
}

// When and how to move the card, as it stands now: at the end of the start message, and again when steps are done.
export function moveLines(db: Db, who: Actor, w: FlowWorld, c: FlowCard): string[] {
  const sight = sightOf(db, who, w)
  const b = w.board
  const stage = stageOf(b, c.stageId)
  if (!stage || stage.done || c.suggestedBy || (c.you && c.you.for !== 'steps')) return []
  const card = cardRef(c)
  const from = stageIndex(b, c.stageId)
  const to = destination(w, c, who.id, sight.rules)
  const reach = cardBefore(w, c, to)
  const { ready, waiting: allWaiting, others } = split(w, reach, who.id)
  const next = b.stages[to]
  // Finishing the card closes these: they don't hold it.
  const released = next?.done ? [...allWaiting, ...others].filter(endsWithRelease) : []
  const waiting = allWaiting.filter((s) => !released.includes(s))
  const lead = leadOf(w, c)
  const asksOk = ready.some((s) => s.ok)
  const out: string[] = []
  const say = (id: string, values: Record<string, string | number> = {}): void => void out.push(`- ${L(id, { ...values })}`)
  // Steps of others that have to be done before the card goes on.
  const holding = openHere(w, reach).filter((s) => others.some((o) => o.id === s.id) && !released.some((r) => r.id === s.id))
  const refs = (steps: FlowStep[]): string => steps.map((s) => `[${stepRef(s)}]`).join(' ')
  const fields = sight.rules ? [...new Set(b.stages.slice(from, to).flatMap((s) => missingFields(b, c, s)))].map((id) => one(b.fields.find((f) => f.id === id)!.name, 60)) : []
  const fill = (): void => void (fields.length && say('core.flow.words.fillFields', { card, fields: fields.join(', '), values: fields.map((f) => `"${f}": "…"`).join(', ') }))
  const after = (): void => {
    if (stage.ok) say('core.flow.words.moveAsksOk', { who: nameOf(db, who, c.askedBy) })
    else if (next?.hold && isFull(w, next)) say('core.flow.words.nextIsFull')
    if (next?.done) say('core.flow.words.nextIsDone')
    if (released.length) say('core.flow.words.endsWithRelease', { steps: refs(released) })
  }
  // Named for a step in a stage of others: its part is the step, the card is theirs to move.
  if (!worksIn(stage, who.id) && roleOn(b, { id: who.id, agent: true }) !== 'admin') say('core.flow.words.dontMoveStage')
  else if (stage.other) {
    // Sending back is always open to the one who checks; only passing it on waits for the open steps.
    say('core.flow.words.checkFailed', { card })
    const open = [...holding, ...waiting]
    if (open.length) say('core.flow.words.checkHeld', { steps: refs(open) })
    else if (!asksOk && next) {
      fill()
      say('core.flow.words.checkPassed', { card })
      after()
    }
  } else if (holding.length) say('core.flow.words.dontMoveOthers', { steps: refs(holding) })
  else if (lead && lead !== who.id) say('core.flow.words.dontMoveNotLead')
  else if (waiting.length) say('core.flow.words.dontMoveWaiting')
  else if (!asksOk && next) {
    fill()
    if (to === from + 1) say('core.flow.words.moveNext', { card })
    else say('core.flow.words.moveFurther', { card, stage: one(next.name, 60) })
    after()
  }
  return out
}

// Sent back, by a check or by the person who had to say ok, and not passed on since. Its own lead taking it to another
// stage and back, as to the one for stopped cards, changes nothing of that.
function cameBack(db: Db, w: FlowWorld, c: FlowCard, agentId: string): boolean {
  if (leadOf(w, c) !== agentId) return false
  const moves = standing(db.flow.events({ cardId: c.id })).filter((e) => ['moved', 'sent_back', 'ok_given', 'ok_refused'].includes(e.what))
  const own = (what: string): boolean => moves.at(-1)?.what === what && moves.at(-1)?.by === agentId
  while (own('sent_back')) {
    moves.pop()
    if (own('moved')) moves.pop()
  }
  const last = moves.at(-1)
  return last?.what === 'sent_back' || last?.what === 'ok_refused'
}

// The one message a session on a card starts with. `again`: a session that already had it and goes on.
export function startText(db: Db, who: Actor, w: FlowWorld, c: FlowCard, opts: { again?: boolean; docs?: Docs } = {}): string {
  const sight = sightOf(db, who, w)
  if (!sight.card(c)) return cardBrief(db, who, w, c)
  // With no session still open there is nothing it can be counted on to remember: it gets the whole brief.
  const work = opts.again ? sessionOf(w, c.id, who.id) : undefined
  const since = work ? (work.said?.at ?? work.startedAt) : undefined
  const stage = stageOf(w.board, c.stageId)
  const passing = stage ? w.board.stages.slice(stageIndex(w.board, stage.id) + 1, destination(w, c, who.id, sight.rules)) : []
  const rulesNew = !work || (work.version ?? 0) < w.board.version
  return [
    L(opts.again ? 'core.flow.words.startAgain' : 'core.flow.words.start', { card: cardRef(c) }),
    !sight.board && !sight.rules ? L('core.flow.words.hiddenFromReaders') : '',
    cardBrief(db, who, w, c, { docs: opts.docs, since }),
    cameBack(db, w, c, who.id) ? L('core.flow.words.cameBack') : '',
    stage ? stageRules(db, who, w, stage) : '',
    ...passing.map((s) => stageRules(db, who, w, s, true)),
    rulesNew ? boardRules(db, who, w) : '',
    howToFinish(db, who, w, c)
  ]
    .filter(Boolean)
    .join('\n\n')
}
