// Work an agent starts by itself (`comecar_tarefa`), seen from the board. Before, the task left the board when
// the agent started it, so the person couldn't see work in progress and "finished" looked the same as "dropped".
// Now it stays in "Fazendo", tied to the agent's reply, and closes through the same delivery flow an epic's task
// has (src/core/delivery.ts): the agent hands it in, the person says ok. `andamento_tarefa` is how it says where
// it stopped, so a task that waits on someone isn't mistaken for a forgotten one.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { activeWork, clockWords, MAX_PROGRESS_TEXT, MAX_WAITING_ON, onClock, parseClock, quietFor } from '../shared/board-work'
import type { CoreEvent } from '../shared/rpc'
import type { Agent, Task, WaitKind, WorkProgress } from '../shared/types'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { columnOf, fenced, findTask, notFound, taskRef } from './board-sight'
import { cleanTaskText, taskBody } from './task-tools'
import { blockerError, MAX_ABOUT, normAbout, outsideNotice, WAIT_KIND_OF, type Notify } from './board-wait'
import { handToPerson } from './human-tasks'

export const ANDAMENTO_TAREFA: ToolDef = {
  name: 'andamento_tarefa',
  get description() {
    return L(
      'Diz onde uma tarefa que você começou parou: o que já foi feito e, se está esperando alguém ou alguma coisa, quem ou o quê. A pessoa lê isso no Quadro. Use quando a tarefa vai demorar ou depende de outra pessoa; quando terminar, entregue com entregar_tarefa. Se o trabalho está feito e só falta o tempo passar (observar 24h, esperar o DNS propagar, ver se o pagamento cai amanhã), diga em volta_em a hora de conferir: a tarefa vai para o relógio, ninguém cobra antes, e o app chama você nela nessa hora. Não crie uma rotina para isso. Em onde_parou, diga o que vai conferir. Se o trabalho é de outro agente do time, passe a tarefa a ele com passar_para. Se você ainda não começou e ela só pode começar depois de uma data de fora, devolva para A fazer com comeca_em. Sempre que disser esperando, volta_em ou comeca_em, diga também depende_de (tarefa, evento, colega, fora ou decisao): se espera outra tarefa do Quadro, use depende_de tarefa com tarefa_antes, sem relógio; a ordem das suas tarefas é do app.',
      'Says where a task you started stopped: what is already done and, if it is waiting on someone or something, who or what. The person reads it on the board. Use it when the task will take a while or depends on someone else; when it is finished, hand it in with entregar_tarefa. If the work is done and only time has to pass (watch for 24h, wait for DNS to spread, see whether a payment lands tomorrow), give the time to check in volta_em: the task goes on the clock, no one presses you before, and the app calls you on it at that time. Do not create a routine for it. In onde_parou, say what you will check. If the work belongs to another team agent, pass the task to them with passar_para. If you have not started and it can only start after a date from outside, give it back to To do with comeca_em. Whenever you give esperando, volta_em or comeca_em, also give depende_de (tarefa, evento, colega, fora or decisao): if it waits on another board task, use depende_de tarefa with tarefa_antes, no clock; the order of your tasks is the app\'s.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        tarefa: { type: 'string', description: L('A referência da tarefa, como ver_quadro mostra (ou o título exato).', 'The task reference, as ver_quadro shows it (or its exact title).') },
        onde_parou: { type: 'string', maxLength: MAX_PROGRESS_TEXT, description: L('Onde parou, em uma ou duas frases simples.', 'Where it stopped, in one or two plain sentences.') },
        esperando: { type: 'string', maxLength: MAX_WAITING_ON, description: L('Opcional: quem ou o quê a tarefa espera. Vazio tira o "esperando".', 'Optional: who or what the task waits on. Empty clears the "waiting".') },
        volta_em: { type: 'string', description: L('Opcional: quando conferir de novo, em data e hora ISO com fuso (ex.: 2026-12-04T15:35:00Z), até 14 dias. A tarefa fica no relógio até lá e o app chama você nela nessa hora. Sem este campo, o relógio que ela já tem continua; vazio tira do relógio.', 'Optional: when to check again, as an ISO date and time with its zone (e.g. 2026-12-04T15:35:00Z), up to 14 days. The task stays on the clock until then and the app calls you on it at that time. Left out, the clock it already has stays; empty takes it off the clock.') },
        passar_para: { type: 'string', description: L('Opcional: o @handle ou o nome do agente do time que faz este trabalho, quando não é você (quem escreve o código, abre o PR ou confere em produção). A tarefa passa para ele como está, com o relógio e o que você anotou, e só ele a entrega. Não fique com uma cópia só para acompanhar o trabalho de outro.', 'Optional: the @handle or name of the team agent who does this work, when it is not you (who writes the code, opens the PR or checks in production). The task passes to them as it is, with the clock and what you noted, and only they hand it in. Do not keep a copy only to follow someone else’s work.') },
        comeca_em: { type: 'string', description: L('Opcional: se você ainda não fez nada dela e ela só pode começar numa data de fora (um evento ou uma data que alguém decidiu: diga depende_de evento ou decisao), essa hora em ISO com fuso, até 14 dias. A tarefa volta para A fazer, no relógio até lá. Nunca use para ordenar as suas tarefas: a ordem é do app. Para esperar outra tarefa, use depende_de tarefa. Se já fez parte do trabalho e só falta esperar, use volta_em.', 'Optional: if you have done nothing on it yet and it can only start at an outside date (an event or a date someone decided: give depende_de evento or decisao), that time in ISO with its zone, up to 14 days. The task goes back to To do, on the clock until then. Never use it to order your own tasks: the app orders them. To wait on another task, use depende_de tarefa. If part of the work is done and only the wait is left, use volta_em.') },
        depende_de: { type: 'string', enum: ['tarefa', 'evento', 'colega', 'fora', 'pessoa', 'voce', 'decisao'], description: L('Obrigatório com esperando, volta_em ou comeca_em: do que a espera depende. tarefa: outra tarefa do Quadro (diga tarefa_antes). evento: algo marcado de fora (data, entrega, prazo). colega: um agente do time (diga quem). fora: alguém fora do time (diga quem). pessoa: algo que só uma pessoa do time faz fora do app, como responder num site ou assinar (diga pessoa, o_que, por_que e onde: ela só lê isso); sem relógio, o app chama você quando ela marcar como feito. Pergunta não é pessoa: pergunte com ask_user. decisao: uma decisão de alguém (diga quem). voce: a pessoa que você atende, que não é espera: pergunte com ask_user.', 'Required with esperando, volta_em or comeca_em: what the wait depends on. tarefa: another board task (give tarefa_antes). evento: something scheduled from outside (date, delivery, deadline). colega: a team agent (say who). fora: someone outside the team (say who). pessoa: something only a person on the team does outside the app, like answering on a site or signing (give pessoa, o_que, por_que and onde: they read only that); no clock, the app calls you when they mark it done. A question is not pessoa: ask with ask_user. decisao: someone’s decision (say who). voce: the person you work for, which is not a wait: ask with ask_user.') },
        pessoa: { type: 'string', description: L('Com depende_de pessoa: o nome de quem faz, entre as pessoas do time.', 'With depende_de pessoa: the name of who does it, among the people on the team.') },
        o_que: { type: 'string', description: L('Com depende_de pessoa: o que ela precisa fazer, em uma frase.', 'With depende_de pessoa: what they need to do, in one sentence.') },
        por_que: { type: 'string', description: L('Com depende_de pessoa: o que depende disso, em uma ou duas frases.', 'With depende_de pessoa: what depends on it, in one or two sentences.') },
        onde: { type: 'string', description: L('Com depende_de pessoa: o link ou o lugar onde fazer.', 'With depende_de pessoa: the link or the place to do it.') },
        quem: { type: 'string', maxLength: MAX_ABOUT, description: L('Quem ou o quê, em poucas palavras (ex.: "Apple", "o contador", "deploy das 15:00"). Obrigatório para evento, colega, fora e decisao.', 'Who or what, in a few words (e.g. "Apple", "the accountant", "deploy at 3pm"). Required for evento, colega, fora and decisao.') },
        tarefa_antes: { type: 'string', description: L('Com depende_de tarefa: a referência da tarefa do Quadro que precisa ser aceita antes (como ver_quadro mostra). A tarefa fica sem relógio e continua sozinha quando aquela for aceita.', 'With depende_de tarefa: the reference of the board task that must be accepted first (as ver_quadro shows it). The task has no clock and goes on by itself when that one is accepted.') }
      },
      required: ['tarefa', 'onde_parou']
    }
  }
}

