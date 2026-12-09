// What a team agent with "Cria e organiza direto no Quadro" on does without a card: `gravar_objetivo` and `gravar_epico`
// write a goal or an epic straight on the board (built as `propor_objetivo` / `propor_epico` build theirs, and the person
// sees a card with Desfazer), `editar_tarefa` changes a task, `apagar_do_quadro` deletes an empty goal or epic.
// With the switch off the agent has the card tools instead (src/core/goal-proposals.ts).
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import { MAX_TASK_NOTES, type Agent, type Person, type Task } from '../shared/types'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { findTask, notFound } from './board-sight'
import { removeEpic, removeGoal, type GoalDeps } from './goals'
import { PROPOR_EPICO, PROPOR_OBJETIVO, same, started } from './goal-proposals'
import { cleanTaskText, cleanTaskTitle } from './task-tools'

type Outcome = { reply: string; error?: boolean; task?: Task; label?: string; detail?: string }

const writes = (): string => L('Grava direto no Quadro de quem você atende, sem esperar ela aplicar: a pessoa vê um card com Desfazer. Leia com ver_objetivos antes.', "Writes straight on the board of the person you work for, without waiting for them to apply it: they see a card with Undo. Read with ver_objetivos first.")

export const GRAVAR_OBJETIVO: ToolDef = {
  name: 'gravar_objetivo',
  get description() {
    return L(
      `Cria um objetivo no Quadro, ou muda um que existe (com "objetivo": arquivar, pôr em foco, mudar a meta). Numa mudança, mande só o que muda. ${writes()}`,
      `Creates a goal on the board, or changes one that exists (with "objetivo": archive, put in focus, change the target). For a change, send only what changes. ${writes()}`
    )
  },
  get inputSchema() {
    return PROPOR_OBJETIVO.inputSchema
  }
}

export const GRAVAR_EPICO: ToolDef = {
  name: 'gravar_epico',
  get description() {
    return L(
      `Cria um épico num objetivo, com as primeiras tarefas se quiser, ou muda um que existe (com "epico": concluir, mudar de objetivo, trocar o responsável). Numa mudança, mande só o que muda. ${writes()}`,
      `Creates an epic in a goal, with its first tasks if you like, or changes one that exists (with "epico": conclude it, move it to another goal, change who is in charge). For a change, send only what changes. ${writes()}`
    )
  },
  get inputSchema() {
    return PROPOR_EPICO.inputSchema
  }
}

export const EDITAR_TAREFA: ToolDef = {
  name: 'editar_tarefa',
  get description() {
    return L(
      'Muda uma tarefa do Quadro de quem você atende: o título, os detalhes, quem faz ou o épico. Mande só o que muda. Não mexe em tarefa feita, em revisão ou sugestão esperando decisão. Leia com ver_quadro antes.',
      'Changes a task on the board of the person you work for: the title, the details, who does it or the epic. Send only what changes. It does not touch a task that is done, in review or a suggestion waiting for a decision. Read with ver_quadro first.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('A referência da tarefa, como ver_quadro mostra (ou o título exato).', 'The task reference, as ver_quadro shows it (or its exact title).') },
        titulo: { type: 'string', description: L('O título novo.', 'The new title.') },
        detalhes: { type: 'string', description: L('Os detalhes novos, no lugar dos de hoje. Vazio limpa.', 'The new details, in place of today’s. Empty clears them.') },
        para: { type: 'string', description: L('Quem passa a fazer: o @handle ou o nome de um agente do time.', 'Who takes it over: the @handle or name of an agent on the team.') },
        epico: { type: 'string', description: L('O título de um épico aberto, pra pôr a tarefa nele. "nenhum" tira do épico.', 'The title of an open epic to put the task in. "nenhum" takes it out of its epic.') }
      },
      required: ['tarefa']
    }
  }
}

export const APAGAR_DO_QUADRO: ToolDef = {
  name: 'apagar_do_quadro',
  get description() {
    return L(
      'Apaga do Quadro um objetivo ou um épico que ainda está vazio (criado por engano, repetido). Objetivo com épicos ou medições, e épico com trabalho começado, não saem: arquive o objetivo (gravar_objetivo, estado "arquivado") ou conclua o épico (gravar_epico, estado "concluido").',
      'Deletes from the board a goal or an epic that is still empty (made by mistake, repeated). A goal with epics or readings, and an epic with work started, stay: archive the goal (gravar_objetivo, estado "arquivado") or conclude the epic (gravar_epico, estado "concluido").'
    )
  },
  inputSchema: {
    type: 'object' as const,
    properties: {
      tipo: { type: 'string', enum: ['objetivo', 'epico'] },
      titulo: { type: 'string', description: L('O título do objetivo ou do épico.', 'The title of the goal or the epic.') },
      motivo: { type: 'string', description: L('Por que, em uma frase.', 'Why, in one sentence.') }
    },
    required: ['tipo', 'titulo']
  }
}

export const GOAL_MANAGE_TOOL_NAMES = [GRAVAR_OBJETIVO.name, GRAVAR_EPICO.name, EDITAR_TAREFA.name, APAGAR_DO_QUADRO.name]

