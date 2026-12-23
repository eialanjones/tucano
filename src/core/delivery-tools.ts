// A task's delivery seen from the agents' side: `entregar_tarefa` (the agent that works on a board task, an epic's or one it started, hands
// it in) and `revisar_entrega` (the reviewer agent answers the automatic review request). Same shape as task-tools.ts.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import type { Agent, Artifact, Task } from '../shared/types'
import { handIn, reviewVerdict, MAX_DELIVERY_TEXT, type DeliveryDeps, type HandInFile } from './delivery'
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
      },
      required: ['resultado']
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
        pontos: { type: 'array', items: { type: 'string' }, description: L('core.deliveryTools.optionalWhatToChangeOnePoint') }
      },
      required: ['tarefa', 'veredito', 'nota']
    }
  }
}

export const DELIVERY_TOOL_NAMES = new Set([ENTREGAR_TAREFA.name, REVISAR_ENTREGA.name])

// The code a review request carries for its task, and the verdict has to bring back.
export const reviewRef = (t: Pick<Task, 'id'>): string => t.id.replace(/-/g, '').slice(0, 8).toLowerCase()

type Outcome = { reply: string; error?: boolean; task?: Task; artifact?: Artifact }

// `entregar_tarefa`. `produced`: the artifacts this run made so far.
// `why`: what `resolveHandIn` said when it found no task.
export function deliverWork(deps: DeliveryDeps, task: Task | undefined, agent: Agent, args: Record<string, unknown>, produced: string[], run: { conversationId: string; messageId: string }, why?: string): Outcome {
  if (!task) return { reply: why ?? L('core.deliveryTools.iDidNotFindTheTaskToHand'), error: true }
  const file = args['arquivo']
  let arquivo: HandInFile | undefined
  if (file !== undefined && file !== null) {
    const f = file as Record<string, unknown>
    const tipo = f['tipo']
    if (typeof f['nome'] !== 'string' || !f['nome'].trim() || typeof f['conteudo'] !== 'string' || !f['conteudo'] || (tipo !== 'html' && tipo !== 'markdown')) return { reply: L('core.deliveryTools.fileNeedsNomeConteudoAnd'), error: true }
    arquivo = { nome: f['nome'].trim(), conteudo: f['conteudo'], tipo }
  }
  try {
    const out = handIn(deps, task, agent, { resultado: typeof args['resultado'] === 'string' ? args['resultado'] : '', arquivo }, produced, run)
    const reply =
      out.task.state === 'done'
        ? L('core.deliveryTools.handedInAndAcceptedTheTask')
        : out.task.reviewStage === 'agent'
          ? L('core.deliveryTools.handedInATeammateWillReview')
          : L('core.deliveryTools.handedInNowItWaitsForThe')
    return { reply, task: out.task, ...(out.artifact ? { artifact: out.artifact } : {}) }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}

// `revisar_entrega`.
export function reviewWork(deps: DeliveryDeps, task: Task | undefined, reviewer: Agent, args: Record<string, unknown>): Outcome {
  if (!task) return { reply: L('core.deliveryTools.thereIsNoDeliveryWaiting'), error: true }
  // The verdict closes the task of the request being answered. With several requests in the same conversation the
  // reviewer can have another delivery in mind: the code it passes has to be this task's, or nothing is recorded.
  const ref = reviewRef(task)
  const given = typeof args['tarefa'] === 'string' ? args['tarefa'].replace(/[^0-9a-f]/gi, '').toLowerCase().slice(0, 8) : ''
  if (given !== ref)
    return {
      reply: L('core.deliveryTools.nothingWasRecordedThisRequest', { title: task.title, ref, hasGiven: !!given }),
      error: true
    }
  const verdict = args['veredito']
  if (verdict !== 'passou' && verdict !== 'ajustar' && verdict !== 'pessoa') return { reply: L('core.deliveryTools.verdictVereditoIsPassouAjustar'), error: true }
  const points = Array.isArray(args['pontos']) ? args['pontos'].map((p) => cleanTaskText(p, 300)).filter(Boolean).slice(0, 8) : []
  const note = [cleanTaskText(args['nota'], 1_000), ...points.map((p) => `- ${p}`)].filter(Boolean).join('\n')
  if (!cleanTaskText(args['nota'], 1_000)) return { reply: L('core.deliveryTools.noteNotaIsMissingSayTheReason'), error: true }
  try {
    const saved = reviewVerdict(deps, task, reviewer, verdict, note)
    const reply =
      saved.state === 'done'
        ? L('core.deliveryTools.reviewRecordedItPassedAnd')
        : saved.state === 'doing'
          ? L('core.deliveryTools.reviewRecordedTheTaskWent')
          : saved.reviewStage === 'agent'
            ? L('core.deliveryTools.reviewRecordedItWentToName', { name: deps.db.agent(saved.reviewerAgentId!)?.name ?? '' })
          : verdict === 'pessoa'
            ? L('core.deliveryTools.sentToThePersonToDecideWith', { name: deps.db.person(task.owner)?.name, hasName: deps.db.person(task.owner)?.name != null })
            : L('core.deliveryTools.reviewRecordedTheDecision')
    return { reply, task: saved }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}
