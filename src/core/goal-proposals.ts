// Goals and epics from a conversation with the Tuca: `ver_objetivos` reads where the person's goals stand,
// `propor_objetivo` and `propor_epico` leave a card the person applies (never by itself). The rules are the
// board's own (src/core/goals.ts): a card only carries what to save, and how to take it back.
import { randomUUID } from 'node:crypto'
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { forecast, goalAlerts, MAX_EPIC_TEXT, MAX_EPIC_TITLE, MAX_GOAL_TITLE, progressOf, tasksOfEpic, tasksOfGoal, type Epic, type Goal, type GoalAlert, type Guard, type Measure, type Reading } from '../shared/goals'
import { MAX_TASK_NOTES, type Agent, type EpicChange, type EpicCard as EpicProposal, type GoalChange, type GoalCard as GoalProposal, type Schedule, type Task } from '../shared/types'
import { likeCard, putOnCard } from './board-card-tools'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { focusGoal, listGoals, removeEpic, removeGoal, saveEpic, saveGoal, type GoalDeps } from './goals'
import { cleanSchedule, cleanTaskText, cleanTaskTitle, topPosition } from './task-tools'

export const MAX_FIRST_TASKS = 12

const reason = () => ({ motivo: { type: 'string', description: L('core.goalProposals.whyInOneSentenceItShowsOn') } })

export const VER_OBJETIVOS: ToolDef = {
  name: 'ver_objetivos',
  get description() {
    return L('core.goalProposals.readsTheBoardsGoalsAndEpics')
  },
  inputSchema: { type: 'object' as const, properties: {} }
}

export const PROPOR_OBJETIVO: ToolDef = {
  name: 'propor_objetivo',
  get description() {
    return L('core.goalProposals.proposesANewGoalOnTheBoard')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        objetivo: { type: 'string', description: L('core.goalProposals.toChangeTheTitleOfTheGoal') },
        titulo: { type: 'string', description: L('core.goalProposals.whatThePersonWantsToReach') },
        como: { type: 'string', enum: ['epicos', 'numero', 'condicao'], description: L('core.goalProposals.howWeKnowItGotThereEpicos') },
        medida: { type: 'string', description: L('core.goalProposals.numberOrTheConditionInThe') },
        unidade: { type: 'string' },
        comeca_em: { type: 'number', description: L('core.goalProposals.todaysNumber') },
        meta: { type: 'number' },
        quem_mede: { type: 'string', description: L('core.goalProposals.handleOfTheAgentThatMeasures') },
        dias: { type: 'array', items: { type: 'number' }, description: L('core.goalProposals.daysTheAgentMeasures0Sunday') },
        hora: { type: 'string', description: L('core.goalProposals.hhMmDefault0900') },
        protecao: {
          type: ['object', 'null'],
          description: L('core.goalProposals.whatMustNotGetWorseMeanwhile'),
          properties: { o_que: { type: 'string' }, limite: { type: 'number' }, direcao: { type: 'string', enum: ['abaixo', 'acima'], description: L('core.goalProposals.itHasToStayBelowOrAboveThe') } }
        },
        estado: { type: 'string', enum: ['ativo', 'arquivado'] },
        em_foco: { type: 'boolean', description: L('core.goalProposals.makesItTheGoalInFocus') },
        ...reason()
      }
    }
  }
}

export const PROPOR_EPICO: ToolDef = {
  name: 'propor_epico',
  get description() {
    return L('core.goalProposals.proposesANewEpicInAGoalWith')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        epico: { type: 'string', description: L('core.goalProposals.toChangeTheTitleOfTheEpic') },
        objetivo: { type: 'string', description: L('core.goalProposals.titleOfItsGoalItMayBeOne') },
        titulo: { type: 'string' },
        porque: { type: 'string', description: L('core.goalProposals.whyThisEpicExists') },
        pronto_quando: { type: 'string', description: L('core.goalProposals.whatHasToBeTrueForItToBe') },
        fica_de_fora: { type: 'string', description: L('core.goalProposals.whatIsNotPartOfIt') },
        responsavel: { type: 'string', description: L('core.goalProposals.handleOfTheAgentInCharge') },
        aposta: { type: ['number', 'null'], description: L('core.goalProposals.howMuchThisEpicShouldMove') },
        estado: { type: 'string', enum: ['aberto', 'concluido'] },
        tarefas: {
          type: 'array',
          description: L('core.goalProposals.tasksToMakeWithItUpToMaxfirsttasks', { maxFirstTasks: MAX_FIRST_TASKS }),
          items: { type: 'object', properties: { titulo: { type: 'string' }, para: { type: 'string', description: L('core.goalProposals.handleOfWhoDoesItDefault') }, notas: { type: 'string' } }, required: ['titulo'] }
        },
        ...reason()
      }
    }
  }
}

