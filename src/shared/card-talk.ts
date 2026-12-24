// The conversation of a card: who answers what its owner writes there. One rule for the screen (which says who before
// it is sent) and the core (which sends it), so they never disagree.
import type { CardNote } from './cards'
import { splitMentions } from './mention-text'
import type { Agent, Task } from './types'

export type AnswererWhy = 'mention' | 'picked' | 'talking' | 'doing' | 'queue' | 'asked' | 'delivered'
export interface Answerer {
  agentId: string
  why: AnswererWhy
}

type Who = Pick<Agent, 'id' | 'handle'>
const MAX_SPAN = Number.MAX_SAFE_INTEGER

// `agents`: the team this person sees. `tasks`: the card's, all of them. `picked`: chosen on the screen.
// Undefined: no one to answer, so someone has to be chosen.
export function whoAnswers(p: { text?: string; picked?: string; notes: CardNote[]; tasks: Task[]; agents: Who[] }): Answerer | undefined {
  const byId = new Set(p.agents.map((a) => a.id))
  const can = (id: string | undefined): id is string => !!id && byId.has(id)
  for (const part of splitMentions(p.text ?? '')) {
    if (!('handle' in part)) continue
    const a = p.agents.find((x) => x.handle.toLowerCase() === part.handle.toLowerCase())
    if (a) return { agentId: a.id, why: 'mention' }
  }
  if (can(p.picked)) return { agentId: p.picked, why: 'picked' }
  const last = [...p.notes].sort((a, b) => b.at - a.at).find((n) => can(n.agentId))
  if (last) return { agentId: last.agentId!, why: 'talking' }
  const theirs = p.tasks.filter((t) => can(t.agentId))
  const first = (list: Task[], by: (t: Task) => number): Task | undefined => [...list].sort((a, b) => by(a) - by(b) || a.position - b.position)[0]
  const doing = first(theirs.filter((t) => t.state === 'doing' || t.state === 'review'), (t) => (t.state === 'doing' ? 0 : 1))
  if (doing) return { agentId: doing.agentId!, why: 'doing' }
  const next = first(theirs.filter((t) => t.state !== 'done'), (t) => t.position)
  if (next) return { agentId: next.agentId!, why: 'queue' }
  // Only requests to a person are open: whoever asked knows what for.
  const request = first(p.tasks.filter((t) => t.state !== 'done' && can(t.createdBy)), (t) => t.position)
  if (request) return { agentId: request.createdBy!, why: 'asked' }
  const done = first(theirs, (t) => MAX_SPAN - (t.doneAt ?? 0))
  if (done) return { agentId: done.agentId!, why: 'delivered' }
  const made = first(p.tasks.filter((t) => can(t.createdBy)), (t) => MAX_SPAN - (t.doneAt ?? 0))
  return made && { agentId: made.createdBy!, why: 'asked' }
}