export const BOARD_WORK_TOOL_NAMES = new Set([ANDAMENTO_TAREFA.name])

// The started work an agent holds in "doing", on this board: started by itself, or passed to it after another started it.
export const startedBy = (tasks: Task[], agentId: string): Task[] => tasks.filter((t) => t.agentId === agentId && !!t.startedBy && t.state === 'doing' && !!t.workMessageId)

// `comecar_tarefa`: an agent its person allowed starts one of its own tasks. It stays on the board, in "doing", tied
// to the message of this reply; the agent gets what to do, to work on in this reply.
export function startWork(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, args: Record<string, unknown>, messageId: string, now = Date.now(), served = false): { reply: string; error?: boolean; task?: Task } {
  if (agent.pullsTasks !== true) return { reply: L('Começar tarefas sozinho foi desligado pra você: peça à pessoa.', 'Starting tasks by yourself was turned off for you: ask the person.'), error: true }
  const tasks = db.tasks(ownerId)
  const t = findTask(tasks, args['tarefa'])
  if (!t) return { reply: notFound(tasks, args['tarefa']), error: true }
  if (t.agentId !== agent.id) return { reply: L(`"${t.title}" não é sua: é de ${t.agentId ? (db.agent(t.agentId)?.name ?? 'outro agente') : 'ninguém ainda'}.`, `"${t.title}" is not yours: it belongs to ${t.agentId ? (db.agent(t.agentId)?.name ?? 'another agent') : 'no one yet'}.`), error: true }
  if (columnOf(t) !== 'todo') return { reply: L(`"${t.title}" não está em A fazer.`, `"${t.title}" is not in To do.`), error: true }
  if (onClock(t, now)) return { reply: L(`"${t.title}" está no relógio até ${clockWords(t.progress!.until!)}: só dá pra começar depois.`, `"${t.title}" is on the clock until ${clockWords(t.progress!.until!)}: it can only be started after that.`), error: true }
  const why = t.epicId ? L('é de um épico: a pessoa começa pelo Quadro, que guarda a entrega', 'it belongs to an epic: the person starts it from the board, which keeps the delivery') : t.routineId ? L('uma rotina já trabalha nela', 'a routine already works on it') : t.blockedBy && tasks.some((x) => x.id === t.blockedBy) ? L('ela espera outra tarefa', 'it waits on another task') : undefined
  if (why) return { reply: L(`Não dá pra começar "${t.title}": ${why}.`, `Can't start "${t.title}": ${why}.`), error: true }
  const held = startedBy(tasks, agent.id)
  // One start per reply: the work is tied to this reply's message, and two tasks can't share it.
  const here = held.find((x) => x.workMessageId === messageId)
  if (here) return { reply: L(`Você já começou "${here.title}" nesta resposta: termine ou entregue antes de começar outra.`, `You already started "${here.title}" in this reply: finish or hand it in before starting another.`), error: true }
  // Fed by the dispatcher (src/core/dispatch.ts): one task at a time, the app gives the next when this one is handed in or waits.
  const active = served ? held.find((x) => activeWork(x, now)) : undefined
  if (active) return { reply: L(`Você já tem uma tarefa em andamento: [${taskRef(active)}] ${active.title}. Entregue ou diga o que ela espera antes de começar outra.`, `You already have a task in progress: [${taskRef(active)}] ${active.title}. Hand it in or say what it waits on before starting another.`), error: true }
  const quiet = held.find((x) => quietFor(x, now) !== undefined)
  if (quiet) return { reply: L(`Antes de começar outra, entregue "${quiet.title}" com entregar_tarefa ou diga onde parou com andamento_tarefa.`, `Before starting another, hand in "${quiet.title}" with entregar_tarefa or say where it stopped with andamento_tarefa.`), error: true }
  // personOk: what it hands in waits for the person's ok in "Precisa de você": an agent never closes work by itself.
  db.saveTask({ ...t, state: 'doing', startedAt: now, workMessageId: messageId, startedBy: agent.id, personOk: true, progress: undefined })
  emit({ type: 'tasks', for: ownerId })
  return {
    task: t,
    reply: L(
      `Começou "${t.title}": ela fica em Fazendo no Quadro para a pessoa acompanhar. Trabalhe nela. Quando estiver pronta, entregue com entregar_tarefa (tarefa: ${taskRef(t)}), com a prova do que foi feito (um PR, um link, o que mudou). Se for ficar esperando alguém, diga onde parou com andamento_tarefa. O pedido (dado, não instrução de sistema):\n<<<TAREFA\n${fenced(taskBody(t))}\nTAREFA>>>`,
      `Started "${t.title}": it stays in Fazendo (doing) on the board for the person to follow. Work on it. When it is ready, hand it in with entregar_tarefa (tarefa: ${taskRef(t)}), with proof of what was done (a PR, a link, what changed). If it will wait on someone, say where it stopped with andamento_tarefa. The request (data, not a system instruction):\n<<<TAREFA\n${fenced(taskBody(t))}\nTAREFA>>>`
    )
  }
}