export const GOAL_PROPOSAL_TOOLS = (): ToolDef[] => [PROPOR_OBJETIVO, PROPOR_EPICO]
export const GOAL_PROPOSAL_TOOL_NAMES = [VER_OBJETIVOS.name, PROPOR_OBJETIVO.name, PROPOR_EPICO.name]

export const same = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
const str = (v: unknown, max: number): string => cleanTaskText(v, max).replace(/\s+/g, ' ')
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const quoted = (titles: string[]): string => titles.map((t) => `"${t}"`).join(', ') || L('core.goalProposals.none')
const num = (n: number): string => String(Math.round(n * 100) / 100)

// ---------- reading ----------

const ALERT: Record<GoalAlert, () => string> = {
  'work-ending': () => L('core.goalProposals.workIsRunningOutBeforeThe'),
  'reached-early': () => L('core.goalProposals.targetCameBeforeTheWork'),
  'guard-worse': () => L('core.goalProposals.guardGotWorse')
}

function standingWords(g: Goal, tasks: Task[], readings: Reading[]): string {
  const m = g.measure
  if (m.how === 'work') {
    const p = progressOf(tasks)
    return p.total ? L('core.goalProposals.acceptedOfTotalTasksAccepted', { accepted: p.accepted, total: p.total }) : L('core.goalProposals.noTasksYet')
  }
  const last = readings.at(-1)
  const unit = m.unit ? ` ${m.unit}` : ''
  if (m.how === 'check') return `${m.label ?? ''}: ${!last ? L('core.goalProposals.notCheckedYet') : last.value === 1 ? L('core.goalProposals.itHolds') : L('core.goalProposals.notYet')}`
  const at = forecast(readings.map((r) => ({ at: r.at, value: r.value })), m.target ?? 0)
  const when = at && at > Date.now() ? L('core.goalProposals.atThisPaceItGetsThereOn', { toLocaleDateString: new Date(at).toLocaleDateString('pt-BR'), toLocaleDateString2: new Date(at).toLocaleDateString('en-US') }) : ''
  return `${m.label ?? ''}: ${last ? `${num(last.value)}${unit}` : L('core.goalProposals.noReading')} (${L('core.goalProposals.startedAt')} ${m.start !== undefined ? num(m.start) : '?'}, ${L('core.goalProposals.target')} ${m.target !== undefined ? num(m.target) : '?'}${unit}${when})`
}

