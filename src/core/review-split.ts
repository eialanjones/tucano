// Who checks what: the list of checkers (checkersIn: Settings.boardCheckers, or the two reviewers of before) shares the
// deliveries by what each one checks. Decided once, when work is handed in (src/core/delivery-route.ts).
import { checkersIn, type BoardChecker } from '../shared/board-now'
import { bossOf } from '../shared/org'
import { isTeam, type Agent, type Person, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import type { Db } from './db'
import type { DeliveryDeps } from './delivery'
import { ALIASES, WATCHED_REPOS } from './train-prs'

const MORE_SITES = ['agendafy', 'opnform'] // cited in deliveries, not followed by pr-watch
const LINK_RE = /github\.com\/[\w.-]+\/([\w.-]+)\/pull\/\d+\S*/gi

// Which kinds of pull request a text cites: links, "web PR #931", "owner/repo#12", "Backend: PR 12", "#907 do backend". A lone "#907" is none.
export function citedKinds(text: string): { backend: boolean; site: boolean } {
  // Built here, not at load: train-prs sits on an import cycle.
  const names = [...Object.keys(WATCHED_REPOS), ...Object.keys(ALIASES), ...MORE_SITES]
  const name = `(${names.sort((a, b) => b.length - a.length).map((n) => n.replace(/\./g, '\\.')).join('|')})`
  const before = new RegExp(`(?<![\\w.-])(?:[\\w.-]+/)?${name}[\\s:*\`(\\u2013\\u2014-]*(?:\\bPRs?\\b[\\s:*\`(]*)?$`, 'i')
  const after = new RegExp(`^\\s*(?:\\(\\s*|(?:d[oea]s?|no|na|in|on|of)\\s+(?:the\\s+)?)${name}(?![\\w-])`, 'i')
  const out = { backend: false, site: false }
  const add = (cited: string): void => {
    const repo = ALIASES[cited.toLowerCase()] ?? cited.toLowerCase()
    if (repo === 'backend') out.backend = true
    else if (WATCHED_REPOS[repo] || MORE_SITES.includes(repo)) out.site = true
  }
  const rest = text.replace(LINK_RE, (_all: string, repo: string) => (add(repo), ' | '))
  for (const m of rest.matchAll(/(?:#|\bPRs?\s+)\d+(?!\w)/gi)) {
    // Both sides count: "Ajuste no web: #1109 do backend" has a backend PR.
    for (const cited of [before.exec(rest.slice(0, m.index))?.[1], after.exec(rest.slice(m.index + m[0].length))?.[1]]) if (cited) add(cited)
  }
  return out
}

type Listed = Pick<Settings, 'boardCheckers' | 'rhythmReviewer' | 'rhythmSiteReviewer'>

// An agent that can still check: there, on the team and not archived.
export function liveAgent(db: Db, id: string | null | undefined): Agent | undefined {
  const a = typeof id === 'string' ? db.agent(id) : undefined
  return a && !a.archived && isTeam(a) ? a : undefined
}

// A reviewer's own boss, when it is live, on the team (the one that checks what the reviewer itself hands in).
export const bossOfReviewer = (db: Db, reviewer: Agent | undefined): Agent | undefined => {
  const boss = reviewer ? bossOf(db.agents(), reviewer) : undefined
  return boss && !boss.archived && isTeam(boss) ? boss : undefined
}

// Who checks what `agent` hands in, as known when the work starts (the kind of work isn't): the first on the list the
// owner sees that isn't the author; an author on the list with no one else goes to its boss. None leaves it to the person.
// Until the list is saved: the first reviewer, and either of the two reviewers goes to its boss.
export function checkerFor(db: Db, settings: Listed, agent: Agent | undefined, owner?: Person): Agent | undefined {
  const list = checkersIn(settings)
  const listed = list.some((c) => c.id === agent?.id)
  const sees = (a: Agent): boolean => !owner || agentsFor(db, owner, [a]).length > 0
  const boss = (): Agent | undefined => {
    const b = listed ? bossOfReviewer(db, agent) : undefined
    return b && sees(b) ? b : undefined
  }
  if (!settings.boardCheckers) {
    const first = liveAgent(db, list[0]?.id)
    return !first ? undefined : listed ? boss() : first
  }
  for (const c of list) {
    const a = liveAgent(db, c.id)
    if (a && a.id !== agent?.id && sees(a)) return a
  }
  return boss()
}

// Gives each delivery on a checker's desk to the one it belongs to. Tasks of one owner handed in together get one
// decision, so they stay in one request. A backend PR goes to who checks the backend, only site PRs to who checks sites,
// none to anyone; of those, to whoever has fewer waiting, and in a tie to the one whose last delivery is oldest.
// No one for the kind: an author on the list goes to its boss, any other delivery to the person.
export function splitReviews(deps: DeliveryDeps, tasks: Task[], again: boolean): Task[] {
  const settings = deps.settings?.()
  if (again || !settings) return tasks
  const { db } = deps
  const saved = !!settings.boardCheckers
  const all = checkersIn(settings)
  const list = all.flatMap((c): (BoardChecker & { agent: Agent })[] => {
    const agent = liveAgent(db, c.id)
    return agent ? [{ ...c, agent }] : []
  })
  // The two reviewers of before share only when both are there.
  if (!all.length || (!saved && list.length < 2)) return tasks
  const listed = new Set(all.map((c) => c.id))
  const byOwner = new Map<string, Task[]>()
  // Before the list is saved only the first reviewer's deliveries move; after, those of anyone on it (one chosen by hand or a head stays).
  for (const t of tasks) if (t.reviewerAgentId && (saved ? listed.has(t.reviewerAgentId) : t.reviewerAgentId === all[0]!.id)) byOwner.set(t.owner, [...(byOwner.get(t.owner) ?? []), t])
  let waiting: Map<string, number> | undefined // read once, and only when there is a choice to make
  const turns = new Map<string, number>() // the order each got one in this call
  let turn = 0
  const moved = new Map<string, Partial<Task>>()
  const give = (group: Task[], patch: Partial<Task>): void => {
    for (const t of group) moved.set(t.id, patch)
  }
  for (const [ownerId, group] of byOwner) {
    const owner = db.person(ownerId)
    if (!owner) continue
    const sees = (a: Agent): boolean => agentsFor(db, owner, [a]).length > 0
    const sentBack = group.find((t) => t.reviewRound)
    let eligible = list
    if (saved) {
      // Work already sent back stays with its reviewer, and the others with it.
      if (sentBack) {
        give(group, { reviewerAgentId: sentBack.reviewerAgentId })
        continue
      }
      eligible = list.filter((c) => sees(c.agent) && !group.some((t) => t.agentId === c.id))
    } else if (sentBack || group.some((t) => t.agentId === list[1]!.id) || !sees(list[1]!.agent)) continue
    const cited = citedKinds(group.map((t) => `${t.title}\n${t.delivery?.text ?? ''}`).join('\n\n'))
    const kind = cited.backend ? 'backend' : cited.site ? 'sites' : undefined
    const pool = eligible.filter((c) => !kind || c.part === 'all' || c.part === kind).map((c) => c.id)
    if (!pool.length) {
      const author = group.map((t) => (t.agentId && listed.has(t.agentId) ? db.agent(t.agentId) : undefined)).find((a) => !!a)
      const boss = bossOfReviewer(db, author)
      give(group, boss && sees(boss) ? { reviewerAgentId: boss.id } : { reviewerAgentId: undefined, personOk: true })
      continue
    }
    let to = pool[0]!
    if (pool.length > 1) {
      waiting ??= db.reviewsWaiting()
      const last = db.latestDeliveries(pool)
      to = [...pool].sort((a, b) => (waiting!.get(a) ?? 0) - (waiting!.get(b) ?? 0) || (turns.get(a) ?? 0) - (turns.get(b) ?? 0) || (last.get(a) ?? 0) - (last.get(b) ?? 0))[0]!
    }
    turns.set(to, ++turn)
    waiting?.set(to, (waiting.get(to) ?? 0) + group.length)
    give(group, { reviewerAgentId: to })
  }
  return tasks.map((t) => (moved.has(t.id) ? { ...t, ...moved.get(t.id) } : t))
}
