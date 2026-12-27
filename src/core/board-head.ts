// `arrumar_quadro` for a sector head (src/shared/org.ts headsOf): the head doesn't suggest, it changes the board of
// the person it works for in the same call, and the reply carries the card already applied, with Desfazer. It never
// deletes a row: closing keeps the task, with why as its result. Other agents keep src/core/board-sight.ts's card.
import { L, locale } from '../shared/lang'
import { UserError } from '../shared/errors'
import { carriedBack, isPause } from '../shared/board-work'
import { headsOf } from '../shared/org'
import { boardItemKey, isTeam, MAX_TASK_NOTES, MAX_TASK_RESULT, type Agent, type BoardAction, type BoardCard, type BoardItem, type Person, type Task, type TaskInput, type WorkProgress } from '../shared/types'
import { ARRUMAR_QUADRO, findTask, MAX_BOARD_ITEMS, notFound, taskRef, tidyable } from './board-sight'
import { blockerError, handOver, MAX_ABOUT } from './board-wait'
import { unblocked } from './board-order'
import type { Db } from './db'
import { afterAccept, nudgeWork, releaseDependents, type DeliveryDeps } from './delivery'
import type { ToolDef } from './gateway'
import { blockerOf, taskLinks } from './goals'
import { closeTaskNotices } from './human-tasks'
import { cleanTaskText, cleanTaskTitle } from './task-tools'

const MAX_NOTE = 600
const ACTIONS: Record<string, BoardAction> = { feita: 'done', repetida: 'duplicate', sem_sentido: 'drop', outro_agente: 'reassign', titulo: 'retitle', depois_de: 'wait', nota: 'note' }
const CLOSING = new Set<BoardAction>(['done', 'duplicate', 'drop'])

export const isHead = (db: Db, agentId: string): boolean => headsOf(db.agents()).some((a) => a.id === agentId)

export const ARRUMAR_QUADRO_HEAD: ToolDef = {
  name: ARRUMAR_QUADRO.name,
  get description() {
    return L('core.boardHead.changesTheBoardAtOnce')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        itens: {
          type: 'array',
          description: L('core.boardHead.upToMaxboarditemsChanges', { maxBoardItems: MAX_BOARD_ITEMS }),
          items: {
            type: 'object',
            properties: {
              tarefa: { type: 'string', description: L('core.boardSight.taskReferenceAsVerQuadro') },
              acao: { type: 'string', enum: Object.keys(ACTIONS) },
              motivo: { type: 'string', description: L('core.boardSight.whyInOneSentenceItShowsOn') },
              prova: { type: 'string', description: L('core.boardSight.whereItShowsToBeTrueALink') },
              igual_a: { type: 'string', description: L('core.boardSight.forRepetidaTheReferenceOf') },
              para: { type: 'string', description: L('core.boardSight.forOutroAgenteTheHandleOr') },
              novo_titulo: { type: 'string', description: L('core.boardHead.forTituloTheNewTitle') },
              antes: { type: 'string', description: L('core.boardHead.forDepoisDeTheTaskThatComesFirst') },
              nota: { type: 'string', description: L('core.boardHead.forNotaTheText') }
            },
            required: ['tarefa', 'acao', 'motivo']
          }
        }
      },
      required: ['itens']
    }
  }
}

// Why a head can't do this to the task, or undefined.
function refusal(t: Task, action: BoardAction): string | undefined {
  if (action === 'reassign') return tidyable(t)
  if (t.routineId) return L('core.boardSight.routineWorksOnItTheRoutine')
  if (t.state === 'done') return L('core.boardSight.itIsDoneAlready')
  if (t.suggestedBy) return CLOSING.has(action) ? undefined : L('core.boardHead.suggestionCanOnlyBeClosed')
  if (t.state === 'review' && action !== 'retitle' && action !== 'note') return L('core.boardHead.inReviewOnlyTitleAndNote')
  return undefined
}

// Why `t` can't start (or stop) waiting on `blocker`, by the board's own rules for a person editing the link.
function linkRefusal(db: Db, t: Task, blocker: Task | undefined): string | undefined {
  if (blocker) {
    if (t.personId && !t.blockedBy) return L('core.index.personsTaskDoesNotWaitOn') // one already waiting may wait on another
    const why = blockerError(db, t, blocker)
    if (why) return why
  }
  try {
    const input: TaskInput = { title: t.title, blockedBy: blocker?.id ?? null }
    taskLinks(db, t.owner, t, input)
  } catch (e) {
    if (e instanceof UserError) return e.message
    throw e
  }
  return undefined
}