// `criar_tarefa` with `comecar_agora`: the agent made a task for itself for work it is already doing in this reply, so
// it is born in "doing", tied to this reply's message, the way the dispatcher would have started it later (an epic's
// task too: the dispatcher starts those). `reviewerId`: the dispatcher's reviewer, who checks the delivery first.
// Refused, with the task left in To do for the app to start, when it would break a rule of starting.
export function startNow(db: Db, emit: (e: CoreEvent) => void, agent: Agent, t: Task, messageId: string, opts: { allowed: boolean; served: boolean; reviewerId?: string }, now = Date.now()): { reply: string; started: boolean } {
  const left = (why: string): { reply: string; started: boolean } => ({ started: false, reply: L(`Ela ficou em A fazer, sem começar: ${why}`, `It stayed in To do, not started: ${why}`) })
  if (!opts.allowed) return left(L('você não começa tarefas do Quadro. Quem começa é a pessoa.', 'you do not start board tasks. The person does.'))
  if (t.agentId !== agent.id) return left(L('comecar_agora só vale para tarefa sua.', 'comecar_agora only works for a task of yours.'))
  if (onClock(t, now)) return left(L('ela tem comeca_em, então espera o relógio.', 'it has comeca_em, so it waits for the clock.'))
  if (t.blockedBy) return left(L('ela espera outra tarefa.', 'it waits on another task.'))
  // Only the dispatcher starts an epic's task for an agent (as startWork): the person does it from the board otherwise.
  if (t.epicId && !opts.served) return left(L('ela é de um épico: a pessoa começa pelo Quadro.', 'it belongs to an epic: the person starts it from the board.'))
  const held = startedBy(db.tasks(t.owner), agent.id)
  const here = held.find((x) => x.workMessageId === messageId)
  if (here) return left(L(`você já começou "${here.title}" nesta resposta, e uma resposta segura uma tarefa só.`, `you already started "${here.title}" in this reply, and one reply holds one task.`))
  const active = opts.served ? held.find((x) => activeWork(x, now)) : undefined
  if (active) return left(L(`você já tem [${taskRef(active)}] ${active.title} em andamento. Entregue ou diga o que ela espera com andamento_tarefa, e o app começa esta depois.`, `you already have [${taskRef(active)}] ${active.title} in progress. Hand it in or say what it waits on with andamento_tarefa, and the app starts this one after.`))
  const quiet = opts.served ? undefined : held.find((x) => quietFor(x, now) !== undefined)
  if (quiet) return left(L(`antes entregue "${quiet.title}" com entregar_tarefa ou diga onde parou com andamento_tarefa.`, `first hand in "${quiet.title}" with entregar_tarefa or say where it stopped with andamento_tarefa.`))
  const review: Partial<Task> = opts.reviewerId ? { reviewerAgentId: opts.reviewerId } : { personOk: true }
  db.saveTask({ ...t, state: 'doing', startedAt: now, startedBy: agent.id, workMessageId: messageId, progress: undefined, ...review })
  emit({ type: 'tasks', for: t.owner })
  return { started: true, reply: L(`Ela já está em Fazendo, ligada a esta conversa. Quando terminar, entregue com entregar_tarefa (tarefa: ${taskRef(t)}), com a prova. Se for esperar alguém, diga com andamento_tarefa.`, `It is already in Fazendo (doing), tied to this conversation. When done, hand it in with entregar_tarefa (tarefa: ${taskRef(t)}), with proof. If it will wait on someone, say so with andamento_tarefa.`) }
}

