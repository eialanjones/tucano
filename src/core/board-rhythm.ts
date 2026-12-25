// The board's rhythm changed by an agent (`mudar_ritmo`). The person sets it on the board (Settings.rhythm, boardPlan);
// the head of the team the dispatcher serves may move it between normal and fast too, for an admin it works for, unless the
// plan says otherwise. With hours set, its change lasts until they next turn. Stopping the board, starting it again once
// stopped, and working outside the hours stay the person's: an agent never undoes that.
import type { Pace } from '../shared/board-hours'
import { boardNow, type NowSettings } from '../shared/board-now'
import { L } from '../shared/lang'
import { bossOf, reportsOf } from '../shared/org'
import { isTeam, type Agent, type Rhythm, type Settings } from '../shared/types'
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

export type RhythmPatch = Partial<Pick<Settings, 'rhythm' | 'boardHold'>>

// `mudar_ritmo`: what to save, or why nothing changes. `settings`: as they stand at the call.
export function rhythmFrom(args: Record<string, unknown>, settings: NowSettings, now = Date.now()): { patch?: RhythmPatch; pace?: Pace; reason?: string; reply: string; error?: boolean } {
  const next = args['ritmo'] === 'acelerado' ? 'fast' : args['ritmo'] === 'normal' ? 'normal' : undefined
  if (!next) return { reply: L('core.boardRhythm.sayNormalOrFast'), error: true }
  const reason = typeof args['motivo'] === 'string' ? args['motivo'].replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) : ''
  if (!reason) return { reply: L('core.boardRhythm.sayWhy'), error: true }
  const n = boardNow({ ...settings, paused: false }, now)
  if (!settings.rhythm || n.doing === 'stop') return { reply: L('core.boardRhythm.thePersonStoppedTheBoard'), error: true }
  if (n.doing === 'off') return { reply: L('core.boardRhythm.outsideTheHoursOnlyAPerson'), error: true }
  if (n.braked) return { reply: L('core.boardRhythm.theQuotaBrakeHoldsItAtNormal') }
  if (n.doing === next) return { reply: L('core.boardRhythm.itIsAlreadyAtThatPace', { pace: paceName(next) }) }
  const patch: RhythmPatch = n.hold ? { boardHold: { pace: next, until: n.hold.until } } : n.plan.mode === 'week' ? { boardHold: { pace: next, until: n.nextAt ?? null } } : { rhythm: next, boardHold: null }
  return { patch, pace: next, reason, reply: L('core.boardRhythm.thePaceIsNow', { pace: paceName(next) }) }
}