const noteLine = (agent: Agent, text: string, now: number): string => `${agent.name}, ${new Date(now).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })}: ${text}`
const withNote = (t: Task, line: string): string => (t.notes ? `${t.notes}\n${line}` : line)
const sameTitle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

function headProposal(db: Db, ownerId: string, head: Agent, args: Record<string, unknown>, pickable: Agent[], now: number): { proposal?: BoardCard; error?: string } {
  const raw = Array.isArray(args['itens']) ? (args['itens'] as unknown[]) : []
  if (!raw.length) return { error: L('core.boardSight.itemsItensAreMissingEach') }
  if (raw.length > MAX_BOARD_ITEMS) return { error: L('core.boardHead.tooManyChanges', { rawCount: raw.length, maxBoardItems: MAX_BOARD_ITEMS }) }
  const tasks = db.tasks(ownerId)
  const items: BoardItem[] = []
  const problems: string[] = []
  for (const r of raw) {
    const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
    const t = findTask(tasks, o['tarefa'])
    if (!t) {
      problems.push(`"${typeof o['tarefa'] === 'string' ? o['tarefa'] : '?'}": ${notFound(tasks, o['tarefa'])}`)
      continue
    }
    const refuse = (why: string): void => void problems.push(`"${t.title}": ${why}`)
    const action = typeof o['acao'] === 'string' ? ACTIONS[o['acao']] : undefined
    if (!action) {
      refuse(L('core.boardHead.unknownAction', { actions: Object.keys(ACTIONS).join(', ') }))
      continue
    }
    const out = refusal(t, action)
    if (out) {
      refuse(out)
      continue
    }
    const why = cleanTaskText(o['motivo'], 300).replace(/\s+/g, ' ')
    if (!why) {
      problems.push(L('core.boardSight.titleTheReasonIsMissing', { title: t.title }))
      continue
    }
    if (items.some((i) => i.taskId === t.id && i.action === action)) continue
    const proof = cleanTaskText(o['prova'], 300).replace(/\s+/g, ' ')
    const item: BoardItem = { taskId: t.id, title: t.title, action, why, ...(proof ? { proof } : {}), ...(t.agentId ? { agentId: t.agentId } : {}) }
    if (action === 'duplicate') {
      const keep = findTask(tasks, o['igual_a'])
      if (!keep || keep.id === t.id || keep.state === 'done') {
        problems.push(L('core.boardSight.titleForRepetidaSayInIgual', { title: t.title }))
        continue
      }
      Object.assign(item, { keepId: keep.id, keepTitle: keep.title })
    } else if (action === 'reassign') {
      const para = typeof o['para'] === 'string' ? o['para'].trim().replace(/^@/, '').toLowerCase() : ''
      const to = para ? pickable.find((a) => a.handle.toLowerCase() === para || a.name.trim().toLowerCase() === para) : undefined
      if (!to) {
        const team = pickable.map((a) => `@${a.handle}`).join(', ')
        problems.push(L('core.boardSight.titleForOutroAgenteSayIn', { title: t.title, team, hasTeam: !!team }))
        continue
      }
      if (to.id === t.agentId) {
        problems.push(L('core.boardSight.titleNameAlreadyDoesIt', { title: t.title, name: to.name }))
        continue
      }
      Object.assign(item, { toAgentId: to.id, toAgentName: to.name })
    } else if (action === 'retitle') {
      const title = cleanTaskTitle(o['novo_titulo'])
      if (!title || title === t.title) {
        refuse(L('core.boardHead.sayTheNewTitle'))
        continue
      }
      if (tasks.some((x) => x.id !== t.id && x.state !== 'done' && sameTitle(x.title, title))) {
        refuse(L('core.goalManage.anotherTaskNewtitleAlready', { newTitle: title }))
        continue
      }
      item.newTitle = title
    } else if (action === 'wait') {
      const typed = typeof o['antes'] === 'string' ? o['antes'].trim() : ''
      const clear = !typed || ['nenhuma', 'nenhum', 'none'].includes(typed.toLowerCase())
      const blocker = clear ? undefined : findTask(tasks, typed)
      if (!clear && !blocker) {
        refuse(notFound(tasks, typed))
        continue
      }
      if (blocker?.id === t.blockedBy || (clear && !t.blockedBy)) {
        refuse(L('core.boardHead.nothingToChange'))
        continue
      }
      const no = linkRefusal(db, t, blocker)
      if (no) {
        refuse(no)
        continue
      }
      if (blocker) Object.assign(item, { beforeId: blocker.id, beforeTitle: blocker.title })
    } else if (action === 'note') {
      const note = cleanTaskText(o['nota'], MAX_NOTE).replace(/\s+/g, ' ')
      if (!note) {
        refuse(L('core.boardHead.sayTheNote'))
        continue
      }
      if (withNote(t, noteLine(head, note, now)).length > MAX_TASK_NOTES) {
        refuse(L('core.boardHead.noRoomForTheNote'))
        continue
      }
      item.note = note
    }
    items.push(item)
  }
  const closing = items.filter((i) => CLOSING.has(i.action))
  for (const i of closing) {
    if (items.some((x) => x !== i && x.taskId === i.taskId)) problems.push(L('core.boardHead.closingGoesAlone', { title: i.title }))
    // The task a repeated one points to can't also go: then nothing would be left of it.
    if (i.keepId && closing.some((x) => x.taskId === i.keepId)) problems.push(L('core.boardSight.titleTheTaskThatStaysKeeptitle', { title: i.title, keepTitle: i.keepTitle }))
  }
  if (problems.length) return { error: L('core.boardHead.nothingWasChangedFixThese', { problems: [...new Set(problems)].join('\n- ') }) }
  return { proposal: { kind: 'board', for: ownerId, items } }
}