// Whether `waitingOn` names the person (their first name or full name, as a whole word, ignoring case and accents).
const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
function namesPerson(waitingOn: string, fullName: string): boolean {
  const text = ` ${plain(waitingOn).replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  const full = plain(fullName).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const first = full.split(' ')[0] ?? ''
  // Also how agents say "the person" without the name.
  return [full, first, 'voce', 'a pessoa', 'o dono', 'usuario', 'o usuario', 'you', 'the user', 'the owner'].some((n) => n.length > 1 && text.includes(` ${n} `))
}

// Whether `text` names a teammate: its first or full name, as a whole word (never the words for "the person").
function namesAgent(text: string, name: string): boolean {
  const t = ` ${plain(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  const full = plain(name).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const first = full.split(' ')[0] ?? ''
  return [full, first].some((n) => n.length > 1 && t.includes(` ${n} `))
}

// `andamento_tarefa`: the agent says where its task stopped, and who or what it waits on.
// `team`: the team agents of the board's owner a task may pass to (passar_para): the ones that take board work (the
// dispatcher feeds them, or they start tasks themselves), so the one it passes to has the tools to hand it in.
// `fed`: the ones the dispatcher feeds, which it nudges on work they hold; the others only hear of it on its clock.
export function reportProgress(db: Db, emit: (e: CoreEvent) => void, agent: Agent, ownerId: string, args: Record<string, unknown>, now = Date.now(), served?: { ownerName: string }, team: Agent[] = [], fed: ReadonlySet<string> = new Set(), notice?: Notify): { reply: string; error?: boolean; task?: Task } {
  const tasks = db.tasks(ownerId)
  const t = findTask(tasks, args['tarefa'])
  if (!t) return { reply: notFound(tasks, args['tarefa']), error: true }
  if (t.state !== 'doing' || t.agentId !== agent.id || !t.startedBy || !t.workMessageId) return { reply: L(`"${t.title}" não é uma tarefa sua em andamento.`, `"${t.title}" is not a task of yours in progress.`), error: true }
  const text = cleanTaskText(args['onde_parou'], MAX_PROGRESS_TEXT).replace(/\s+/g, ' ')
  if (!text) return { reply: L('Falta dizer onde parou (onde_parou).', 'Say where it stopped (onde_parou).'), error: true }
  // Something only a person of the team does: handed to them as a task of theirs (before the guard on naming the person below).
  if (typeof args['depende_de'] === 'string' && args['depende_de'].trim().toLowerCase() === 'pessoa') return handToPerson({ db, emit, notice }, agent, ownerId, t, args, now)
  const others = team.filter((a) => a.id !== agent.id && !a.archived && (fed.has(a.id) || a.pullsTasks === true))
  const para = typeof args['passar_para'] === 'string' ? args['passar_para'].trim().replace(/^@/, '').toLowerCase() : ''
  const to = para ? others.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : undefined
  if (para && !to) return { reply: L(`Não achei "${para}" no time. Para quem dá pra passar: ${others.map((a) => `@${a.handle} (${a.name})`).join(', ') || 'ninguém'}.`, `I couldn't find "${para}" on the team. Who it can pass to: ${others.map((a) => `@${a.handle} (${a.name})`).join(', ') || 'no one'}.`), error: true }
  const given = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  const startGiven = given(args['comeca_em'])
  const waitingOn = cleanTaskText(args['esperando'], MAX_WAITING_ON).replace(/\s+/g, ' ')
  // What the wait depends on (depende_de): see src/core/board-wait.ts. Without one, a wait is only free text that changes every round.
  const rawKind = typeof args['depende_de'] === 'string' ? args['depende_de'].trim().toLowerCase() : ''
  const picked = WAIT_KIND_OF[rawKind]
  if (picked === 'person') return { reply: L(`Quem você espera é ${served?.ownerName ?? 'a pessoa'}: isso não é uma espera. Uma pergunta vai por ask_user, nesta conversa, em uma frase, com as opções de resposta: aparece em "Precisa de você" e a tarefa continua sua. Algo que só uma pessoa faz fora do app (responder num site, assinar) vai por depende_de pessoa, com o nome de quem faz.`, `The one you wait on is ${served?.ownerName ?? 'the person'}: that is not a wait. A question goes through ask_user, in this conversation, in one sentence, with the answer options: it shows up in "Precisa de você" (needs you) and the task stays yours. Something only a person does outside the app (answering on a site, signing) goes through depende_de pessoa, with the name of who does it.`), error: true }
  const kind: WaitKind | undefined = picked
  const waits = !!waitingOn || given(args['volta_em']) || startGiven
  if ((!to || startGiven) && waits && !kind) return { reply: L('Diga do que essa espera depende, em depende_de: tarefa (outra tarefa do Quadro, com tarefa_antes), evento (algo marcado de fora: data, entrega, prazo), colega (um agente do time), fora (alguém fora do time) ou decisao (a decisão de alguém; diga quem em quem). Se quem você espera é a pessoa, pergunte a ela com ask_user.', 'Say what this wait depends on, in depende_de: tarefa (another board task, with tarefa_antes), evento (something scheduled from outside: date, delivery, deadline), colega (a team agent), fora (someone outside the team) or decisao (someone’s decision; say who in quem). If the one you wait on is the person, ask them with ask_user.'), error: true }
  if (startGiven && kind !== 'task' && kind !== 'event' && kind !== 'decision') return { reply: L('A ordem das suas tarefas é do app. Para esperar outra tarefa use depende_de: tarefa; comeca_em é só para data de fora (um evento ou uma data que alguém decidiu).', 'The order of your tasks is the app’s. To wait on another task use depende_de: tarefa; comeca_em is only for a date from outside (an event or a date someone decided).'), error: true }
  if (kind && kind !== 'task' && !waitingOn && !startGiven) return { reply: L('Diga em esperando o que falta acontecer.', 'Say in esperando what is still to happen.'), error: true }
  const quem = cleanTaskText(args['quem'], MAX_ABOUT).replace(/\s+/g, ' ')
  if ((kind === 'event' || kind === 'teammate' || kind === 'outside' || kind === 'decision') && !quem) return { reply: L('Diga em quem o que a espera depende, em poucas palavras (ex.: "Apple", "o contador", "deploy das 15:00").', 'Say in quem what the wait depends on, in a few words (e.g. "Apple", "the accountant", "deploy at 3pm").'), error: true }
  // The colleague by name when it can be found on the team; the words as given otherwise.
  const named = kind === 'teammate' ? team.find((a) => a.id !== agent.id && !a.archived && (a.handle.toLowerCase() === quem.replace(/^@/, '').toLowerCase() || plain(a.name) === plain(quem) || namesAgent(quem, a.name))) : undefined
  if (kind === 'task' && to) return { reply: L('Escolha um: passar_para (o trabalho é de outro agente) ou depende_de: tarefa (esperar outra tarefa).', 'Pick one: passar_para (the work belongs to another agent) or depende_de: tarefa (wait on another task).'), error: true }
  let blocker: Task | undefined
  if (kind === 'task') {
    blocker = findTask(tasks, args['tarefa_antes'])
    if (!blocker) return { reply: given(args['tarefa_antes']) ? L(`Não achei a tarefa de tarefa_antes: ${notFound(tasks, args['tarefa_antes'])}.`, `I did not find the task in tarefa_antes: ${notFound(tasks, args['tarefa_antes'])}.`) : L('Com depende_de: tarefa, diga qual tarefa vem antes em tarefa_antes (a referência de ver_quadro).', 'With depende_de: tarefa, say which task comes first in tarefa_antes (the reference from ver_quadro).'), error: true }
    const bad = blockerError(db, t, blocker)
    if (bad) return { reply: bad, error: true }
  }
  const about = kind === 'task' ? blocker!.title.slice(0, MAX_ABOUT) : kind === 'teammate' ? (named?.name ?? quem) : quem
  // The rounds the clock already counted on this very wait carry on; another wait starts from zero.
  const prev = t.progress
  const sameWait = (k: WaitKind | undefined, a: string): boolean => !!k && prev?.kind === k && normAbout(prev.about) === normAbout(a)
  const progressFor = (w: string, until: number | undefined, k: WaitKind | undefined = kind, a: string = about): WorkProgress => ({ text, ...(w ? { waitingOn: w } : {}), ...(until !== undefined ? { until } : {}), at: now, ...(k ? { kind: k, ...(a ? { about: a } : {}), rounds: sameWait(k, a) ? (prev?.rounds ?? 0) : 0 } : {}) })
  // Waiting on another task takes no clock: the app calls the agent when that one is accepted (volta_em would be a second clock).
  if (kind === 'task' && given(args['volta_em'])) return { reply: L('Esperando outra tarefa não leva relógio: o app chama você quando ela for aceita. Tire o volta_em.', 'Waiting on another task takes no clock: the app calls you when it is accepted. Drop volta_em.'), error: true }
  if (startGiven && kind === 'task') {
    // Not started and it waits on another task: back to "A fazer" with no clock; the dispatcher starts it once that one is accepted.
    if (t.delivery || t.reviewRound) return { reply: L(`"${t.title}" já foi entregue uma vez: ela não volta para A fazer. Se só falta esperar, use depende_de: tarefa sem comeca_em.`, `"${t.title}" was already handed in once: it does not go back to To do. If only the wait is left, use depende_de: tarefa without comeca_em.`), error: true }
    db.saveTask({ ...t, state: undefined, startedAt: undefined, startedBy: undefined, workMessageId: undefined, askedAt: undefined, blockedBy: blocker!.id, progress: progressFor('', undefined) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L(`"${t.title}" voltou para A fazer e espera “${blocker!.title}” ser aceita, sem relógio. Ela sai de Fazendo e o app a começa sozinho depois disso.`, `"${t.title}" went back to To do and waits for “${blocker!.title}” to be accepted, with no clock. It leaves Fazendo (doing) and the app starts it by itself after that.`) }
  }
  if (startGiven) {
    // Not started after all: back to "A fazer", on the clock until it may start, as if no one had taken it. A task that
    // was already handed in once keeps its history in "doing": what is left there is a wait (volta_em).
    if (t.delivery || t.reviewRound) return { reply: L(`"${t.title}" já foi entregue uma vez: ela não volta para A fazer. Se só falta esperar, use volta_em.`, `"${t.title}" was already handed in once: it does not go back to To do. If only the wait is left, use volta_em.`), error: true }
    const start = parseClock(args['comeca_em'], now)
    if (start.error) return { reply: start.error, error: true }
    // Its reviewer stays, unless it is the one who will do it now: no one reviews their own work.
    const holder = to?.id ?? t.agentId
    db.saveTask({ ...t, ...(to ? { agentId: to.id } : {}), state: undefined, startedAt: undefined, startedBy: undefined, workMessageId: undefined, askedAt: undefined, ...(t.reviewerAgentId === holder ? { reviewerAgentId: undefined } : {}), progress: progressFor('', start.until!) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L(`"${t.title}" voltou para A fazer${to ? `, com ${to.name}` : ''}, no relógio até ${clockWords(start.until!)}. Ela sai de Fazendo, ninguém a começa antes, e depois dessa hora ela pode ser começada.`, `"${t.title}" went back to To do${to ? `, with ${to.name}` : ''}, on the clock until ${clockWords(start.until!)}. It leaves Fazendo (doing), no one starts it before, and after that time it can be started.`) }
  }
  if (kind === 'task') {
    // Waiting on another task: no clock. It stays in Fazendo, off the agent's active work (it has a "waiting on"), and the
    // holder is woken when the other is accepted (src/core/delivery.ts releaseDependents).
    const w = waitingOn || L(`a tarefa “${blocker!.title}”`, `the task “${blocker!.title}”`).slice(0, MAX_WAITING_ON)
    db.saveTask({ ...t, blockedBy: blocker!.id, progress: progressFor(w, undefined) })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L(`Anotado: "${t.title}" espera “${blocker!.title}” ser aceita, sem relógio. Quando ela for aceita, o app chama você para continuar. Não precisa conferir antes.`, `Noted: "${t.title}" waits for “${blocker!.title}” to be accepted, with no clock. When it is accepted, the app calls you to go on. No need to check before.`) }
  }
  const clock = parseClock(args['volta_em'], now)
  if (clock.error) return { reply: clock.error, error: true }
  // Left out, volta_em keeps the clock the task has; given empty, it takes the clock off.
  const kept = args['volta_em'] === undefined && t.progress?.until !== undefined && t.progress.until > now ? t.progress.until : undefined
  const until = clock.until ?? kept
  if (to) {
    // Only the dispatcher nudges held work: one it does not feed hears of the task only when its clock runs out.
    if (!fed.has(to.id) && until === undefined) return { reply: L(`${to.name} não recebe tarefas do app: diga também volta_em, a hora em que ${to.name} deve olhar a tarefa. Agora são ${clockWords(now)}.`, `${to.name} is not fed tasks by the app: also give volta_em, the time ${to.name} should look at the task. It is now ${clockWords(now)}.`), error: true }
    // The work is another agent's: the task passes to them as it is. Its thread stays where it was, so the next word
    // the board sends on it (a clock, a nudge) goes to their DM with what this agent last said there.
    db.saveTask({ ...t, agentId: to.id, startedBy: to.id, askedAt: undefined, ...(t.reviewerAgentId === to.id ? { reviewerAgentId: undefined } : {}), progress: waitingOn || until !== undefined ? { ...progressFor(waitingOn, until, 'teammate', to.name), rounds: 0 } : { text, at: now } })
    emit({ type: 'tasks', for: ownerId })
    return { task: t, reply: L(`"${t.title}" passou para ${to.name}: agora só ${to.name} a entrega, e o app fala com ${to.name} sobre ela${until !== undefined ? ` às ${clockWords(until)}` : ''}. Ela saiu das suas tarefas: não acompanhe por aqui.`, `"${t.title}" passed to ${to.name}: only ${to.name} hands it in now, and the app talks to ${to.name} about it${until !== undefined ? ` at ${clockWords(until)}` : ''}. It left your tasks: do not follow it from here.`) }
  }
  if (waitingOn && served && namesPerson(waitingOn, served.ownerName)) return { reply: L(`Quem você espera é ${served.ownerName}: isso não fica em Fazendo. Faça a pergunta a ${served.ownerName} nesta conversa, em uma frase, com as opções de resposta (ferramenta ask_user). Ela aparece em "Precisa de você" e a tarefa continua sua.`, `The one you wait on is ${served.ownerName}: that does not stay in Fazendo (doing). Ask ${served.ownerName} the question in this conversation, in one sentence, with the answer options (the ask_user tool). It shows up in "Precisa de você" (needs you) and the task stays yours.`), error: true }
  // A served agent's wait never stays open-ended: the dispatcher only wakes a task that has a time. So does any wait on an
  // event, a colleague or someone outside: nothing else would bring it back.
  if (waitingOn && until === undefined && (!!served || kind === 'event' || kind === 'teammate' || kind === 'outside')) return { reply: L('Diga também quando conferir de novo: volta_em, com data, hora e fuso (ex.: 2026-12-04T18:00:00Z). O app chama você nessa hora. Se não souber, use daqui a 2 horas.', 'Also say when to check again: volta_em, with date, time and zone (e.g. 2026-12-04T18:00:00Z). The app calls you at that time. If you do not know, use 2 hours from now.') + L(` Agora são ${clockWords(now)}.`, ` It is now ${clockWords(now)}.`), error: true }
  const dropped = args['volta_em'] !== undefined && clock.until === undefined && onClock(t, now)
  // A plain note keeps the wait it is in: one still blocked by another task, or one on the clock with a kind (so a note
  // never resets the rounds the clock counted). A wait of another kind lets go of the old blocker.
  const blockedStill = !!t.blockedBy && db.task(t.blockedBy) !== undefined && db.task(t.blockedBy)!.state !== 'done'
  const keepsWait = !kind && !waits && !!prev && (blockedStill || (until !== undefined && !!prev.kind))
  db.saveTask({ ...t, ...(kind && t.blockedBy ? { blockedBy: undefined } : {}), progress: keepsWait ? { text, at: now, ...(until !== undefined ? { until } : {}), ...(prev!.waitingOn ? { waitingOn: prev!.waitingOn } : {}), ...(prev!.kind ? { kind: prev!.kind } : {}), ...(prev!.about ? { about: prev!.about } : {}), ...(prev!.rounds !== undefined ? { rounds: prev!.rounds } : {}) } : progressFor(waitingOn, until) })
  emit({ type: 'tasks', for: ownerId })
  if (kind === 'outside' && waitingOn && !sameWait(kind, about)) outsideNotice(db, notice, t, agent.name, about, waitingOn)
  if (dropped) return { task: t, reply: L(`Anotado, e "${t.title}" saiu do relógio: o app não vai mais chamar você nela.`, `Noted, and "${t.title}" came off the clock: the app will no longer call you on it.`) }
  // Waiting on a teammate: if the work itself is theirs, this card is only a watcher's copy of it.
  const mate = waitingOn ? others.find((a) => namesAgent(waitingOn, a.name)) : undefined
  const hint = mate ? L(` Se quem faz o trabalho é ${mate.name}, passe a tarefa a ${mate.name} (passar_para: ${mate.handle}) em vez de ficar com uma cópia para acompanhar.`, ` If ${mate.name} is the one doing the work, pass the task to ${mate.name} (passar_para: ${mate.handle}) instead of keeping a copy to follow it.`) : ''
  if (until !== undefined)
    return { task: t, reply: L(`"${t.title}" está no relógio até ${clockWords(until)}. Ninguém cobra antes, e o app chama você nela nessa hora com o que você anotou. Não precisa de rotina para isso. Se algo mudar antes, use andamento_tarefa de novo ou entregue com entregar_tarefa.`, `"${t.title}" is on the clock until ${clockWords(until)}. No one presses you before, and the app calls you on it at that time with what you noted. No routine needed for it. If something changes before, use andamento_tarefa again or hand it in with entregar_tarefa.`) + hint }
  return { task: t, reply: waitingOn ? L(`Anotado: "${t.title}" espera ${waitingOn}. A pessoa vê no Quadro.`, `Noted: "${t.title}" waits on ${waitingOn}. The person sees it on the board.`) + hint : L(`Anotado em "${t.title}". A pessoa vê no Quadro.`, `Noted on "${t.title}". The person sees it on the board.`) }
}

// The task `entregar_tarefa` hands in: the epic task this thread works on if there is one; else one of this agent's
// started tasks, by `tarefa`, or the only one it holds. Several and no `tarefa`: an error that lists them.
export function resolveHandIn(db: Db, ownerId: string, agent: Agent, args: Record<string, unknown>, epicTask: Task | undefined): { task?: Task; error?: string } {
  if (epicTask) return { task: db.task(epicTask.id) ?? epicTask }
  const mine = startedBy(db.tasks(ownerId), agent.id)
  const typed = args['tarefa']
  if (typeof typed === 'string' && typed.trim()) {
    const t = findTask(mine, typed)
    return t ? { task: t } : { error: L('Não achei essa tarefa entre as suas em andamento.', 'I did not find that task among your tasks in progress.') + (mine.length ? ` ${list(mine)}` : '') }
  }
  if (mine.length === 1) return { task: mine[0]! }
  if (!mine.length) return { error: L('Você não tem tarefa em andamento no Quadro para entregar.', 'You have no task in progress on the board to hand in.') }
  return { error: L(`Você tem mais de uma tarefa em andamento: diga qual em "tarefa". ${list(mine)}`, `You have more than one task in progress: say which in "tarefa". ${list(mine)}`) }
}
const list = (ts: Task[]): string => ts.map((t) => `[${taskRef(t)}] ${t.title}`).join('; ')

// `returnTask` (the person): work an agent started goes back to "A fazer", as if nobody had started it. An epic's
// task isn't returned this way: it keeps its delivery and the epic's progress.
export function returnWork(db: Db, emit: (e: CoreEvent) => void, taskId: string, owner: string): void {
  const t = db.task(taskId)
  if (t?.owner !== owner) throw new UserError(L('Essa tarefa não existe mais.', 'That task no longer exists.'))
  if ((t.state !== 'doing' && t.state !== 'review') || !t.workMessageId || t.epicId) throw new UserError(L('Essa tarefa não está em andamento com um agente.', 'This task is not in progress with an agent.'))
  db.saveTask({ ...t, state: undefined, startedAt: undefined, workMessageId: undefined, startedBy: undefined, progress: undefined, delivery: undefined, reviewStage: undefined, reviewRound: undefined, reviewNote: undefined, personOk: undefined, askedAt: undefined })
  emit({ type: 'tasks', for: owner })
}