// What `ver_objetivos` answers: the goals in the board's order (the first is the one in focus), what waits
// on the person and the warnings first in each.
export function goalsReport(db: Db, owner: string): string {
  const { goals, epics, readings } = listGoals(db, owner)
  if (!goals.length) return L('core.goalProposals.thisPersonHasNoGoalOnThe')
  const tasks = db.tasks(owner)
  const agent = (id: string | undefined): string => (id ? `@${db.agent(id)?.handle ?? '?'}` : '')
  const out: string[] = []
  const active = goals.filter((g) => g.state === 'active')
  active.forEach((g, i) => {
    const mine = epics.filter((e) => e.goalId === g.id)
    const own = tasksOfGoal(tasks, mine, g.id)
    const read = readings.filter((r) => r.goalId === g.id).sort((a, b) => a.at - b.at)
    const waiting = own.filter((t) => t.state === 'review' && t.reviewStage === 'person')
    out.push(`## ${g.title}${i === 0 ? L('core.goalProposals.inFocus') : ''}`)
    if (waiting.length) out.push(L('core.goalProposals.waitsOnThePersonApproveQuoted', { quoted: quoted(waiting.map((t) => t.title)) }))
    for (const a of goalAlerts(g, mine, own, read)) out.push(L('core.goalProposals.warningValue', { value: ALERT[a]() }))
    out.push(`${L('core.goalProposals.whereItStands')}: ${standingWords(g, own, read)}.`)
    if (g.measure.how !== 'work') out.push(`${L('core.goalProposals.whoMeasures')}: ${g.measure.source === 'feed' ? L('core.goalProposals.source') : g.measure.agentId ? agent(g.measure.agentId) : L('core.goalProposals.person')}.`)
    if (g.guard) {
      const now = [...read].reverse().find((r) => r.guardValue !== undefined)?.guardValue
      out.push(`${L('core.goalProposals.withoutLettingItGetWorse')}: ${g.guard.label} ${g.guard.direction === 'below' ? L('core.goalProposals.below') : L('core.goalProposals.above')} ${num(g.guard.limit)}${now !== undefined ? L('core.goalProposals.todayNum', { num: num(now) }) : ''}.`)
    }
    if (!mine.length) out.push(L('core.goalProposals.noEpicsYet'))
    for (const e of mine) {
      const p = progressOf(tasksOfEpic(tasks, e.id))
      const bits = [e.state === 'done' ? L('core.goalProposals.done') : p.total ? L('core.goalProposals.acceptedOfTotalAccepted', { accepted: p.accepted, total: p.total }) : L('core.goalProposals.noTasks'), e.agentId ? agent(e.agentId) : '', e.bet !== undefined ? L('core.goalProposals.betNum', { num: num(e.bet) }) : '', !e.why ? L('core.goalProposals.noWhy') : '', !e.doneWhen ? L('core.goalProposals.noDoneWhen') : '']
      out.push(`- ${L('core.goalProposals.epic')} "${e.title}": ${bits.filter(Boolean).join(', ')}`)
    }
    out.push('')
  })
  const rest = goals.filter((g) => g.state !== 'active')
  if (rest.length) out.push(`${L('core.goalProposals.others')}: ${rest.map((g) => `"${g.title}" (${g.state === 'reached' ? L('core.goalProposals.reached') : L('core.goalProposals.archived')})`).join(', ')}.`)
  return out.join('\n').trim()
}

// ---------- proposing ----------

export interface GoalProposalCtx {
  db: Db
  owner: string // the person the Tuca works for
  agents: Agent[] // the team agents that person sees, not archived
}

type Made = { proposal?: GoalProposal | EpicProposal; error?: string }

// An agent by @handle or name. "ninguem": null (take it off). Nothing said: undefined.
function agentArg(ctx: GoalProposalCtx, raw: unknown): { id?: string | null; error?: string } {
  const wanted = typeof raw === 'string' ? raw.trim().replace(/^@/, '').toLowerCase() : ''
  if (!wanted) return {}
  if (wanted === 'ninguem' || wanted === 'ninguém' || wanted === 'nobody') return { id: null }
  const a = ctx.agents.find((x) => x.handle.toLowerCase() === wanted || x.name.trim().toLowerCase() === wanted)
  return a ? { id: a.id } : { error: L('core.goalProposals.iCouldntFindWantedOnTheTeam', { wanted, agents: ctx.agents.map((x) => `@${x.handle}`).join(', '), hasAgents: !!ctx.agents.map((x) => `@${x.handle}`).join(', ') }) }
}

