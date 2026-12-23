// `acionar_pessoa`: an agent whose work nobody is waiting for (the board's, a routine's, an agent's) raises a
// hand when it needs the person. It is the only way automatic work calls someone; the notifier still decides
// how (src/core/attention.ts), and an agent that keeps calling goes quiet after its day's calls (raiseLimit).
import { L } from '../shared/lang'
import { bossOf, directReports } from '../shared/org'
import type { Agent } from '../shared/types'
import type { ToolDef } from './gateway'

export const DAILY_RAISES = 3 // per agent, per person, per day
const HEAD_RAISES = 6 // the head of an area calls for its whole team

export const raiseLimit = (agents: Agent[], agentId: string): number => {
  const a = agents.find((x) => x.id === agentId)
  return a && !bossOf(agents, a) && directReports(agents, a.id).length > 0 ? HEAD_RAISES : DAILY_RAISES
}
export const RAISE_REASON_MAX = 140

export const ACIONAR_PESSOA: ToolDef = {
  name: 'acionar_pessoa',
  get description() {
    return L('core.raiseHand.callsThePersonUseItOnlyWhen')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        motivo: { type: 'string', description: L('core.raiseHand.reasonInOneLineUpToRaisereasonmax', { raiseReasonMax: RAISE_REASON_MAX }) },
        urgente: { type: 'boolean', description: L('core.raiseHand.onlyWhenItCannotWaitHours') }
      },
      required: ['motivo']
    }
  }
}

// What routine and board runs are told, so they know the way to reach the person (and when not to).
export const raiseHandHint = (me: string): string =>
  L('core.raiseHand.nobodyIsWaitingForThisReply', { me })

// Midnight of the day `now` falls on, in the server's local time.
export const startOfDay = (now: number): number => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
