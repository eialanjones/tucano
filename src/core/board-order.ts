// The order of a board's steps (Task.blockedBy): what happens when a wait ends. A person's task reaches them then
// (human-tasks.ts reachPerson). An agent's made to start by itself (Task.autoStart) is started the way claim() does,
// now or at the next chance (startWaiting, every minute). Nothing here reads a whole board.
import { boardNow, paceFor } from '../shared/board-now'
import { activeWork } from '../shared/board-work'
import { isFree } from '../shared/cards'
import { inQuietHours, isTeam, type Settings, type Task } from '../shared/types'
import { agentsFor } from './access-policy'
import { claim } from './board-claim'
import { liveWork, openOn, queuedFor, runningOn, type Live } from './board-return'
import { hoursLet } from './board-sight'
import type { DeliveryDeps } from './delivery'
import { load } from './dispatch'
import { isBlocked } from './goals'
import { reachPerson } from './human-tasks'

// Whether the agent has its hands on something: one task at a time, on whoever's board. A task it asked about and waits on
// is not in the way, and neither is one on the clock or waiting. One the dispatcher stopped asking, or is letting rest,
// gets nothing new.
function busy(deps: DeliveryDeps, settings: Settings, agentId: string, live: Live, now: number): boolean {
  const mem = load(deps.db).agents[agentId]
  if (mem?.stuck || (mem?.restUntil ?? 0) > now) return true
  return handsOn(deps, settings, agentId, live, now)
}
// Work that waits for the board's hours isn't in its hands.
const handsOn = (deps: DeliveryDeps, settings: Settings, agentId: string, live: Live, now: number): boolean =>
  deps.db.agentDoing(agentId).some((t) => runningOn(live, t) || queuedFor(live.queued, t) !== undefined || (activeWork(t, now) && !openOn(live, t) && hoursLet(settings, deps.db, t, now)))

// Starts what can start of `tasks` (free of any wait), one batch per agent and board; the rest stays in "A fazer", still
// to start by itself. 'now': something started.
export function startAuto(deps: DeliveryDeps, tasks: Task[], now = Date.now()): 'now' | 'later' {
  const { db } = deps
  // Only what is stored: none of what is read here has a default that says otherwise.
  const settings = deps.settings?.() ?? (db.getSettings({} as Omit<Settings, 'engines'>) as Settings)
  if (settings.paused || inQuietHours(settings.quietHours)) return 'later'
  const groups = new Map<string, Task[]>()
  for (const t of tasks) {
    if (!t.agentId || !isFree({ ...t, state: undefined }, [], now) || (t.cardId && db.board.card(t.cardId)?.archivedAt)) continue
    const key = `${t.owner}:${t.agentId}`
    const { blockedBy: _b, state: _s, ...free } = t
    groups.set(key, [...(groups.get(key) ?? []), free])
  }
  let live: Live | undefined
  let told: 'now' | 'later' = 'later'
  const n = boardNow(settings, now)
  for (let list of groups.values()) {
    const owner = db.person(list[0]!.owner)
    const agent = db.agent(list[0]!.agentId!)
    if (!owner || !agent || agent.archived || !isTeam(agent) || !agentsFor(db, owner, [agent]).length) continue
    // Outside the board's hours an agent the app hands tasks to starts only urgent ones.
    const served = !!settings.rhythmAgents?.includes(agent.id)
    list = list.filter((t) => hoursLet(settings, db, t, now))
    if (!list.length) continue
    try {
      // With as many at work as the pace allows, it waits for a place.
      const max = served ? paceFor(n, agent.id).speed.max : 0
      if (max && settings.rhythmAgents!.filter((id) => handsOn(deps, settings, id, (live ??= liveWork(db, now)), now)).length >= max) continue
      if (busy(deps, settings, agent.id, (live ??= liveWork(db, now)), now)) continue
      claim(deps, settings, agent, list, owner, list)
      told = 'now'
      live = undefined // what is queued changed
    } catch (e) {
      console.error('[board-order] start', list[0]!.id, e)
    }
  }
  return told
}

// Tasks that may have just stopped waiting (the one before them accepted, removed or unlinked). One that still waits, or
// is closed or gone by now, is left alone; agents' ones start together.
export function unblocked(deps: DeliveryDeps, taskIds: string[], now = Date.now()): void {
  const agents: Task[] = []
  for (const id of taskIds) {
    const t = deps.db.task(id)
    if (!t || t.state === 'done' || isBlocked(deps.db, t)) continue
    if (t.personId) reachPerson(deps, t, now)
    else if (t.autoStart && t.agentId) agents.push(t)
  }
  if (agents.length) startAuto(deps, agents, now)
}

// Every minute: what was left to start by itself (paused, its agent busy) starts when it can.
export function startWaiting(deps: DeliveryDeps, now = Date.now()): void {
  try {
    const tasks = deps.db.autoStarters()
    if (tasks.length) startAuto(deps, tasks, now)
  } catch (e) {
    console.error('[board-order]', e)
  }
}
