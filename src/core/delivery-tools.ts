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
    return L(
      'Entrega o trabalho de uma tarefa do quadro, quando ele está pronto: o resultado, com a prova do que foi feito (um PR, um link, o que mudou), e, se houver, um arquivo (uma página html ou um texto em markdown). Os arquivos que você já gerou nesta resposta vão junto. Depois da entrega, quem revisa ou a pessoa olha; se pedir ajuste, você recebe a nota e entrega de novo. Só chame quando terminou.',
      'Hands in the work of a board task, when it is ready: the result, with proof of what was done (a PR, a link, what changed), and, if there is one, a file (an html page or a markdown text). The files you already made in this reply go along. After the delivery, whoever reviews it or the person looks at it; if they ask for changes, you get the note and hand it in again. Only call it when finished.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('Opcional: a referência da tarefa (ou o título exato), quando você não está na conversa da tarefa.', 'Optional: the task reference (or its exact title), when you are not in the task’s conversation.') },
        resultado: { type: 'string', maxLength: MAX_DELIVERY_TEXT, description: L('O que ficou feito, em poucas linhas: é o que a pessoa e o revisor leem.', 'What got done, in a few lines: it is what the person and the reviewer read.') },
        arquivo: {
          type: 'object',
          description: L('Opcional: um arquivo que faz parte da entrega.', 'Optional: a file that is part of the delivery.'),
          properties: {
            nome: { type: 'string', description: L('O nome do arquivo.', 'The file name.') },
            conteudo: { type: 'string', description: L('O conteúdo inteiro do arquivo.', 'The whole content of the file.') },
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
    return L(
      'Responde ao pedido automático de revisão de uma entrega: "passou" se ela cumpre o que a tarefa e o épico pedem, "ajustar" com uma nota objetiva do que falta, ou "pessoa": a entrega está certa mas a decisão final é da pessoa (dinheiro, algo que só ela pode liberar); diga o porquê na nota. Passe em "tarefa" o código que veio no pedido: o veredito vale só para a entrega daquele pedido. Chame uma vez, no fim da sua revisão.',
      'Answers the automatic request to review a delivery: "passou" (passed) if it meets what the task and the epic ask for, "ajustar" (adjust) with an objective note on what is missing, or "pessoa" (person): the delivery is right but the final call is the person’s (money, something only they can release); say why in the note. Pass in "tarefa" the code that came in the request: the verdict counts only for that request’s delivery. Call it once, at the end of your review.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('O código da tarefa, como veio no pedido de revisão que você está respondendo.', 'The task code, as it came in the review request you are answering.') },
        veredito: { type: 'string', enum: ['passou', 'ajustar', 'pessoa'] },
        nota: { type: 'string', description: L('O motivo, em uma ou duas frases: é o que o autor (ou a pessoa) lê.', 'The reason, in one or two sentences: it is what the author (or the person) reads.') },
        pontos: { type: 'array', items: { type: 'string' }, description: L('Opcional: o que ajustar, um ponto por item.', 'Optional: what to change, one point per item.') }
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
  if (!task) return { reply: why ?? L('Não achei a tarefa a entregar: use uma tarefa sua em Fazendo no Quadro.', 'I did not find the task to hand in: use one of your tasks in Fazendo (doing) on the board.'), error: true }
  const file = args['arquivo']
  let arquivo: HandInFile | undefined
  if (file !== undefined && file !== null) {
    const f = file as Record<string, unknown>
    const tipo = f['tipo']
    if (typeof f['nome'] !== 'string' || !f['nome'].trim() || typeof f['conteudo'] !== 'string' || !f['conteudo'] || (tipo !== 'html' && tipo !== 'markdown')) return { reply: L('O arquivo precisa de nome, conteudo e tipo ("html" ou "markdown").', 'The file needs nome, conteudo and tipo ("html" or "markdown").'), error: true }
    arquivo = { nome: f['nome'].trim(), conteudo: f['conteudo'], tipo }
  }
  try {
    const out = handIn(deps, task, agent, { resultado: typeof args['resultado'] === 'string' ? args['resultado'] : '', arquivo }, produced, run)
    const reply =
      out.task.state === 'done'
        ? L('Entregue e aceita: a tarefa está concluída. Não precisa fazer mais nada.', 'Handed in and accepted: the task is done. Nothing more to do.')
        : out.task.reviewStage === 'agent'
          ? L('Entregue. Um colega vai revisar; se pedir ajuste, você recebe a nota nesta conversa. Encerre por aqui.', 'Handed in. A teammate will review it; if they ask for changes, you get the note in this conversation. Stop here.')
          : L('Entregue. Agora ela espera o ok da pessoa, em "Precisa de você". Encerre por aqui.', 'Handed in. Now it waits for the person’s ok, in "Precisa de você" (needs you). Stop here.')
    return { reply, task: out.task, ...(out.artifact ? { artifact: out.artifact } : {}) }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}

// `revisar_entrega`.
export function reviewWork(deps: DeliveryDeps, task: Task | undefined, reviewer: Agent, args: Record<string, unknown>): Outcome {
  if (!task) return { reply: L('Não há entrega esperando a sua revisão aqui.', 'There is no delivery waiting for your review here.'), error: true }
  // The verdict closes the task of the request being answered. With several requests in the same conversation the
  // reviewer can have another delivery in mind: the code it passes has to be this task's, or nothing is recorded.
  const ref = reviewRef(task)
  const given = typeof args['tarefa'] === 'string' ? args['tarefa'].replace(/[^0-9a-f]/gi, '').toLowerCase().slice(0, 8) : ''
  if (given !== ref)
    return {
      reply: L(
        `Nada foi registrado. Este pedido é só da tarefa "${task.title}" (código ${ref})${given ? `, e você passou o código de outra` : ', e faltou o código em "tarefa"'}. Revise a entrega DESTA tarefa e chame revisar_entrega com tarefa: "${ref}". A outra entrega tem o pedido dela: o veredito dela é dado lá.`,
        `Nothing was recorded. This request is only for the task "${task.title}" (code ${ref})${given ? ', and you passed the code of another one' : ', and the code in "tarefa" is missing'}. Review THIS task's delivery and call revisar_entrega with tarefa: "${ref}". The other delivery has its own request: its verdict is given there.`
      ),
      error: true
    }
  const verdict = args['veredito']
  if (verdict !== 'passou' && verdict !== 'ajustar' && verdict !== 'pessoa') return { reply: L('O veredito (veredito) é "passou", "ajustar" ou "pessoa".', 'The verdict (veredito) is "passou", "ajustar" or "pessoa".'), error: true }
  const points = Array.isArray(args['pontos']) ? args['pontos'].map((p) => cleanTaskText(p, 300)).filter(Boolean).slice(0, 8) : []
  const note = [cleanTaskText(args['nota'], 1_000), ...points.map((p) => `- ${p}`)].filter(Boolean).join('\n')
  if (!cleanTaskText(args['nota'], 1_000)) return { reply: L('Falta a nota (nota): diga o motivo.', 'The note (nota) is missing: say the reason.'), error: true }
  try {
    const saved = reviewVerdict(deps, task, reviewer, verdict, note)
    const reply =
      saved.state === 'done'
        ? L('Revisão registrada: passou e a tarefa foi aceita. Não precisa fazer mais nada.', 'Review recorded: it passed and the task was accepted. Nothing more to do.')
        : saved.state === 'doing'
          ? L('Revisão registrada: a tarefa voltou pro autor com a sua nota. Não precisa fazer mais nada.', 'Review recorded: the task went back to the author with your note. Nothing more to do.')
          : verdict === 'pessoa'
            ? L(`Enviado para ${deps.db.person(task.owner)?.name ?? 'a pessoa'} decidir, com a sua nota. Não precisa fazer mais nada.`, `Sent to ${deps.db.person(task.owner)?.name ?? 'the person'} to decide, with your note. Nothing more to do.`)
            : L('Revisão registrada. Agora a decisão é da pessoa, que lê a sua nota. Não precisa fazer mais nada.', 'Review recorded. The decision is now the person’s, who reads your note. Nothing more to do.')
    return { reply, task: saved }
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message, error: true }
    throw e
  }
}
