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
    return L(
      'Lista as rotinas do time que a pessoa para quem você trabalha pode ver, inclusive as dos colegas: id curto, agente, onde roda, quando e se está ligada. Para apagar uma, use cancelar_rotina com o id curto.',
      'Lists the team’s routines the person you work for can see, teammates’ included: short id, agent, where it runs, when and whether it is on. To delete one, use cancelar_rotina with the short id.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agente: { type: 'string', description: L('Opcional: só as rotinas de um agente (nome ou @handle).', 'Optional: only one agent’s routines (name or @handle).') },
        ligadas: { type: 'boolean', description: L('Opcional: true para só as ligadas.', 'Optional: true for only the ones that are on.') }
      }
    }
  }
}

const short = (id: string): string => id.slice(0, 8)
const agentName = (db: Db, id: string): string => db.agent(id)?.name ?? L('Agente', 'Agent')

function where(db: Db, r: Routine): string {
  const c = db.conversationOwner(r.conversationId)
  if (!c) return '?'
  return c.kind === 'dm' ? `DM ${agentName(db, c.name)}` : `#${c.name}`
}

function line(db: Db, r: Routine): string {
  const when = r.enabled && r.nextAt ? `${L('próxima', 'next')} ${whenText(r.nextAt)}` : L('desligada', 'off')
  return `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)} · ${where(db, r)} · ${describeSchedule(r.schedule).toLowerCase()} · ${when}`
}

const norm = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '')

// `ver_rotinas`
export function listRoutines(db: Db, args: Record<string, unknown>, visible: (conversationId: string) => boolean): string {
  const who = norm(args['agente']).replace(/^@/, '')
  const agent = who ? db.agents().find((a) => a.handle.toLowerCase() === who || a.name.toLowerCase() === who) : undefined
  if (who && !agent) return L(`Não achei o agente "${who}".`, `I couldn't find the agent "${who}".`)
  const all = db.routines().filter((r) => visible(r.conversationId) && (!agent || r.agentId === agent.id) && (args['ligadas'] !== true || r.enabled))
  if (!all.length) return L('Nenhuma rotina encontrada.', 'No routines found.')
  const sorted = [...all].sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity))
  const more = sorted.length - MAX_LINES
  return [...sorted.slice(0, MAX_LINES).map((r) => line(db, r)), ...(more > 0 ? [L(`… e mais ${more}. Filtre por agente.`, `… and ${more} more. Filter by agent.`)] : [])].join('\n')
}

// `cancelar_rotina`: by id, the first 8 characters of it or the exact name, among what the asker sees.
export function cancelRoutine(db: Db, routines: Pick<Routines, 'mayChange' | 'remove'>, agent: Agent, args: Record<string, unknown>, visible: (conversationId: string) => boolean, asker: string): { routine?: Routine; other?: string; reply: string; error?: boolean } {
  const ref = (typeof args['rotina'] === 'string' && args['rotina'].trim() ? args['rotina'] : typeof args['id'] === 'string' ? args['id'] : '').trim()
  const key = ref.toLowerCase()
  const seen = db.routines().filter((r) => visible(r.conversationId))
  const mayCancel = (r: Routine): boolean => routines.mayChange(r, asker)
  const suggestions = (): string => {
    const list = seen.filter((r) => mayCancel(r)).slice(0, MAX_SUGGESTED)
    return list.length ? `\n${L('Dá pra apagar', 'You can delete')}:\n${list.map((r) => `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)}`).join('\n')}` : ''
  }
  const notFound = (): { reply: string; error: boolean } => ({ reply: L(`Não achei a rotina "${ref}".`, `I couldn't find the routine "${ref}".`) + suggestions(), error: true })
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
    return { reply: L(`Mais de uma rotina bate com "${ref}". Use o id curto:`, `More than one routine matches "${ref}". Use the short id:`) + `\n${hits.slice(0, MAX_SUGGESTED).map((r) => `- [${short(r.id)}] ${r.name} · ${agentName(db, r.agentId)}`).join('\n')}`, error: true }
  }
  const r = hits[0]!
  const mine = r.agentId === agent.id
  if (!mayCancel(r)) {
    return { reply: L(`A rotina ${r.name} não é de quem pediu: só ${r.scope === 'channel' ? 'um admin' : 'a pessoa dela'} apaga.`, `The routine ${r.name} isn't the asker's: only ${r.scope === 'channel' ? 'an admin' : 'its person'} deletes it.`), error: true }
  }
  const owner = agentName(db, r.agentId)
  routines.remove(r.id)
  return { routine: r, ...(mine ? {} : { other: owner }), reply: L(`Rotina "${r.name}" de ${owner} apagada.`, `Routine "${r.name}" of ${owner} deleted.`) }
}