function scheduleArg(args: Record<string, unknown>, prev: Schedule | undefined): Schedule | { error: string } {
  if (prev && args['dias'] === undefined && args['hora'] === undefined) return prev // nothing said about when: as it is
  const days = Array.isArray(args['dias']) ? [...new Set((args['dias'] as unknown[]).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : (prev?.days ?? [0, 1, 2, 3, 4, 5, 6])
  const time = (typeof args['hora'] === 'string' && args['hora'].trim() ? args['hora'].trim() : (prev?.time ?? '09:00')).padStart(5, '0')
  try {
    return cleanSchedule({ days: days.length ? days : [0, 1, 2, 3, 4, 5, 6], time })
  } catch (e) {
    return { error: e instanceof Error ? e.message : L('core.goalProposals.timeIsNotValid') }
  }
}

const HOW: Record<string, Measure['how']> = { epicos: 'work', numero: 'number', condicao: 'check' }

function goalFrom(args: Record<string, unknown>, ctx: GoalProposalCtx): Made {
  const mine = ctx.db.goals(ctx.owner)
  const wanted = str(args['objetivo'], MAX_GOAL_TITLE)
  const prev = wanted ? mine.find((g) => same(g.title) === same(wanted)) : undefined
  if (wanted && !prev) return { error: L('core.goalProposals.iCouldntFindTheGoalWanted', { wanted, quoted: quoted(mine.map((g) => g.title)) }) }
  const title = str(args['titulo'], MAX_GOAL_TITLE)
  if (!prev && !title) return { error: L('core.goalProposals.goalTitleTituloIsMissing') }
  if (!prev && mine.some((g) => g.state !== 'archived' && same(g.title) === same(title))) return { error: L('core.goalProposals.goalTitleAlreadyExistsTo', { title }) }

  // What measures it: as it is, with what was said on top.
  const touches = ['como', 'medida', 'unidade', 'comeca_em', 'meta', 'quem_mede', 'dias', 'hora'].some((k) => args[k] !== undefined)
  let measure: Measure | undefined
  if (!prev || touches) {
    const was = prev?.measure
    // Not said: as it is, unless a number or a condition is now given for a goal that had neither.
    const given = finite(args['meta']) ? 'number' : str(args['medida'], 200) ? 'check' : undefined
    const how = typeof args['como'] === 'string' ? HOW[args['como']] : was && was.how !== 'work' ? was.how : (given ?? was?.how ?? 'work')
    if (!how) return { error: L('core.goalProposals.comoGoesAsEpicosNumeroOr') }
    if (how === 'work') measure = { how }
    else {
      const label = args['medida'] !== undefined ? str(args['medida'], 200) : was?.label
      if (!label) return { error: how === 'number' ? L('core.goalProposals.sayWhichNumberToFollowMedida') : L('core.goalProposals.sayWhichConditionHasToHold') }
      const target = finite(args['meta']) ? args['meta'] : was?.target
      if (how === 'number' && !finite(target)) return { error: L('core.goalProposals.sayTheTargetTheNumberToReach') }
      const start = finite(args['comeca_em']) ? args['comeca_em'] : was?.start
      const unit = args['unidade'] !== undefined ? str(args['unidade'], 40) : was?.unit
      const who = agentArg(ctx, args['quem_mede'])
      if (who.error) return { error: who.error }
      const agentId = who.id === undefined ? was?.agentId : (who.id ?? undefined)
      const schedule = agentId ? scheduleArg(args, was?.schedule) : undefined
      if (schedule && 'error' in schedule) return { error: schedule.error }
      measure = { how, label, ...(how === 'number' && unit ? { unit } : {}), ...(how === 'number' && finite(start) ? { start } : {}), ...(how === 'number' ? { target: target as number } : {}), ...(agentId ? { agentId, schedule: schedule as Schedule } : {}) }
    }
  }

  let guard: Guard | null | undefined
  const g = args['protecao']
  if (g === null) guard = null
  else if (g && typeof g === 'object') {
    const o = g as Record<string, unknown>
    const label = str(o['o_que'], 200)
    if (!label || !finite(o['limite'])) return { error: L('core.goalProposals.guardNeedsOQueAndLimiteA') }
    guard = { label, limit: o['limite'], direction: o['direcao'] === 'acima' ? 'above' : 'below' }
  }
  const how = measure?.how ?? prev?.measure.how
  if (guard && how === 'work') return { error: L('core.goalProposals.goalMeasuredByItsEpicsTakes') }
  const state = args['estado'] === 'arquivado' ? 'archived' : args['estado'] === 'ativo' ? 'active' : undefined

  const goal: GoalChange = { ...(title && title !== prev?.title ? { title } : {}), ...(measure ? { measure } : {}), ...(guard !== undefined ? { guard } : {}), ...(state && state !== prev?.state ? { state } : {}) }
  const focus = args['em_foco'] === true && mine[0]?.id !== prev?.id
  if (prev && !Object.keys(goal).length && !focus) return { error: L('core.goalProposals.nothingChangesInThatGoal') }
  const why = str(args['motivo'], 300)
  return { proposal: { kind: 'goal', for: ctx.owner, ...(prev ? { goalId: prev.id, was: prev.title, before: beforeGoal(prev, goal) } : {}), goal, ...(focus ? { focus: true } : {}), ...(why ? { reason: why } : {}) } as GoalProposal }
}

const beforeGoal = (g: Goal, change: GoalChange): GoalChange => {
  const { routineId: _r, ...measure } = g.measure
  return { ...(change.title !== undefined ? { title: g.title } : {}), ...(change.measure !== undefined ? { measure } : {}), ...(change.guard !== undefined ? { guard: g.guard ?? null } : {}), ...(change.state !== undefined ? { state: g.state === 'archived' ? ('archived' as const) : ('active' as const) } : {}) }
}
const beforeEpic = (e: Epic, change: EpicChange): EpicChange => ({
  ...(change.title !== undefined ? { title: e.title } : {}),
  ...(change.why !== undefined ? { why: e.why ?? '' } : {}),
  ...(change.doneWhen !== undefined ? { doneWhen: e.doneWhen ?? '' } : {}),
  ...(change.outOfScope !== undefined ? { outOfScope: e.outOfScope ?? '' } : {}),
  ...(change.agentId !== undefined ? { agentId: e.agentId ?? null } : {}),
  ...(change.bet !== undefined ? { bet: e.bet ?? null } : {}),
  ...(change.state !== undefined ? { state: e.state } : {})
})

// `pendingGoals`: titles of goals proposed earlier in the same reply, not applied yet.
function epicFrom(args: Record<string, unknown>, ctx: GoalProposalCtx, pendingGoals: string[]): Made {
  const epics = ctx.db.epics(ctx.owner)
  const goals = ctx.db.goals(ctx.owner).filter((g) => g.state !== 'archived')
  const wanted = str(args['epico'], MAX_EPIC_TITLE)
  const prev = wanted ? epics.find((e) => same(e.title) === same(wanted)) : undefined
  if (wanted && !prev) return { error: L('core.goalProposals.iCouldntFindTheEpicWanted', { wanted, quoted: quoted(epics.map((e) => e.title)) }) }
  const title = str(args['titulo'], MAX_EPIC_TITLE)
  if (!prev && !title) return { error: L('core.goalProposals.epicTitleTituloIsMissing') }

  const goalWanted = str(args['objetivo'], MAX_GOAL_TITLE)
  const known = goalWanted ? (goals.find((g) => same(g.title) === same(goalWanted))?.title ?? pendingGoals.find((t) => same(t) === same(goalWanted))) : undefined
  if (!prev && !goalWanted) return { error: L('core.goalProposals.sayWhichGoalTheEpicBelongs', { quoted: quoted(goals.map((g) => g.title)) }) }
  if (goalWanted && !known) return { error: L('core.goalProposals.iCouldntFindTheGoalGoalwanted', { goalWanted, quoted: quoted([...goals.map((g) => g.title), ...pendingGoals]) }) }
  const goalTitle = known ?? ctx.db.goal(prev!.goalId)?.title ?? ''
  if (!prev && epics.some((e) => e.state === 'open' && same(e.title) === same(title))) return { error: L('core.goalProposals.epicTitleAlreadyExistsTo', { title }) }

  const who = agentArg(ctx, args['responsavel'])
  if (who.error) return { error: who.error }
  if (args['aposta'] !== undefined && args['aposta'] !== null && !finite(args['aposta'])) return { error: L('core.goalProposals.betHasToBeANumber') }
  const said = (k: string): string | undefined => (args[k] === undefined ? undefined : cleanTaskText(args[k], MAX_EPIC_TEXT))
  const state = args['estado'] === 'concluido' ? 'done' : args['estado'] === 'aberto' ? 'open' : undefined
  const fields: EpicChange = { ...(title ? { title } : {}), why: said('porque'), doneWhen: said('pronto_quando'), outOfScope: said('fica_de_fora'), ...(who.id !== undefined ? { agentId: who.id } : {}), ...(args['aposta'] !== undefined ? { bet: args['aposta'] as number | null } : {}), ...(state ? { state } : {}) }
  // Only what was said, and on a change only what differs.
  const was = prev ? beforeEpic(prev, { title: '', why: '', doneWhen: '', outOfScope: '', agentId: null, bet: null, state: 'open' }) : undefined
  const epic = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== undefined && (!was || was[k as keyof EpicChange] !== v))) as EpicChange

  const tasks: NonNullable<EpicProposal['tasks']> = []
  for (const raw of Array.isArray(args['tarefas']) ? (args['tarefas'] as unknown[]).slice(0, MAX_FIRST_TASKS) : []) {
    const o = (raw && typeof raw === 'object' ? raw : { titulo: raw }) as Record<string, unknown>
    const t = cleanTaskTitle(o['titulo'])
    if (!t) continue
    const doer = agentArg(ctx, o['para'])
    if (doer.error) return { error: doer.error }
    const notes = cleanTaskText(o['notas'], MAX_TASK_NOTES)
    if (!tasks.some((x) => same(x.title) === same(t))) tasks.push({ title: t, ...(doer.id ? { agentId: doer.id } : {}), ...(notes ? { notes } : {}) })
  }
  const moves = !!prev && !!known && same(known) !== same(ctx.db.goal(prev.goalId)?.title ?? '')
  if (prev && !Object.keys(epic).length && !tasks.length && !moves) return { error: L('core.goalProposals.nothingChangesInThatEpic') }
  const why = str(args['motivo'], 300)
  return { proposal: { kind: 'epic', for: ctx.owner, ...(prev ? { epicId: prev.id, was: prev.title, before: beforeEpic(prev, epic) } : {}), ...(moves ? { from: { id: prev!.goalId, title: ctx.db.goal(prev!.goalId)?.title ?? '' } } : {}), goalTitle, epic, ...(tasks.length ? { tasks } : {}), ...(why ? { reason: why } : {}) } as EpicProposal }
}

