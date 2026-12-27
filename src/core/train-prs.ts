// Which pull requests a prepared card waits for ("Preparado"), and the release agent's `trem_saiu` matched against
// them. A release goes up for everyone, so the PRs are matched on every person's board; the wake goes to each card's
// own agent, in its own owner's thread (wakeClock). Cards on other people's boards show up in the reply only as counts.
// What was announced live is remembered (src/core/prs-live.ts): a card may start waiting for it afterwards.
import { L } from '../shared/lang'
import { carriedBack, clockWords, onTrain, prLabel, stuckWait } from '../shared/board-work'
import type { Task, TrainPr } from '../shared/types'
import type { Db } from './db'
import { liveWork, openOn, queuedFor, type Live } from './board-return'
import { findTask, notFound, taskRef } from './board-sight'
import { callToCheck, MAX_WHAT, trainLeft } from './board-train'
import type { DeliveryDeps } from './delivery'
import { followed, prsOf } from './pr-cards'
import { livePrs, loadSeen, markTold, rememberLive } from './prs-live'

// These repos go up by themselves at merge, so no card waits for the train on them.
export const DIRECT_DEPLOY: ReadonlySet<string> = new Set(['agendafy'])

export const ALIASES: Record<string, string> = { 'mentorfy-web-nextjs': 'web', 'mentorfy2.0-aluno': 'aluno', 'mentorfy-backend': 'backend', back: 'backend', api: 'backend' }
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

// The repos whose pull requests the app follows while a card waits (src/core/pr-watch.ts): short name -> the one on
// GitHub, of Mentorfy-Team unless said here. Backend and web numbers overlap, so a PR is always shown with its repo.
export const WATCHED_REPOS: Readonly<Record<string, string>> = { web: 'mentorfy-web-nextjs', aluno: 'mentorfy2.0-aluno', backend: 'mentorfy-backend', 'new-dash': 'new-dash', 'brand-studio': 'brand-studio', 'mentoria-app': 'mentoria-app', agendafy: 'agendafy' }
const PR_OWNER = 'Mentorfy-Team'
const OTHER_OWNERS: Readonly<Record<string, string>> = { agendafy: 'rafael-sant-ana' }
export const githubRepo = (short: string): { owner: string; repo: string } => ({ owner: OTHER_OWNERS[short] ?? PR_OWNER, repo: WATCHED_REPOS[short]! })

const NAME = `(${[...Object.keys(WATCHED_REPOS), ...Object.keys(ALIASES)].sort((a, b) => b.length - a.length).map((n) => n.replace(/\./g, '\\.')).join('|')})`
const ANY_REPO_RE = new RegExp(`(?<![\\w-])${NAME}(?![\\w-])`, 'i')
// Right before the number: "web #", "web PR #", "owner/repo#". After it: "#907 do backend", "#907 (web)".
const BEFORE_RE = new RegExp(`(?<![\\w.-])(?:[\\w.-]+/)?${NAME}(?:\\s+PRs?)?\\s*$`, 'i')
const AFTER_RE = new RegExp(`^\\s*(?:\\(\\s*|(?:d[oea]s?|no|na|in|on|of)\\s+(?:the\\s+)?)${NAME}(?![\\w-])`, 'i')
// What may stand between two numbers of one list: "#931, #937 e o #941".
const GLUE_RE = /^(?:[\s,/+&]|\b(?:e|ou|and|or|o|a|os|as|PRs?)\b)*$/i
const LINK_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\S*/gi

// What may come right before a lone number that is the backend's: an article, preposition or list word, or one about
// merging or reviewing. Anything else ("infra #12", "lote #2") may name something else.
const LEAD_RE = /^(?:o|a|os|as|um|uma|de|do|da|dos|das|no|na|em|para|pra|com|por|pelo|pela|e|ou|que|ok|the|of|on|for|to|and|or|with|by|merg\w*|mescl\w*|revis\w*|aprov\w*|review\w*|approv\w*)$/i
const unaccented = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
// `before`: what leads to the number. The start, punctuation, such a word or the reviewer's name.
function leadsBare(before: string, reviewer: string): boolean {
  const word = /([\p{L}\p{N}_-]+)\s*$/u.exec(before.replace(/(?:\b(?:PRs?|pull requests?)\s*)+$/i, ''))?.[1]
  return !word || LEAD_RE.test(unaccented(word)) || unaccented(reviewer).split(/\s+/).includes(unaccented(word))
}

const shortName = (name: string): string => ALIASES[name.toLowerCase()] ?? name.toLowerCase()