type Applied = Pick<BoardCard, 'before' | 'after' | 'taskIds' | 'missed'>

// Changes what is still as the call found it possible to change; the rest is listed in `missed`.
function applyHead(deps: DeliveryDeps, p: BoardCard, head: Agent, now: number): Applied {
  const { db, emit } = deps
  const before = new Map<string, Task>()
  const keep = (t: Task): void => void (before.has(t.id) || before.set(t.id, t))
  const changed = new Set<string>()
  const missed: string[] = []
  const people = new Set<string>()
  const freed: Task[] = []
  // What closing or unlinking frees is seen to once all is changed: nothing starts for a step this same card goes on to close.
  const stopped: string[] = []
  const release: (() => void)[] = []
  // Edits first: a closing in the same call must not get in their way.
  for (const i of [...p.items].sort((a, b) => Number(CLOSING.has(a.action)) - Number(CLOSING.has(b.action)))) {
    const t = db.task(i.taskId)
    const stays = i.keepId ? db.task(i.keepId) : undefined
    const blocker = i.beforeId ? db.task(i.beforeId) : undefined
    const to = i.toAgentId ? db.agent(i.toAgentId) : undefined
    const line = i.note ? noteLine(head, i.note, now) : ''
    if (
      !t || t.owner !== p.for || refusal(t, i.action) ||
      (i.action === 'duplicate' && (!stays || stays.owner !== p.for || stays.state === 'done')) ||
      (i.action === 'reassign' && (!to || !isTeam(to) || t.agentId === to.id)) ||
      (i.action === 'wait' && ((i.beforeId && !blocker) || linkRefusal(db, t, blocker))) ||
      (i.action === 'note' && withNote(t, line).length > MAX_TASK_NOTES)
    ) {
      missed.push(boardItemKey(i))
      continue
    }
    keep(t)
    changed.add(t.id)
    if (t.personId) people.add(t.personId)
    if (i.action === 'retitle') db.saveTask({ ...t, title: i.newTitle! })
    else if (i.action === 'note') db.saveTask({ ...t, notes: withNote(t, line) })
    else if (i.action === 'reassign') db.saveTask({ ...t, agentId: i.toAgentId })
    else if (i.action === 'wait') {
      const { blockedBy: _was, progress, ...rest } = t
      let next: WorkProgress | undefined = progress
      // A wait on a task follows the link: renamed to the new one, or gone with it.
      if (progress?.kind === 'task') {
        if (blocker) next = { ...progress, about: blocker.title.slice(0, MAX_ABOUT) }
        else if (t.state === 'doing') {
          next = { ...carriedBack(progress), text: progress.text, at: now }
          if (t.workMessageId) freed.push(t)
        } else {
          const { kind: _k, about: _a, rounds: _r, since: _s, ...plain } = progress
          next = plain
        }
      }
      db.saveTask({ ...rest, ...(blocker ? { blockedBy: blocker.id } : {}), ...(next ? { progress: next } : {}) })
      if (!blocker) stopped.push(t.id)
    } else release.push(close(deps, t, i, head, now, keep, stays))
  }
  if (!changed.size) throw new UserError(L('core.boardSight.thoseTasksChangedOrAlready'))
  for (const free of release) free()
  unblocked(deps, stopped, now)
  for (const t of freed) {
    try {
      nudgeWork(deps, db.task(t.id) ?? t, L('core.boardHead.noLongerWaits', { title: t.title, name: head.name }), { kind: 'other', by: 'board' })
    } catch (e) {
      console.error('[board-head]', t.id, e)
    }
  }
  emit({ type: 'tasks', for: p.for })
  for (const id of people) emit({ type: 'tasks', for: id })
  const after = [...before.keys()].map((id) => db.task(id)).filter((t): t is Task => !!t)
  return { before: [...before.values()], after, taskIds: [...changed], ...(missed.length ? { missed } : {}) }
}

