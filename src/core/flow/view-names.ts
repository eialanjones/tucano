// Who is quoted in what a screen reads. Whoever sees a board is told everyone on it by name, those who left too.
import { L } from '../../shared/lang'
import { isTeam } from '../../shared/types'
import type { FlowNames } from '../../shared/flow/view'
import type { Db } from '../db'

export class Names {
  private ids = new Set<string>()
  constructor(private db: Db) {}

  add(...ids: (string | undefined)[]): void {
    for (const id of ids) if (id && id !== 'app') this.ids.add(id) // the app itself is named by the screen
  }

  // What may be an id or just words, and may be of a card: only a person or an agent there is counts.
  maybe(...ids: unknown[]): void {
    for (const id of ids) if (typeof id === 'string' && (this.known().agents.has(id) || this.known().people.has(id))) this.ids.add(id)
  }

  private found?: { agents: Map<string, { name: string; gone: boolean }>; people: Map<string, { name: string; gone: boolean }> }
  private known(): NonNullable<Names['found']> {
    const { db } = this
    return (this.found ??= {
      agents: new Map(db.agents().map((a) => [a.id, { name: a.name, gone: !!a.archived || !isTeam(a) }])),
      people: new Map<string, { name: string; gone: boolean }>([...db.formerPeople().map((p) => [p.id, { name: p.name, gone: true }] as const), ...db.people().map((p) => [p.id, { name: p.name, gone: false }] as const)])
    })
  }

  all(): FlowNames {
    const { agents, people } = this.known()
    const out: FlowNames = {}
    for (const id of this.ids) {
      const agent = agents.get(id)
      const who = agent ?? people.get(id) ?? { name: L('core.flow.words.someone'), gone: true }
      out[id] = { name: who.name, ...(agent ? { agent: true as const } : {}), ...(who.gone ? { gone: true as const } : {}) }
    }
    return out
  }
}