// The PRs a sentence cites ("web #931 e #941", "backend #974 e o #970", a PR link). `#` is required, or "lote 2" would
// be a PR. `reviewer`: the wait is on them, so in a sentence that names no repo a lone "#907" is the backend's. `cut`:
// the sentence hit its length limit, so a number at its very end may be half a number. `unresolved`: something cited could not be told.
export function citedPrs(sentence: string, reviewer: string | undefined, cut: boolean): { prs: TrainPr[]; unresolved: boolean } {
  const prs: TrainPr[] = []
  let unresolved = false
  const add = (repo: string, n: number): void => {
    if (!prs.some((p) => p.repo === repo && p.n === n)) prs.push({ repo, n })
  }
  let linked = false
  const text = sentence.replace(LINK_RE, (all: string, owner: string, name: string, n: string, at: number) => {
    linked = true
    if (cut && at + all.length === sentence.length) {
      unresolved = true
      return ' | '
    }
    const repo = Object.keys(WATCHED_REPOS).find((r) => WATCHED_REPOS[r] === name.toLowerCase() && githubRepo(r).owner.toLowerCase() === owner.toLowerCase())
    if (repo) add(repo, Number(n))
    else unresolved = true
    return ' | '
  })
  const found: { n: number; repo?: string | undefined; after?: string | undefined; glued: boolean; lone: boolean }[] = []
  let end = 0
  let broken = false // the number before was another repo's: a list it starts is not ours either
  for (const m of text.matchAll(/#(\d+)(?!\w)/g)) {
    const before = text.slice(end, m.index)
    end = m.index + m[0].length
    if (cut && end === text.length) {
      unresolved = true
      break
    }
    const named = BEFORE_RE.exec(before)?.[1]
    const trailing = named ? undefined : AFTER_RE.exec(text.slice(end))?.[1]
    // "infra#12": another repo's, not a lone number.
    const other = !named && /[\w.-]$/.test(before) && !/\bPRs?$/i.test(before)
    if (other) {
      unresolved = true
      broken = true
      continue
    }
    const listed = GLUE_RE.test(before)
    const glued = !broken && found.length > 0 && listed
    const lone = broken && listed ? false : glued ? found.at(-1)!.lone : leadsBare(before, reviewer ?? '')
    broken &&= listed
    found.push({ n: Number(m[1]), repo: named && shortName(named), after: trailing && shortName(trailing), glued, lone })
  }
  // A list shares its repo: the one said before it carries forward, else the one said after it carries back.
  for (let i = 1; i < found.length; i++) if (found[i]!.glued) found[i]!.repo ??= found[i]!.after ?? found[i - 1]!.repo
  for (let i = found.length - 1; i >= 0; i--) {
    const f = found[i]!
    f.repo ??= f.after ?? (found[i + 1]?.glued ? found[i + 1]!.repo : undefined)
  }
  const bare = reviewer && !linked && !ANY_REPO_RE.test(text) ? 'backend' : undefined
  for (const f of found) {
    const repo = f.repo ?? (f.lone ? bare : undefined)
    if (repo && f.n) add(repo, f.n)
    else unresolved = true
  }
  return { prs, unresolved }
}

const same = (a: TrainPr, b: TrainPr): boolean => a.repo === b.repo && a.n === b.n
const words = (prs: TrainPr[]): string => prs.map(prLabel).join(', ')

// `andamento_tarefa` with depende_de trem: the PRs the card waits for (only the ones that wait for the train), and
// the lines to add to the reply. An error when `prs` is missing or holds nothing left to wait for: PRs that go up by
// themselves or were already announced live.
export function trainPrsFor(db: Db, task: Task, raw: unknown, now = Date.now()): { wait: TrainPr[]; notes: string; error?: string; again?: boolean } {
  const { prs, bad } = parsePrs(raw)
  if (!prs.length) return { wait: [], notes: '', error: L('core.trainPrs.needsPrs', { hasBad: bad.length > 0, bad: bad.join(', ') }) }
  // A mistyped PR is reported even when others are fine: it must not be dropped in silence.
  if (bad.length) return { wait: [], notes: '', error: L('core.trainPrs.badPrs', { bad: bad.join(', ') }) }
  const since = livePrs(db, now)
  const due = prs.filter((p) => !DIRECT_DEPLOY.has(p.repo))
  const direct = prs.filter((p) => DIRECT_DEPLOY.has(p.repo))
  if (!due.length) return { wait: due, notes: '', error: L('core.trainPrs.allDirect', { prs: words(direct) }) }
  // Told it was live and waiting for it again: it was not there (a wrong announcement, a rollback), so the agent is believed.
  const told = loadSeen(db)[task.id]
  const denied = (p: TrainPr): boolean => since[prLabel(p)] !== undefined && !!told?.includes(`${prLabel(p)}:live`)
  const wait = due.filter((p) => since[prLabel(p)] === undefined || denied(p))
  const out = due.filter((p) => !wait.includes(p))
  const announced = out.length ? clockWords(Math.max(...out.map((p) => since[prLabel(p)]!))) : ''
  if (out.length) markTold(db, task.id, out) // said here, so the PR watch does not say it again
  if (!wait.length) return { wait, notes: '', error: L('core.trainPrs.alreadyLive', { prs: words(out), since: announced }) }
  const notes: string[] = []
  if (out.length) notes.push(L('core.trainPrs.someLive', { prs: words(out), since: announced }))
  if (direct.length) notes.push(L('core.trainPrs.directPart', { waited: words(wait), direct: words(direct) }))
  for (const o of db.tasks(task.owner)) {
    if (o.id === task.id || !onTrain(o)) continue
    const shared = wait.filter((p) => o.progress?.prs?.some((q) => same(p, q)))
    if (shared.length) notes.push(L('core.trainPrs.duplicate', { taskRef: taskRef(o), title: o.title, agent: (o.agentId ? db.agent(o.agentId)?.name : undefined) ?? L('core.boardWait.agent'), prs: words(shared) }))
  }
  return { wait, notes: notes.length ? `\n\n${notes.join('\n')}` : '', again: wait.some(denied) }
}

// Cards still followed by the PR watch (the merge not read yet, or another PR was still open) that this release leaves
// with nothing to wait for. Only with a backend PR: a site's card is called at the merge. A PR the card's agent was already told is live calls no one again (a later release may carry
// it too), nor does a sentence that only mentions a PR announced before it was written. A card its agent is working on
// is left to the PR watch.
function followedNowLive(deps: DeliveryDeps, tasks: Task[], carried: TrainPr[], now: number): { task: Task; prs: TrainPr[] }[] {
  if (!carried.length) return []
  const { db } = deps
  const since = livePrs(db, now)
  const settings = deps.settings?.()
  const seen = loadSeen(db)
  let going: Live | undefined
  return tasks.filter((t) => followed(db, t)).flatMap((task) => {
    const { prs, unresolved, inferred } = prsOf(db, task, settings)
    if (unresolved || !prs.some((p) => p.repo === 'backend') || !prs.every((p) => since[prLabel(p)] !== undefined)) return []
    if (!prs.some((p) => carried.some((q) => same(p, q)) && !seen[task.id]?.includes(`${prLabel(p)}:live`) && (!inferred || since[prLabel(p)]! >= task.progress!.at))) return []
    going ??= liveWork(db, now)
    return openOn(going, task) || queuedFor(going.queued, task) !== undefined ? [] : [{ task, prs }]
  })
}

// Waits for a release: prepared, or its wait got stuck before the release came (it keeps its PRs).
const forRelease = (t: Task): boolean => onTrain(t) || (stuckWait(t) && t.progress?.kind === 'train' && !!t.progress.prs?.length)

// `trem_saiu` (an agent): `prs` wakes the cards (on any board) whose waited PRs are all live now; a card with more sites
// stays in Preparado with the live ones removed. `tarefas` (refs on the served board) still works, alone or with prs.
export function trainLeftByAgent(deps: DeliveryDeps, ownerId: string, args: Record<string, unknown>, now = Date.now()): { reply: string; error?: boolean } {
  const { db } = deps
  const { prs: given, bad } = parsePrs(args['prs'])
  const live = given.filter((p) => !DIRECT_DEPLOY.has(p.repo))
  // Remembered before anything can return: a card may start waiting for these after this call.
  rememberLive(db, live, now)
  const what = typeof args['subiu'] === 'string' ? args['subiu'].replace(/\s+/g, ' ').trim().slice(0, MAX_WHAT) : ''
  if (!what) return { reply: L('core.boardTrain.sayInSubiuWhatWentUp'), error: true }
  if (bad.length) return { reply: L('core.trainPrs.badPrs', { bad: bad.join(', ') }), error: true }
  const refs = Array.isArray(args['tarefas']) ? args['tarefas'] : []
  if (!given.length && !refs.length) return { reply: L('core.trainPrs.needsPrsOrTasks'), error: true }
  const owners = [...new Set([ownerId, ...db.people().map((p) => p.id)])]
  const boards = owners.map((o) => ({ owner: o, tasks: db.tasks(o) }))
  const mine = boards.find((b) => b.owner === ownerId)!.tasks
  const unparked = followedNowLive(deps, boards.flatMap((b) => b.tasks), live, now)
  if (!unparked.length && !boards.some((b) => b.tasks.some(forRelease))) return { reply: live.length ? L('core.trainPrs.recorded') : L('core.boardTrain.noTaskIsWaitingForTheTrain'), error: !given.length }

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
      const waited = forRelease(t) ? t.progress?.prs : undefined
      if (!waited?.length) continue
      const now_ = waited.filter((p) => live.some((q) => same(p, q)))
      matched.push(...now_)
      if (!now_.length || explicit.has(t.id)) continue
      if (now_.length === waited.length) {
        if (onTrain(t)) add(t)
        else unparked.push({ task: t, prs: waited })
      } else {
        markTold(db, t.id, now_)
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
    for (const t of r.called) markTold(db, t.id, t.progress?.prs ?? [])
  }
  for (const { task, prs } of unparked) {
    matched.push(...prs)
    const r = callToCheck(deps, [task], what, 'board', now)
    called.push(...r.called)
    failed += r.failed
    if (r.called.length) markTold(db, task.id, prs)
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