export function goalProposalFrom(tool: string, args: Record<string, unknown>, ctx: GoalProposalCtx, pendingGoals: string[] = []): Made {
  // `gravar_epico` (src/core/goal-manage.ts) builds the same thing, applied at once; named by string to avoid a cycle.
  return tool === PROPOR_EPICO.name || tool === 'gravar_epico' ? epicFrom(args, ctx, pendingGoals) : goalFrom(args, ctx)
}

// ---------- applying and taking back ----------

const notYours = (db: Db, p: GoalProposal | EpicProposal): UserError => new UserError(L('core.goalProposals.thisCardIsSomeoneElsesOnly', { name: db.person(p.for)?.name, hasName: db.person(p.for)?.name != null }))

// What applying it leaves on the card: what it made or changed, and what it was like right before.
export type GoalApplied = { id: string; patch: { before?: GoalChange | EpicChange; taskIds?: string[] } }

export function applyGoalProposal(deps: GoalDeps, p: GoalProposal | EpicProposal, personId: string): GoalApplied {
  const { db, emit } = deps
  if (p.for !== personId) throw notYours(db, p)
  if (p.kind === 'goal') {
    const prev = p.goalId ? db.goal(p.goalId) : undefined
    if (p.goalId && (!prev || prev.owner !== personId)) throw new UserError(L('core.goalProposals.thatGoalNoLongerExists'))
    const measure = p.goal.measure ?? prev?.measure
    if (!measure) throw new UserError(L('core.goalProposals.howWeWillKnowWeGotThereIs'))
    const before = prev ? beforeGoal(prev, p.goal) : undefined
    const saved = saveGoal(deps, { ...(prev ? { id: prev.id } : {}), title: p.goal.title ?? prev?.title ?? '', measure, ...(p.goal.guard !== undefined ? { guard: p.goal.guard } : {}), ...(p.goal.state ? { state: p.goal.state } : {}) }, personId)
    if (p.focus) focusGoal(deps, saved.id, personId)
    return { id: saved.id, patch: before ? { before } : {} }
  }
  const prev = p.epicId ? db.epic(p.epicId) : undefined
  if (p.epicId && (!prev || prev.owner !== personId)) throw new UserError(L('core.goalProposals.thatEpicNoLongerExists'))
  const goal = db.goals(personId).find((g) => g.state !== 'archived' && same(g.title) === same(p.goalTitle)) ?? (prev ? db.goal(prev.goalId) : undefined)
  // A project with no goal stays without one unless the card names a goal.
  if (!goal && !(prev && !prev.goalId && !p.goalTitle)) throw new UserError(L('core.goalProposals.goalGoaltitleDoesntExist', { goalTitle: p.goalTitle }))
  const before = prev ? beforeEpic(prev, p.epic) : undefined
  const saved = saveEpic(deps, { ...(prev ? { id: prev.id } : {}), goalId: goal?.id ?? '', ...p.epic, title: p.epic.title ?? prev?.title ?? '' }, personId)
  const taskIds: string[] = []
  const onCards = new Map<string, string[]>() // an open card about the same, of this project or of none, takes the task
  // Each goes on top of the list: the last one first, so they read in the order proposed.
  for (const t of [...(p.tasks ?? [])].reverse()) {
    const mine = db.tasks(personId)
    if (mine.some((x) => x.epicId === saved.id && x.state !== 'done' && same(x.title) === same(t.title))) continue
    const doer = t.agentId ?? saved.agentId
    const task: Task = { id: randomUUID(), owner: personId, title: t.title, position: topPosition(mine), createdAt: Date.now(), epicId: saved.id, ...(doer && db.agent(doer) && !db.agent(doer)!.archived ? { agentId: doer } : {}), ...(t.notes ? { notes: t.notes } : {}) }
    const like = likeCard(db, personId, t.title)
    db.saveTask(task)
    taskIds.push(task.id)
    if (like && (!like.epicId || like.epicId === saved.id)) onCards.set(like.id, [task.id, ...(onCards.get(like.id) ?? [])])
  }
  for (const [cardId, ids] of onCards) putOnCard(db, ids, cardId, personId)
  if (taskIds.length) {
    emit({ type: 'tasks', for: personId })
    emit({ type: 'goals', for: personId })
  }
  return { id: saved.id, patch: { ...(before ? { before } : {}), ...(taskIds.length ? { taskIds } : {}) } }
}

