// Two reviewers share the deliveries: the primary (Settings.rhythmReviewer, backend) and an optional second one for sites
// and apps (rhythmSiteReviewer). Decided once, when work is handed in (src/core/delivery-route.ts).
import { isTeam, type Agent, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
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

// Moves to the site reviewer the deliveries that are theirs. Tasks of one owner handed in together get one decision, so
// they stay in one request. Any backend PR keeps them with the primary; no PR goes to whoever has fewer waiting, and in a tie to the one who did not get the last.
export function splitReviews(deps: DeliveryDeps, tasks: Task[], again: boolean): Task[] {
  const settings = deps.settings?.()
  const primaryId = settings?.rhythmReviewer
  const siteId = settings?.rhythmSiteReviewer
  if (again || !primaryId || !siteId || primaryId === siteId) return tasks
  const { db } = deps
  const live = (id: string): Agent | undefined => {
    const a = db.agent(id)
    return a && !a.archived && isTeam(a) ? a : undefined
  }
  const site = live(siteId)
  if (!site || !live(primaryId)) return tasks
  const byOwner = new Map<string, Task[]>()
  for (const t of tasks) if (t.reviewerAgentId === primaryId) byOwner.set(t.owner, [...(byOwner.get(t.owner) ?? []), t])
  let waiting: Map<string, number> | undefined // read once, and only for a delivery that cites no PR
  let last: string | undefined
  const moved = new Set<string>()
  for (const [ownerId, group] of byOwner) {
    const owner = db.person(ownerId)
    // One already sent back stays with the primary, and the others with it.
    if (!owner || group.some((t) => t.reviewRound || t.agentId === siteId) || !agentsFor(db, owner, [site]).length) continue
    const cited = citedKinds(group.map((t) => `${t.title}\n${t.delivery?.text ?? ''}`).join('\n\n'))
    let toSite = cited.site && !cited.backend
    if (!cited.site && !cited.backend) {
      waiting ??= db.reviewsWaiting()
      const ahead = (waiting.get(siteId) ?? 0) - (waiting.get(primaryId) ?? 0)
      toSite = ahead ? ahead < 0 : (last ?? db.lastReviewer(primaryId, siteId)) === primaryId
    }
    const to = toSite ? siteId : primaryId
    last = to
    waiting?.set(to, (waiting.get(to) ?? 0) + group.length)
    if (toSite) for (const t of group) moved.add(t.id)
  }
  return tasks.map((t) => (moved.has(t.id) ? { ...t, reviewerAgentId: siteId } : t))
}
