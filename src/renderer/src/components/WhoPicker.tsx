// The "@" list of the new-task field: who can do the task. People first (they get it in their "Comigo" lane),
// then agents (they get it to work on). Each row says what the one does and how much is already on them.
import { useEffect, useRef, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Person, Task } from '../../../shared/types'
import type { Agent } from '../store'
import { initials } from '../store'
import { AgentAvatar } from './ui'
import { PersonAvatar } from './PersonPicture'

export type Who = { kind: 'person'; person: Person } | { kind: 'agent'; agent: Agent }

export const foldText = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? name
const underscored = (name: string): string => name.trim().replace(/\s+/g, '_')
// What "@" can carry (the same set the field reads back): letters, digits, _ . -
const tokenOf = (s: string): string => s.replace(/[^\p{L}\p{N}_.-]/gu, '')

// A person is written by first name; when two share it, or an agent has that name or handle, by the whole name with underscores.
export function personToken(p: Person, people: Person[], team: Agent[] = []): string {
  const first = foldText(firstWord(p.name))
  const clash = people.filter((x) => foldText(firstWord(x.name)) === first).length > 1 || team.some((a) => foldText(a.name) === first || foldText(a.handle) === first)
  return tokenOf(clash ? underscored(p.name) : firstWord(p.name))
}
export const whoToken = (w: Who, people: Person[], team: Agent[] = []): string => (w.kind === 'agent' ? w.agent.name : personToken(w.person, people, team))

// What the text after "@" points at (agents win a tie: it is what the field always meant).
export function resolveWho(token: string, people: Person[], team: Agent[]): Who | undefined {
  const t = foldText(token)
  const agent = team.find((a) => foldText(a.name) === t || foldText(a.handle) === t)
  if (agent) return { kind: 'agent', agent }
  const person = people.find((p) => foldText(tokenOf(underscored(p.name))) === t) ?? people.find((p) => foldText(tokenOf(firstWord(p.name))) === t)
  return person ? { kind: 'person', person } : undefined
}

// Who matches what was typed after "@", people first.
export function whoHits(query: string, people: Person[], team: Agent[]): Who[] {
  const q = foldText(query)
  const ps = people.filter((p) => foldText(p.name).split(/\s+/).some((w) => w.startsWith(q)) || foldText(p.name).startsWith(q))
  const as = team.filter((a) => foldText(a.name).startsWith(q) || foldText(a.handle).startsWith(q))
  return [...ps.map((person): Who => ({ kind: 'person', person })), ...as.map((agent): Who => ({ kind: 'agent', agent }))]
}

const whoId = (w: Who): string => (w.kind === 'person' ? w.person.id : w.agent.id)

export function WhoAvatar({ who, size = 26 }: { who: Who; size?: number }): ReactNode {
  return who.kind === 'person' ? <span className="bd-pav"><PersonAvatar id={who.person.id} initials={initials(who.person.name)} size={size} /></span> : <AgentAvatar agent={who.agent} size={size} />
}

const openOf = (tasks: Task[], w: Who): number => tasks.filter((t) => t.state !== 'done' && !t.suggestedBy && (w.kind === 'person' ? t.personId === w.person.id : t.agentId === w.agent.id)).length
const countWords = (n: number): string => (n === 0 ? L('ui.whoPicker.free') : n === 1 ? L('ui.whoPicker.n1Task') : L('ui.whoPicker.nTasks', { n }))

export function WhoPicker({ hits, sel, tasks, you, onPick }: { hits: Who[]; sel: number; tasks: Task[]; you: string; onPick: (w: Who) => void }): ReactNode {
  const selRef = useRef<HTMLButtonElement>(null)
  // The arrow keys move the highlight: the row it lands on stays in view.
  useEffect(() => selRef.current?.scrollIntoView({ block: 'nearest' }), [sel])
  const row = (w: Who, i: number): ReactNode => (
    <button key={whoId(w)} ref={i === sel ? selRef : undefined} type="button" role="option" aria-selected={i === sel} onClick={() => onPick(w)}>
      <WhoAvatar who={w} />
      <span className="nm">{w.kind === 'person' ? (w.person.id === you ? L('ui.whoPicker.nameYou', { name: w.person.name }) : w.person.name) : w.agent.name}</span>
      <small>{w.kind === 'person' ? w.person.about || w.person.role : w.agent.role}</small>
      <em className={openOf(tasks, w) ? '' : 'free'}>{countWords(openOf(tasks, w))}</em>
    </button>
  )
  const first = hits.findIndex((w) => w.kind === 'agent')
  return (
    <div className="bd-mention bd-who-list" role="listbox" onMouseDown={(e) => e.preventDefault()}>
      {hits.map((w, i) => (
        <div key={whoId(w)} role="presentation">
          {(i === 0 && w.kind === 'person') && <div className="bd-who-h" role="presentation">{L('ui.whoPicker.people')}</div>}
          {i === first && <div className="bd-who-h" role="presentation">{L('ui.whoPicker.agents')}</div>}
          {row(w, i)}
        </div>
      ))}
    </div>
  )
}