// Closes as done, saying why. What waited on it is kept first, to put back on undo; returns what frees it.
function close(deps: DeliveryDeps, t: Task, i: BoardItem, head: Agent, now: number, keep: (t: Task) => void, stays: Task | undefined): () => void {
  const { db } = deps
  const why =
    i.action === 'duplicate'
      ? L('core.boardHead.repeatedOf', { ref: taskRef(stays!), title: stays!.title, why: i.why })
      : i.action === 'drop'
        ? L('core.boardHead.noLongerMakesSense', { why: i.why })
        : i.why
  // An epic's task closed is an accepted one, as when its person marks it done by hand.
  const accepts = !!t.epicId && !t.suggestedBy
  const closed: Task = {
    ...t,
    state: 'done',
    doneAt: now,
    result: cleanTaskText([why, i.proof].filter(Boolean).join('\n'), MAX_TASK_RESULT),
    // A suggestion turned down leaves its epic, or it would count there as accepted work.
    ...(t.suggestedBy ? { suggestedBy: undefined, acceptedFrom: t.suggestedBy, epicId: undefined } : {}),
    ...(t.progress ? { progress: { ...t.progress, back: undefined } } : {}),
    ...(accepts ? { acceptedAt: now, acceptedBy: head.id } : {})
  }
  // The order holds: what waited on a repeated task now waits on the one that stays, and what waited on a task no
  // longer needed waits on what held it. Only what is left with nothing before it is released below.
  const next = i.action === 'duplicate' ? stays : i.action === 'drop' ? blockerOf(db, t) : undefined
  // A pause also holds other boards' cards, and in any state: they follow it too.
  if (isPause(t) && next) handOver(db, deps.emit, t, next, keep)
  for (const other of db.tasks(t.owner)) {
    if (other.blockedBy !== t.id || other.state === 'done') continue
    keep(other)
    if (!next || next.id === other.id || linkRefusal(db, other, next)) continue
    const { progress } = other
    db.saveTask({ ...other, blockedBy: next.id, ...(progress?.kind === 'task' ? { progress: { ...progress, about: next.title.slice(0, MAX_ABOUT) } } : {}) })
  }
  db.saveTask(closed)
  if (i.action === 'duplicate') db.setTaskClosedAs(t.id, 'repeated')
  closeTaskNotices(db, t, now)
  return () => void (accepts ? afterAccept(deps, closed, head.id) : releaseDependents(deps, closed))
}

function changeLine(i: BoardItem): string {
  const what =
    i.action === 'retitle' ? L('core.boardHead.renamedTo', { title: i.newTitle })
      : i.action === 'wait' ? (i.beforeTitle ? L('core.boardHead.nowAfter', { title: i.beforeTitle }) : L('core.boardHead.waitsOnNothing'))
        : i.action === 'note' ? L('core.boardHead.noteAdded')
          : i.action === 'reassign' ? L('core.boardHead.nowWith', { name: i.toAgentName })
            : L('core.boardHead.closedAsDone')
  return `- "${i.title}": ${what}`
}

// The head's call, start to end: the card as applied (the caller puts it on the reply), and what the head reads.
export function tidyAsHead(deps: DeliveryDeps, owner: Person, head: Agent, args: Record<string, unknown>, pickable: Agent[], now = Date.now()): { reply: string; card?: BoardCard; count?: number } {
  const made = headProposal(deps.db, owner.id, head, args, pickable, now)
  if (!made.proposal) return { reply: made.error! }
  const p = made.proposal
  let done: Applied
  try {
    done = applyHead(deps, p, head, now)
  } catch (e) {
    if (e instanceof UserError) return { reply: e.message }
    throw e
  }
  const missed = new Set(done.missed)
  const changed = p.items.filter((i) => !missed.has(boardItemKey(i))).map(changeLine).join('\n')
  const left = p.items.filter((i) => missed.has(boardItemKey(i))).map((i) => `"${i.title}"`).join(', ')
  return {
    reply: L('core.boardHead.changedOnNamesBoard', { name: owner.name, changed, hasLeft: !!left, left }),
    card: { ...p, ...done, state: 'applied', auto: true, appliedId: done.taskIds![0] },
    count: done.taskIds!.length
  }
}
