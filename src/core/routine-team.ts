// The team's routines seen and deleted by an agent: `ver_rotinas` lists what the person it works for can see
// (teammates' included), and `cancelar_rotina` may delete another agent's routine when that person may change it
// (their own, or a channel's when they are an admin: Routines.mayChange).
import { L } from '../shared/lang'
import { describeSchedule, type Agent, type Routine } from '../shared/types'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { whenText, type Routines } from './routines'

const MAX_LINES = 60
const MAX_SUGGESTED = 10

export const VER_ROTINAS: ToolDef = {
  name: 'ver_rotinas',
  get description() {
    return L('core.routineTeam.listsTheTeamsRoutinesThe')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agente: { type: 'string', description: L('core.routineTeam.optionalOnlyOneAgentsRoutines') },
        ligadas: { type: 'boolean', description: L('core.routineTeam.optionalTrueForOnlyTheOnes') }
      }
    }
  }
}

const short = (id: string): string => id.slice(0, 8)
const agentName = (db: Db, id: string): string => db.agent(id)?.name ?? L('core.routineTeam.agent')

function where(db: Db, r: Routine): string {
  const c = db.conversationOwner(r.conversationId)
  if (!c) return '?'
  return c.kind === 'dm' ? `DM ${agentName(db, c.name)}` : `#${c.name}`
}

function line(db: Db, r: Routine): string {
  // One a call starts has no time of its own: its schedule means nothing, and with no next run it isn't off.
  const called = r.trigger?.kind === 'webhook'
  const when = called && r.enabled ? L('core.tucaHelp.on') : r.enabled && r.nextAt ? `${L('core.routineTeam.next')} ${whenText(r.nextAt)}` : L('core.routineTeam.off')
  return `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)} · ${where(db, r)} · ${called ? L('core.routineTeam.whenAServiceCalls') : describeSchedule(r.schedule).toLowerCase()} · ${when}`
}

const norm = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '')

// `ver_rotinas`
export function listRoutines(db: Db, args: Record<string, unknown>, visible: (conversationId: string) => boolean): string {
  const who = norm(args['agente']).replace(/^@/, '')
  const agent = who ? db.agents().find((a) => a.handle.toLowerCase() === who || a.name.toLowerCase() === who) : undefined
  if (who && !agent) return L('core.routineTeam.iCouldntFindTheAgentWho', { who })
  const all = db.routines().filter((r) => visible(r.conversationId) && (!agent || r.agentId === agent.id) && (args['ligadas'] !== true || r.enabled))
  if (!all.length) return L('core.routineTeam.noRoutinesFound')
  const sorted = [...all].sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity))
  const more = sorted.length - MAX_LINES
  return [...sorted.slice(0, MAX_LINES).map((r) => line(db, r)), ...(more > 0 ? [L('core.routineTeam.andMoreMoreFilterByAgent', { more })] : [])].join('\n')
}

// `cancelar_rotina`: by id, the first 8 characters of it or the exact name, among what the asker sees.
export function cancelRoutine(db: Db, routines: Pick<Routines, 'mayChange' | 'remove'>, agent: Agent, args: Record<string, unknown>, visible: (conversationId: string) => boolean, asker: string): { routine?: Routine; other?: string; reply: string; error?: boolean } {
  const ref = (typeof args['rotina'] === 'string' && args['rotina'].trim() ? args['rotina'] : typeof args['id'] === 'string' ? args['id'] : '').trim()
  const key = ref.toLowerCase()
  const seen = db.routines().filter((r) => visible(r.conversationId))
  const mayCancel = (r: Routine): boolean => routines.mayChange(r, asker)
  const suggestions = (): string => {
    const list = seen.filter((r) => mayCancel(r)).slice(0, MAX_SUGGESTED)
    return list.length ? `\n${L('core.routineTeam.youCanDelete')}:\n${list.map((r) => `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)}`).join('\n')}` : ''
  }
  const notFound = (): { reply: string; error: boolean } => ({ reply: L('core.routineTeam.iCouldntFindTheRoutineRef', { ref }) + suggestions(), error: true })
  if (!key) return notFound()

  let hits = seen.filter((r) => r.id.toLowerCase() === key)
  if (!hits.length && key.length >= 4) hits = seen.filter((r) => r.id.toLowerCase().startsWith(key))
  if (!hits.length) {
    const byName = seen.filter((r) => r.name.trim().toLowerCase() === key)
    const own = byName.filter((r) => r.agentId === agent.id)
    hits = own.length ? own : byName
  }
  if (!hits.length) return notFound()
  if (hits.length > 1) {
    return { reply: L('core.routineTeam.moreThanOneRoutineMatches', { ref }) + `\n${hits.slice(0, MAX_SUGGESTED).map((r) => `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)}`).join('\n')}`, error: true }
  }
  const r = hits[0]!
  const mine = r.agentId === agent.id
  if (!mayCancel(r)) {
    return { reply: L('core.routineTeam.routineNameIsntTheAskers', { name: r.name, scope: r.scope }), error: true }
  }
  const owner = agentName(db, r.agentId)
  routines.remove(r.id)
  return { routine: r, ...(mine ? {} : { other: owner }), reply: L('core.routineTeam.routineNameOfOwnerDeleted', { name: r.name, owner }) }
}
