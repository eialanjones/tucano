// What the card of a person's task does with its guide (shared/person-guide.ts): opens the place, hands the agent's
// browser to the person and takes it back, and asks the agent to open the page again. Each call checks that the task is
// open and held by whoever asks.
import { L } from '../shared/lang'
import { UserError } from '../shared/errors'
import { siteOf } from '../shared/lane'
import type { GuideFinished, GuideOpened } from '../shared/person-guide'
import type { Agent, Person, Task } from '../shared/types'
import type { Browser } from './browser'
import { tellAuthor, type DeliveryDeps } from './delivery'
import { guideAgent, mineOpen, myTaskDone } from './human-tasks'

export interface GuideDeps extends DeliveryDeps {
  browser: Browser
  canSee: (person: Person, conversationId: string) => boolean
}

// What depends on who is asking: the browser's own rules (`mayTake` throws when not theirs) and their DM with an agent.
export interface GuideAsker {
  mayTake: (agentId: string, whose: 'mine' | 'team') => string | undefined
  dm: (agentId: string) => string
}

// Whether a reply of the agent is at work on that browser now.
const working = ({ db }: GuideDeps, agentId: string, conversationId: string | undefined): boolean =>
  !!conversationId && db.liveRuns(Date.now()).some((m) => m.run?.status === 'working' && !!m.run.browser && m.author.kind === 'agent' && m.author.id === agentId && m.conversationId === conversationId)

export async function openGuide(deps: GuideDeps, taskId: string, person: Person, asker: GuideAsker): Promise<GuideOpened> {
  const { db, browser } = deps
  const t = mineOpen(db, taskId, person.id)
  const guide = t.guide
  const from = t.guideFrom
  if (guide?.place === 'conversation') {
    if (!from || !deps.canSee(person, from.conversationId)) return { state: 'not_allowed' }
    return { state: 'conversation', conversationId: from.conversationId, ...(from.messageId ? { messageId: from.messageId } : {}) }
  }
  const failed: GuideOpened = { state: 'failed', reason: L('core.personGuide.couldNotOpen', { label: guide?.label ?? '' }) }
  if (guide?.place !== 'agent_browser' || !guide.url || !from) return failed
  const agent = guideAgent(db, t)
  if (!agent || agent.archived || !agent.browser) return failed
  // Another person's own profile is theirs alone, even to an admin.
  if (db.teamMode() && from.profile && from.profile !== person.id) return { state: 'not_allowed' }
  let profile: string | undefined
  try {
    profile = asker.mayTake(agent.id, from.profile === person.id ? 'mine' : 'team')
  } catch {
    return { state: 'not_allowed' }
  }
  const lane = browser.lane(agent.id, profile)
  const view = browser.view(lane)
  const opened: GuideOpened = { state: 'browser', agentId: agent.id, whose: browser.whose(lane) === person.id ? 'mine' : 'team', lane }
  const by = browser.drivers.get(lane)
  if (view?.shown) {
    // Someone else is at it: theirs until they hand it back.
    const who = by?.personId ?? browser.takers.get(lane)
    if (who && who !== person.id) return { state: 'failed', reason: L('core.personGuide.someoneElse', { name: db.person(who)?.name ?? L('core.humanTasks.person') }) }
    // Half way through this very guide: the page stays as it is.
    if (by?.taskId === t.id) return opened
  } else if (view?.doing || working(deps, agent.id, view?.conversationId)) return { state: 'busy' }
  // Recorded before it opens, so leaving or finishing meanwhile is seen.
  browser.drivers.set(lane, { personId: person.id, taskId: t.id, agentId: agent.id, ...(profile ? { profile } : {}) })
  const back = async (): Promise<GuideOpened> => {
    browser.drivers.delete(lane)
    await browser.handBack(agent, profile ? { profile } : {}).catch((e: unknown) => console.error('[person-guide] hand back', t.id, e instanceof Error ? e.message : e))
    return failed
  }
  try {
    // The page shows only to whoever reads the conversation it is kept under.
    const conversationId = deps.canSee(person, from.conversationId) ? from.conversationId : asker.dm(agent.id)
    // A page left from a conversation they don't read is not shown to them: opened afresh.
    // Nor is a page of the team's shown to more people than it was.
    const keep = !view?.conversationId || (deps.canSee(person, view.conversationId) && (!!profile || !db.teamMode() || view.conversationId === conversationId))
    await browser.handOver(agent, guide.url, { ...(profile ? { profile } : {}), conversationId, keep })
  } catch (e) {
    console.error('[person-guide]', t.id, e instanceof Error ? e.message : e)
    return back()
  }
  // They left while it was opening: the agent's again.
  return browser.drivers.has(lane) ? opened : back()
}

// The browser goes back to the agent, when this person is the one driving it for this task. Never throws: what the
// person did is not lost to a browser that would not close.
export async function handBackGuide(deps: GuideDeps, taskId: string, personId: string): Promise<void> {
  const { db, browser } = deps
  try {
    // What was opened for this task, whatever the task says now (its agent may have rewritten it since).
    const opened = [...browser.drivers].find(([, x]) => x.taskId === taskId && x.personId === personId)
    let lane = opened?.[0]
    let held = opened?.[1]
    if (!lane || !held) {
      // Taken over from the panel: only one's own profile, or any when alone.
      const t = db.task(taskId)
      if (!t || t.personId !== personId || t.state === 'done' || t.guide?.place !== 'agent_browser') return
      const agent = guideAgent(db, t)
      if (!agent) return
      const profile = t.guideFrom?.profile
      lane = browser.lane(agent.id, profile)
      if (browser.drivers.has(lane) || (db.teamMode() && browser.whose(lane) !== personId)) return
      held = { personId, taskId, agentId: agent.id, ...(profile ? { profile } : {}) }
    }
    browser.drivers.delete(lane)
    const agent = db.agent(held.agentId)
    if (agent && browser.view(lane)?.shown) await browser.handBack(agent, held.profile ? { profile: held.profile } : {})
  } catch (e) {
    console.error('[person-guide] hand back', taskId, e instanceof Error ? e.message : e)
  }
}

// Whatever the task is by now: the browser they opened for it is not kept.
export const leaveGuide = handBackGuide

export async function handBackAll(deps: GuideDeps, personId: string): Promise<void> {
  for (const d of [...deps.browser.drivers.values()]) if (d.personId === personId) await handBackGuide(deps, d.taskId, personId)
}

export async function finishGuide(deps: GuideDeps, taskId: string, personId: string, note?: string): Promise<GuideFinished> {
  mineOpen(deps.db, taskId, personId)
  // Before marking it done: that wakes the agent, which must find its browser free.
  await handBackGuide(deps, taskId, personId)
  return { told: myTaskDone(deps, taskId, personId, note) }
}

export function askGuideAgain(deps: GuideDeps, taskId: string, personId: string): void {
  const { db } = deps
  const t = mineOpen(db, taskId, personId)
  const waiting = db.tasks(t.owner).find((x) => x.blockedBy === t.id && x.state === 'doing' && !!x.agentId && !!db.agent(x.agentId) && !!x.workMessageId && !!db.messageConversation(x.workMessageId))
  if (!waiting) throw new UserError(L('core.personGuide.noOneWaiting'))
  const name = db.person(personId)?.name ?? L('core.humanTasks.person')
  const body = L('core.personGuide.openItAgain', { name, title: t.title, url: t.guide?.url ?? '', hasUrl: !!t.guide?.url })
  tellAuthor(deps, waiting, body, 'board', { kind: 'other', body: L('core.personGuide.couldNotOpenNote', { name }) })
}