const quoted = (titles: string[]): string => titles.map((t) => `"${t}"`).join(', ') || L('nenhum', 'none')
const refuse = (reply: string): Outcome => ({ reply, error: true })

// `editar_tarefa`. `pickable`: the team agents the person sees.
export function editTask(db: Db, emit: (e: CoreEvent) => void, owner: Person, args: Record<string, unknown>, pickable: Agent[]): Outcome {
  const mine = db.tasks(owner.id)
  const task = findTask(mine, args['tarefa'])
  if (!task) return refuse(L(`Não mudei nada: ${notFound(mine, args['tarefa'])}.`, `Nothing changed: ${notFound(mine, args['tarefa'])}.`))
  if (task.state === 'done') return refuse(L(`A tarefa "${task.title}" já está feita: não mudei nada.`, `The task "${task.title}" is already done: nothing changed.`))
  if (task.state === 'review') return refuse(L(`A tarefa "${task.title}" está em revisão: ${owner.name} decide a entrega antes de mexer nela. Não mudei nada.`, `The task "${task.title}" is in review: ${owner.name} decides on the delivery before it is touched. Nothing changed.`))
  if (task.suggestedBy) return refuse(L(`"${task.title}" é uma sugestão esperando ${owner.name} decidir: só depois de aceita dá pra mudar. Não mudei nada.`, `"${task.title}" is a suggestion waiting for ${owner.name} to decide: it can be changed once accepted. Nothing changed.`))

  const changes: string[] = []
  let { title, notes, agentId, epicId } = task
  const newTitle = cleanTaskTitle(args['titulo'])
  if (newTitle && newTitle !== task.title) {
    if (mine.some((t) => t.id !== task.id && t.state !== 'done' && same(t.title) === same(newTitle))) return refuse(L(`Já existe outra tarefa "${newTitle}". Não mudei nada.`, `Another task "${newTitle}" already exists. Nothing changed.`))
    title = newTitle
    changes.push(L(`título "${newTitle}"`, `title "${newTitle}"`))
  }
  if (args['detalhes'] !== undefined) {
    const text = cleanTaskText(args['detalhes'], MAX_TASK_NOTES)
    if (text !== (task.notes ?? '')) {
      notes = text || undefined
      changes.push(text ? L('detalhes', 'details') : L('detalhes limpos', 'details cleared'))
    }
  }
  const para = typeof args['para'] === 'string' ? args['para'].trim().replace(/^@/, '').toLowerCase() : ''
  if (para) {
    const doer = pickable.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para)
    if (!doer) return refuse(L(`Não achei "${para}" no time. Quem dá pra escolher: ${pickable.map((a) => `@${a.handle} (${a.name})`).join(', ') || 'ninguém'}. Não mudei nada.`, `I couldn't find "${para}" on the team. Who can be picked: ${pickable.map((a) => `@${a.handle} (${a.name})`).join(', ') || 'no one'}. Nothing changed.`))
    if (doer.id !== task.agentId) {
      // Work already started stays with who started it.
      if (started(task)) return refuse(L(`"${task.title}" já foi começada: continua com quem começou. Não mudei nada.`, `"${task.title}" was already started: it stays with whoever started it. Nothing changed.`))
      if (task.routineId) return refuse(L(`Uma rotina trabalha em "${task.title}": pare de repetir antes de trocar quem faz. Não mudei nada.`, `A routine works on "${task.title}": stop repeating it before changing who does it. Nothing changed.`))
      const channel = task.conversationId ? db.conversation(task.conversationId) : undefined
      if (channel && !channel.members.includes(doer.id)) return refuse(L(`@${doer.handle} não está no canal dessa tarefa. Não mudei nada.`, `@${doer.handle} isn't in that task's channel. Nothing changed.`))
      agentId = doer.id
      changes.push(L(`agora com @${doer.handle}`, `now with @${doer.handle}`))
    }
  }
  const wanted = typeof args['epico'] === 'string' ? args['epico'].trim() : ''
  if (wanted) {
    if (['nenhum', 'none', 'ninguem'].includes(same(wanted))) {
      if (epicId) {
        epicId = undefined
        changes.push(L('fora do épico', 'out of its epic'))
      }
    } else {
      const open = db.epics(owner.id).filter((e) => e.state === 'open')
      const epic = open.find((e) => same(e.title) === same(wanted))
      if (!epic) return refuse(L(`Não achei o épico "${wanted}". Os abertos: ${quoted(open.map((e) => e.title))}. Não mudei nada.`, `I couldn't find the epic "${wanted}". The open ones: ${quoted(open.map((e) => e.title))}. Nothing changed.`))
      if (epic.id !== task.epicId) {
        epicId = epic.id
        changes.push(L(`no épico "${epic.title}"`, `in the epic "${epic.title}"`))
      }
    }
  }
  if (!changes.length) return refuse(L(`Nada muda em "${task.title}" com o que você mandou.`, `Nothing changes in "${task.title}" with what you sent.`))

  const saved: Task = { ...task, title, notes, agentId, epicId }
  db.saveTask(saved)
  emit({ type: 'tasks', for: owner.id })
  if (epicId !== task.epicId) emit({ type: 'goals', for: owner.id })
  return { task: saved, reply: L(`Mudei a tarefa "${task.title}": ${changes.join(', ')}.`, `I changed the task "${task.title}": ${changes.join(', ')}.`) }
}

