// A task's delivery seen from the agents' side: `entregar_tarefa` (the agent that works on a board task, an epic's or one it started, hands
// it in) and `revisar_entrega` (the reviewer agent answers the automatic review request). Same shape as task-tools.ts.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import type { Agent, Artifact, Task } from '../shared/types'
import { handInAll, reviewVerdicts, MAX_DELIVERY_TEXT, type DeliveryDeps, type HandInFile, type Verdict } from './delivery'
import { findTask, taskRef } from './board-sight'
import type { ToolDef } from './gateway'
import { cleanTaskText } from './task-tools'

export const ENTREGAR_TAREFA: ToolDef = {
  name: 'entregar_tarefa',
  get description() {
    return L('core.deliveryTools.handsInTheWorkOfABoardTask')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('core.deliveryTools.optionalTheTaskReference') },
        resultado: { type: 'string', maxLength: MAX_DELIVERY_TEXT, description: L('core.deliveryTools.whatGotDoneInAFewLinesIt') },
        itens: {
          type: 'array',
          description: L('core.batch.handInSeveral'),
          items: { type: 'object', properties: { tarefa: { type: 'string' }, resultado: { type: 'string', maxLength: MAX_DELIVERY_TEXT } }, required: ['tarefa', 'resultado'] }
        },
        arquivo: {
          type: 'object',
          description: L('core.deliveryTools.optionalAFileThatIsPartOf'),
          properties: {
            nome: { type: 'string', description: L('core.deliveryTools.fileName') },
            conteudo: { type: 'string', description: L('core.deliveryTools.wholeContentOfTheFile') },
            tipo: { type: 'string', enum: ['html', 'markdown'] }
          },
          required: ['nome', 'conteudo', 'tipo']
        }
      }
    }
  }
}

export const REVISAR_ENTREGA: ToolDef = {
  name: 'revisar_entrega',
  get description() {
    return L('core.deliveryTools.answersTheAutomaticRequest')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('core.deliveryTools.taskCodeAsItCameInTheReview') },
        veredito: { type: 'string', enum: ['passou', 'ajustar', 'pessoa'] },
        nota: { type: 'string', description: L('core.deliveryTools.reasonInOneOrTwoSentences') },
        pontos: { type: 'array', items: { type: 'string' }, description: L('core.deliveryTools.optionalWhatToChangeOnePoint') },
        itens: {
          type: 'array',
          description: L('core.batch.reviewSeveral'),
          items: {
            type: 'object',
            properties: { tarefa: { type: 'string' }, veredito: { type: 'string', enum: ['passou', 'ajustar', 'pessoa'] }, nota: { type: 'string' }, pontos: { type: 'array', items: { type: 'string' } } },
            required: ['tarefa', 'veredito', 'nota']
          }
        }
      }
    }
  }
}

export const DELIVERY_TOOL_NAMES = new Set([ENTREGAR_TAREFA.name, REVISAR_ENTREGA.name])

// The code a review request carries for its task, and the verdict has to bring back.
export const reviewRef = (t: Pick<Task, 'id'>): string => t.id.replace(/-/g, '').slice(0, 8).toLowerCase()

type Outcome = { reply: string; error?: boolean; task?: Task; artifact?: Artifact }

const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : {})) : [])
const coded = (tasks: Task[]): string => tasks.map((t) => `[${reviewRef(t)}] ${t.title}`).join('; ')