export const started = (t: Task): boolean => !!t.workMessageId || (!!t.state && t.state !== 'todo')

// Whether it can be taken back as things stand: refused, saying why, when work already hangs from it.
export function checkGoalUndo(db: Db, p: GoalProposal | EpicProposal, personId: string): void {
  if (p.for !== personId) throw notYours(db, p)
  if (!p.appliedId) return
  if (p.kind === 'goal' && !p.goalId && db.epics(personId).some((e) => e.goalId === p.appliedId)) throw new UserError(L('core.goalProposals.thisGoalAlreadyHasEpicsUndo'))
  if (p.kind === 'goal' && !p.goalId && db.readingsOf(p.appliedId).length) throw new UserError(L('core.goalProposals.thisGoalAlreadyHasReadings'))
  if (p.kind === 'epic' && !p.epicId) {
    const kept = db.tasks(personId).filter((t) => t.epicId === p.appliedId && (started(t) || !(p.taskIds ?? []).includes(t.id)))
    if (kept.length) throw new UserError(L('core.goalProposals.thisEpicAlreadyHasWorkQuoted', { quoted: quoted(kept.slice(0, 3).map((t) => t.title)) }))
  }
}

// …and taking it back, once checked: what it made goes, what it changed is as it was.
export function undoGoalProposal(deps: GoalDeps, p: GoalProposal | EpicProposal, personId: string): void {
  const { db, emit } = deps
  if (!p.appliedId) return
  if (p.kind === 'goal') {
    const g = db.goal(p.appliedId)
    if (!g) return
    if (!p.goalId) return removeGoal(deps, g.id, personId)
    const b = p.before ?? {}
    saveGoal(deps, { id: g.id, title: b.title ?? g.title, measure: b.measure ?? g.measure, ...(b.guard !== undefined ? { guard: b.guard } : {}), ...(b.state ? { state: b.state } : {}) }, personId)
    return
  }
  const e = db.epic(p.appliedId)
  if (!e) return
  // The tasks it made that nobody started go with it; on a change, the epic stays.
  for (const id of p.taskIds ?? []) {
    const t = db.task(id)
    if (t && t.owner === personId && !started(t)) db.removeTask(id)
  }
  if (p.taskIds?.length) emit({ type: 'tasks', for: personId })
  if (!p.epicId) return removeEpic(deps, e.id, personId)
  saveEpic(deps, { id: e.id, goalId: p.from && (!p.from.id || db.goal(p.from.id)) ? p.from.id : e.goalId, title: e.title, ...(p.before ?? {}) }, personId)
}
