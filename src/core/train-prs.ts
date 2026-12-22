// Which pull requests a prepared card waits for ("Preparado"), and the release agent's `trem_saiu` matched against
// them. A release goes up for everyone, so the PRs are matched on every person's board; the wake goes to each card's
// own agent, in its own owner's thread (wakeClock). Cards on other people's boards show up in the reply only as counts.
import { L } from '../shared/lang'
import { carriedBack, onTrain, prLabel } from '../shared/board-work'
import type { Task, TrainPr } from '../shared/types'
import type { Db } from './db'
import { findTask, notFound, taskRef } from './board-sight'
import { MAX_WHAT, trainLeft } from './board-train'
import type { DeliveryDeps } from './delivery'

// These repos go up by themselves at merge (the backend deploys on push), so no card waits for the train on them.
export const DIRECT_DEPLOY: ReadonlySet<string> = new Set(['backend'])

const ALIASES: Record<string, string> = { 'mentorfy-web-nextjs': 'web', 'mentorfy2.0-aluno': 'aluno', 'mentorfy-backend': 'backend', back: 'backend', api: 'backend' }
const URL_RE = /github\.com\/[^/\s]+\/([^/\s#?]+)\/pull\/(\d+)/i
// "web #718", "web 718", "PR web #718", "web PR #718", "owner/repo#718"; "pr" alone is never the repo.
const REF_RE = /^(?:pr\s+)?(?:[\w.-]+\/)?(?!pr\s)([\w.-]+?)(?:\s+pr)?(?:\s*#\s*|\s+)(\d+)$/i

// "web #718", "web#718", "owner/mentorfy-web-nextjs#718" or a GitHub PR link; `raw` is an array or one text (commas split it).
export function parsePrs(raw: unknown): { prs: TrainPr[]; bad: string[] } {
  const items = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,;\n]/) : []).map((x) => String(x).trim()).filter(Boolean)
  const prs: TrainPr[] = []
  const bad: string[] = []
  for (const s of items) {
    const m = URL_RE.exec(s) ?? REF_RE.exec(s)
    const n = m ? Number(m[2]) : 0
    if (!m || !n || m[1]!.toLowerCase() === 'pr') {
      bad.push(s.slice(0, 60))
      continue
    }
    const name = m[1]!.toLowerCase()
    const repo = ALIASES[name] ?? name
    if (!prs.some((p) => p.repo === repo && p.n === n)) prs.push({ repo, n })
  }
  return { prs, bad }
}

const same = (a: TrainPr, b: TrainPr): boolean => a.repo === b.repo && a.n === b.n
const words = (prs: TrainPr[]): string => prs.map(prLabel).join(', ')

// `andamento_tarefa` with depende_de trem: the PRs the card waits for (only the ones that wait for the train), and
// the lines to add to the reply. An error when `prs` is missing or only holds PRs that go up by themselves.
export function trainPrsFor(db: Db, task: Task, raw: unknown): { wait: TrainPr[]; notes: string; error?: string } {
  const { prs, bad } = parsePrs(raw)
  if (!prs.length) return { wait: [], notes: '', error: L('core.trainPrs.needsPrs', { hasBad: bad.length > 0, bad: bad.join(', ') }) }
  // A mistyped PR is reported even when others are fine: it must not be dropped in silence.
  if (bad.length) return { wait: [], notes: '', error: L('core.trainPrs.badPrs', { bad: bad.join(', ') }) }
  const wait = prs.filter((p) => !DIRECT_DEPLOY.has(p.repo))
  const direct = prs.filter((p) => DIRECT_DEPLOY.has(p.repo))
  if (!wait.length) return { wait, notes: '', error: L('core.trainPrs.allDirect', { prs: words(direct) }) }
  const notes: string[] = []
  if (direct.length) notes.push(L('core.trainPrs.directPart', { waited: words(wait), direct: words(direct) }))
  for (const o of db.tasks(task.owner)) {
    if (o.id === task.id || !onTrain(o)) continue
    const shared = wait.filter((p) => o.progress?.prs?.some((q) => same(p, q)))
    if (shared.length) notes.push(L('core.trainPrs.duplicate', { taskRef: taskRef(o), title: o.title, agent: (o.agentId ? db.agent(o.agentId)?.name : undefined) ?? L('core.boardWait.agent'), prs: words(shared) }))
  }
  return { wait, notes: notes.length ? `\n\n${notes.join('\n')}` : '' }
}