// `entregar_tarefa`. `produced`: the artifacts this run made so far. `task`: the one `resolveHandIn` found, `why`: what
// it said when it found none. `among`: what `itens` may name (the agent's work in progress).
export function deliverWork(deps: DeliveryDeps, task: Task | undefined, agent: Agent, args: Record<string, unknown>, produced: string[], run: { conversationId: string; messageId: string }, why?: string, among: Task[] = []): Outcome {
  const many = rows(args['itens'])
  if (!many.length && !task) return { reply: why ?? L('core.deliveryTools.iDidNotFindTheTaskToHand'), error: true }
  const items: { task: Task; resultado: string }[] = []
  for (const row of many) {
    const found = findTask(among, row['tarefa'])
    if (!found) return { reply: L('core.batch.nothingWasHandedInUnknownCode', { code: String(row['tarefa'] ?? ''), list: coded(among) }), error: true }
    if (!items.some((i) => i.task.id === found.id)) items.push({ task: found, resultado: typeof row['resultado'] === 'string' ? row['resultado'] : '' })
  }
  if (!many.length) items.push({ task: task!, resultado: typeof args['resultado'] === 'string' ? args['resultado'] : '' })
  const file = args['arquivo']
  let arquivo: HandInFile | undefined
  if (file !== undefined && file !== null) {
    const f = file as Record<string, unknown>
    const tipo = f['tipo']
    if (typeof f['nome'] !== 'string' || !f['nome'].trim() || typeof f['conteudo'] !== 'string' || !f['conteudo'] || (tipo !== 'html' && tipo !== 'markdown')) return { reply: L('core.deliveryTools.fileNeedsNomeConteudoAnd'), error: true }
    arquivo = { nome: f['nome'].trim(), conteudo: f['conteudo'], tipo }
  }
  try {
    const out = handInAll(deps, items, agent, arquivo, produced, run)
    const said = (t: Task): string =>
      t.state === 'done'
        ? L('core.deliveryTools.handedInAndAcceptedTheTask')
        : t.reviewStage === 'agent'
          ? L('core.deliveryTools.handedInATeammateWillReview')
          : L('core.deliveryTools.handedInNowItWaitsForThe')
    const first = out.tasks[0]!
    // What is still left of the same batch, so it isn't forgotten.
    const left = first.batchId ? deps.db.tasks(first.owner).filter((t) => t.batchId === first.batchId && t.agentId === agent.id && t.state === 'doing') : []
    const reply = [
      out.tasks.length > 1 ? out.tasks.map((t) => `[${taskRef(t)}] ${said(t)}`).join('\n') : said(first),
      left.length ? L('core.batch.stillToHandIn', { list: coded(left) }) : ''
    ]
      .filter(Boolean)
      .join('\n')
    return { reply, task: first, ...(out.artifact ? { artifact: out.artifact } : {}) }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}

const VERDICTS = ['passou', 'ajustar', 'pessoa']
const codeOf = (v: unknown): string => (typeof v === 'string' ? v.replace(/[^0-9a-f]/gi, '').toLowerCase().slice(0, 8) : '')
const noteOf = (o: Record<string, unknown>): string => {
  const points = Array.isArray(o['pontos']) ? o['pontos'].map((p) => cleanTaskText(p, 300)).filter(Boolean).slice(0, 8) : []
  return [cleanTaskText(o['nota'], 1_000), ...points.map((p) => `- ${p}`)].filter(Boolean).join('\n')
}

// `revisar_entrega`. `task`: the one of the request being answered (its first, when the request is about several).
export function reviewWork(deps: DeliveryDeps, task: Task | undefined, reviewer: Agent, args: Record<string, unknown>): Outcome {
  if (!task) return { reply: L('core.deliveryTools.thereIsNoDeliveryWaiting'), error: true }
  const requestId = task.delivery?.requestId
  const asked = requestId ? deps.db.tasks(task.owner).filter((t) => t.delivery?.requestId === requestId) : [task]
  const waiting = asked.filter((t) => t.state === 'review' && t.reviewStage === 'agent' && t.reviewerAgentId === reviewer.id)
  const many = rows(args['itens'])
  const items: { task: Task; verdict: Verdict; note: string }[] = []
  for (const row of many.length ? many : [args]) {
    let target = waiting.find((t) => reviewRef(t) === codeOf(row['tarefa']))
    if (!many.length && asked.length < 2) {
      // The verdict closes the task of the request being answered. With several requests in the same conversation the
      // reviewer can have another delivery in mind: the code it passes has to be this task's, or nothing is recorded.
      const ref = reviewRef(task)
      const given = codeOf(row['tarefa'])
      if (given !== ref)
        return {
          reply: L('core.deliveryTools.nothingWasRecordedThisRequest', { title: task.title, ref, hasGiven: !!given }),
          error: true
        }
      target = task
    }
    if (!target) return { reply: L('core.batch.nothingWasRecordedUnknownCode', { code: String(row['tarefa'] ?? ''), list: coded(waiting) }), error: true }
    const verdict = row['veredito']
    if (typeof verdict !== 'string' || !VERDICTS.includes(verdict)) return { reply: L('core.deliveryTools.verdictVereditoIsPassouAjustar'), error: true }
    if (!cleanTaskText(row['nota'], 1_000)) return { reply: L('core.deliveryTools.noteNotaIsMissingSayTheReason'), error: true }
    const id = target.id
    if (!items.some((i) => i.task.id === id)) items.push({ task: target, verdict: verdict as Verdict, note: noteOf(row) })
  }
  try {
    const saved = reviewVerdicts(deps, items, reviewer)
    const said = (s: Task, verdict: Verdict): string =>
      s.state === 'done'
        ? L('core.deliveryTools.reviewRecordedItPassedAnd')
        : s.state === 'doing'
          ? L('core.deliveryTools.reviewRecordedTheTaskWent')
          : s.reviewStage === 'agent'
            ? L('core.deliveryTools.reviewRecordedItWentToName', { name: deps.db.agent(s.reviewerAgentId!)?.name ?? '' })
            : verdict === 'pessoa'
              ? L('core.deliveryTools.sentToThePersonToDecideWith', { name: deps.db.person(s.owner)?.name, hasName: deps.db.person(s.owner)?.name != null })
              : L('core.deliveryTools.reviewRecordedTheDecision')
    const rest = waiting.filter((t) => !items.some((i) => i.task.id === t.id))
    const reply = [
      saved.length > 1 ? saved.map((s, i) => `[${taskRef(s)}] ${said(s, items[i]!.verdict)}`).join('\n') : said(saved[0]!, items[0]!.verdict),
      rest.length ? L('core.batch.stillWithoutAVerdict', { list: coded(rest) }) : ''
    ]
      .filter(Boolean)
      .join('\n')
    return { reply, task: saved[0]! }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}