// `apagar_do_quadro`: only what is empty, the rule of undoing a card (checkGoalUndo).
export function removeFromBoard(deps: GoalDeps, ownerId: string, args: Record<string, unknown>): Outcome {
  const { db } = deps
  const kind = same(String(args['tipo'] ?? ''))
  const wanted = typeof args['titulo'] === 'string' ? args['titulo'] : ''
  if (!wanted.trim()) return refuse(L('Falta o título (titulo).', 'The title (titulo) is missing.'))
  if (kind === 'objetivo' || kind === 'goal') {
    const goals = db.goals(ownerId)
    const g = goals.find((x) => same(x.title) === same(wanted))
    if (!g) return refuse(L(`Não achei o objetivo "${wanted}". Os que existem: ${quoted(goals.map((x) => x.title))}. Nada foi apagado.`, `I couldn't find the goal "${wanted}". The ones that exist: ${quoted(goals.map((x) => x.title))}. Nothing was deleted.`))
    if (goals.filter((x) => same(x.title) === same(wanted)).length > 1) return refuse(L(`Há mais de um objetivo chamado "${wanted}". Apague pelo Quadro. Nada foi apagado.`, `There is more than one goal named "${wanted}". Delete it on the board. Nothing was deleted.`))
    if (db.epics(ownerId).some((e) => e.goalId === g.id) || db.readingsOf(g.id).length || g.measure.routineId)
      return refuse(L(`O objetivo "${g.title}" já tem épicos, medições ou um agente medindo, então não apago. Pra tirar do caminho, arquive com gravar_objetivo (estado "arquivado"). Nada foi apagado.`, `The goal "${g.title}" already has epics, readings or an agent measuring it, so I don't delete it. To get it out of the way, archive it with gravar_objetivo (estado "arquivado"). Nothing was deleted.`))
    removeGoal(deps, g.id, ownerId)
    return { label: L('Apagou um objetivo', 'Deleted a goal'), detail: g.title, reply: L(`Apaguei o objetivo "${g.title}", que estava vazio.`, `I deleted the goal "${g.title}", which was empty.`) }
  }
  if (kind === 'epico' || kind === 'epic') {
    const epics = db.epics(ownerId)
    const e = epics.find((x) => same(x.title) === same(wanted))
    if (!e) return refuse(L(`Não achei o épico "${wanted}". Os que existem: ${quoted(epics.map((x) => x.title))}. Nada foi apagado.`, `I couldn't find the epic "${wanted}". The ones that exist: ${quoted(epics.map((x) => x.title))}. Nothing was deleted.`))
    if (epics.filter((x) => same(x.title) === same(wanted)).length > 1) return refuse(L(`Há mais de um épico chamado "${wanted}". Apague pelo Quadro. Nada foi apagado.`, `There is more than one epic named "${wanted}". Delete it on the board. Nothing was deleted.`))
    if (db.notesOf(e.id).length) return refuse(L(`O épico "${e.title}" já tem anotações do trabalho, então não apago. Se acabou, conclua com gravar_epico (estado "concluido"). Nada foi apagado.`, `The epic "${e.title}" already has work notes, so I don't delete it. If it is over, conclude it with gravar_epico (estado "concluido"). Nothing was deleted.`))
    const tasks = db.tasks(ownerId).filter((t) => t.epicId === e.id)
    const work = tasks.filter(started)
    if (work.length) return refuse(L(`O épico "${e.title}" já tem trabalho: ${quoted(work.slice(0, 3).map((t) => t.title))}, então não apago. Se acabou, conclua com gravar_epico (estado "concluido"). Nada foi apagado.`, `The epic "${e.title}" already has work: ${quoted(work.slice(0, 3).map((t) => t.title))}, so I don't delete it. If it is over, conclude it with gravar_epico (estado "concluido"). Nothing was deleted.`))
    removeEpic(deps, e.id, ownerId)
    const left = tasks.length === 1
      ? L(' A tarefa dele (não começada) continua no Quadro, só que sem épico.', ' Its task (not started) stays on the board, just without an epic.')
      : tasks.length ? L(` As ${tasks.length} tarefas dele (nenhuma começada) continuam no Quadro, só que sem épico.`, ` Its ${tasks.length} tasks (none started) stay on the board, just without an epic.`) : ''
    return { label: L('Apagou um épico', 'Deleted an epic'), detail: e.title, reply: L(`Apaguei o épico "${e.title}".${left}`, `I deleted the epic "${e.title}".${left}`) }
  }
  return refuse(L('"tipo" vai como "objetivo" ou "epico".', '"tipo" goes as "objetivo" or "epico".'))
}