// `trem_saiu` (an agent): `prs` wakes the cards (on any board) whose waited PRs are all live now; a card with more sites
// stays in Preparado with the live ones removed. `tarefas` (refs on the served board) still works, alone or with prs.
export function trainLeftByAgent(deps: DeliveryDeps, ownerId: string, args: Record<string, unknown>, now = Date.now()): { reply: string; error?: boolean } {
  const { db } = deps
  const what = typeof args['subiu'] === 'string' ? args['subiu'].replace(/\s+/g, ' ').trim().slice(0, MAX_WHAT) : ''
  if (!what) return { reply: L('core.boardTrain.sayInSubiuWhatWentUp'), error: true }
  const { prs: given, bad } = parsePrs(args['prs'])
  if (bad.length) return { reply: L('core.trainPrs.badPrs', { bad: bad.join(', ') }), error: true }
  const refs = Array.isArray(args['tarefas']) ? args['tarefas'] : []
  if (!given.length && !refs.length) return { reply: L('core.trainPrs.needsPrsOrTasks'), error: true }
  const owners = [...new Set([ownerId, ...db.people().map((p) => p.id)])]
  const boards = owners.map((o) => ({ owner: o, tasks: db.tasks(o) }))
  const mine = boards.find((b) => b.owner === ownerId)!.tasks
  const live = given.filter((p) => !DIRECT_DEPLOY.has(p.repo))
  if (!boards.some((b) => b.tasks.some(onTrain))) return { reply: L('core.boardTrain.noTaskIsWaitingForTheTrain'), error: true }

  // Explicit references: only the served board.
  const wake = new Map<string, string[]>() // owner -> task ids to call
  const add = (t: Task): void => void wake.set(t.owner, [...(wake.get(t.owner) ?? []), t.id])
  const explicit = new Set<string>()
  const problems: string[] = []
  for (const ref of refs) {
    const t = findTask(mine, ref)
    if (!t) problems.push(`"${String(ref)}": ${notFound(mine, ref)}`)
    else if (!onTrain(t)) problems.push(L('core.boardTrain.titleIsNotWaitingForTheTrain', { title: t.title }))
    else if (!explicit.has(t.id)) {
      explicit.add(t.id)
      add(t)
    }
  }
  if (problems.length) return { reply: problems.join('\n'), error: true }

  // PRs: every board. All of a card's waited PRs live: call it; some: it stays, with those removed.
  const matched: TrainPr[] = []
  const partial: Task[] = []
  const partialLeft = new Map<string, TrainPr[]>()
  const changed = new Set<string>()
  for (const b of boards) {
    for (const t of b.tasks) {
      const waited = onTrain(t) ? t.progress?.prs : undefined
      if (!waited?.length) continue
      const now_ = waited.filter((p) => live.some((q) => same(p, q)))
      matched.push(...now_)
      if (!now_.length || explicit.has(t.id)) continue
      if (now_.length === waited.length) {
        add(t)
      } else {
        const left = waited.filter((p) => !now_.some((q) => same(p, q)))
        db.saveTask({ ...t, progress: { ...t.progress!, prs: left } })
        changed.add(t.owner)
        partial.push(t)
        partialLeft.set(t.id, left)
      }
    }
  }
  const called: Task[] = []
  let failed = 0
  for (const [o, ids] of wake) {
    const r = trainLeft(deps, o, what, ids, 'board', now)
    called.push(...r.called)
    failed += r.failed
  }
  // A card whose work is live but that could not be called would stay in Preparado: its release is not announced again,
  // so the wait is over and the card goes back to Doing.
  const calledIds = new Set(called.map((t) => t.id))
  let back = 0
  for (const id of [...wake.values()].flat()) {
    if (calledIds.has(id)) continue
    const it = db.task(id)
    if (!it || !onTrain(it)) continue
    db.saveTask({ ...it, progress: { ...carriedBack(it.progress), text: it.progress?.text ?? '', at: now } })
    changed.add(it.owner)
    back++
  }
  for (const o of changed) deps.emit({ type: 'tasks', for: o })

  const mineOnly = (ts: Task[]): Task[] => ts.filter((t) => t.owner === ownerId)
  const others = (ts: Task[]): number => ts.filter((t) => t.owner !== ownerId).length
  const list = (ts: Task[], extra?: (t: Task) => string): string => ts.slice(0, 40).map((t) => `[${taskRef(t)}] ${t.title}${extra ? extra(t) : ''}`).join('; ')
  const calledMine = mineOnly(called)
  // Nobody of this board was called but others were: one sentence, not "Ninguém foi chamado" followed by "E mais N".
  const onlyOthers = calledMine.length === 0 && others(called) > 0
  const lines = [onlyOthers ? L('core.trainPrs.onlyOthersCalled', { count: others(called), hasFailed: failed > 0, failed }) : L('core.boardTrain.calledCountAgentsToCheck', { count: calledMine.length, names: list(calledMine), hasFailed: failed > 0, failed })]
  if (others(called) && !onlyOthers) lines.push(L('core.trainPrs.othersCalled', { count: others(called) }))
  if (back) lines.push(L('core.trainPrs.backToDoing', { count: back }))
  if (partial.length) lines.push(L('core.trainPrs.partial', { list: list(mineOnly(partial), (t) => ` (${L('core.trainPrs.stillMissing', { prs: words(partialLeft.get(t.id)!) })})`), hasMine: mineOnly(partial).length > 0, others: others(partial) }))
  const unmatched = live.filter((p) => !matched.some((q) => same(p, q)))
  if (unmatched.length) lines.push(L('core.trainPrs.unmatched', { prs: words(unmatched) }))
  const old = mine.filter((t) => onTrain(t) && !t.progress?.prs?.length && !explicit.has(t.id))
  if (old.length) lines.push(L('core.trainPrs.oldCards', { list: list(old) }))
  // A release whose PRs have no card waiting is fine: only a call by reference that reached no one is an error.
  const nothing = !called.length && !partial.length && !given.length && !back
  return { reply: lines.join('\n'), error: nothing }
}
