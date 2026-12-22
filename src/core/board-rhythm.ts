// The board's rhythm changed by an agent (`mudar_ritmo`). The person sets it on the board (Settings.rhythm); the head
// of the team the dispatcher serves may move it between normal and fast too, for an admin it works for. Stopping the
// board, or starting it again once stopped, stays the person's: an agent never undoes that.
import { L } from '../shared/lang'
import { bossOf, reportsOf } from '../shared/org'
import { isTeam, type Agent, type Rhythm } from '../shared/types'
import type { ToolDef } from './gateway'

const MAX_REASON = 200

export const MUDAR_RITMO: ToolDef = {
  name: 'mudar_ritmo',
  get description() {
    return L('core.boardRhythm.changesTheBoardsPace')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        ritmo: { type: 'string', enum: ['normal', 'acelerado'], description: L('core.boardRhythm.thePace') },
        motivo: { type: 'string', maxLength: MAX_REASON, description: L('core.boardRhythm.whyInOneSentence') }
      },
      required: ['ritmo', 'motivo']
    }
  }
}

export const paceName = (r: Rhythm): string => (r === 'fast' ? L('core.boardRhythm.fast') : r === 'normal' ? L('core.boardRhythm.normal') : L('core.boardRhythm.stopped'))

// Whether `agent` heads the team the dispatcher serves: it answers to no agent, and someone below it is served.
export function leadsServed(agents: Agent[], agent: Agent, served: readonly string[]): boolean {
  if (!isTeam(agent) || bossOf(agents, agent)) return false
  return reportsOf(agents, agent.id).some((a) => served.includes(a.id))
}

// Whether `agent` works in the served team: its head's tree is the one with someone served. Only they read the pace.
export function inServedTeam(agents: Agent[], agent: Agent, served: readonly string[]): boolean {
  if (served.includes(agent.id)) return true
  let head = agent
  for (let up = bossOf(agents, head), i = 0; up && i < agents.length; up = bossOf(agents, head), i++) head = up
  return leadsServed(agents, head, served)
}

// `mudar_ritmo`: the pace to save, or why nothing changes. `now`: the pace as it stands at the call.
export function rhythmFrom(args: Record<string, unknown>, now: Rhythm | null | undefined): { rhythm?: 'normal' | 'fast'; reason?: string; reply: string; error?: boolean } {
  const next = args['ritmo'] === 'acelerado' ? 'fast' : args['ritmo'] === 'normal' ? 'normal' : undefined
  if (!next) return { reply: L('core.boardRhythm.sayNormalOrFast'), error: true }
  const reason = typeof args['motivo'] === 'string' ? args['motivo'].replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) : ''
  if (!reason) return { reply: L('core.boardRhythm.sayWhy'), error: true }
  if (!now || now === 'stop') return { reply: L('core.boardRhythm.thePersonStoppedTheBoard'), error: true }
  if (now === next) return { reply: L('core.boardRhythm.itIsAlreadyAtThatPace', { pace: paceName(next) }) }
  return { rhythm: next, reason, reply: L('core.boardRhythm.thePaceIsNow', { pace: paceName(next) }) }
}
