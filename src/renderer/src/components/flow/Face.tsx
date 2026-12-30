// Who someone is on the board. A board names everyone who works on it to whoever sees it, so the name comes with the
// answer; the picture comes from the app, when this person may see that agent or colleague elsewhere.
import { useMemo, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { FlowNames } from '../../../../shared/flow/view'
import { initials, useStore, type AgentColor, type State } from '../../store'
import { PersonAvatar } from '../PersonPicture'
import { AgentAvatar, TucaMark } from '../ui'

export interface Who {
  id: string
  name: string
  first: string
  agent: boolean
  gone: boolean
  me: boolean
}
type People = Pick<State, 'agents' | 'people' | 'former' | 'you' | 'me'>

// Outside a component (a notice, a menu being made). `app`: what the app did by itself.
export function whoOf(names: FlowNames, s: People): (id: string) => Who {
  return (id) => {
    const said = names[id]
    const agent = s.agents.find((a) => a.id === id)
    const person = agent ? undefined : (s.people.find((p) => p.id === id) ?? s.former.find((p) => p.id === id))
    const name = id === 'app' ? 'Tucano' : (said?.name ?? agent?.name ?? person?.name ?? (id && id === s.you ? s.me.name : L('ui.flow.common.someone')))
    return { id, name, first: name.split(/\s+/)[0] || name, agent: said ? !!said.agent : !!agent, gone: !!said?.gone, me: !!id && id === s.you }
  }
}
export function useWho(names: FlowNames): (id: string) => Who {
  const s = useStore((x): People => ({ agents: x.agents, people: x.people, former: x.former, you: x.you, me: x.me }))
  return useMemo(() => whoOf(names, s), [names, s])
}

const COLORS: AgentColor[] = ['sky', 'indigo', 'violet', 'rose', 'amber', 'green', 'teal', 'graphite']
// An agent this person can't open has no picture here: a color of its own, always the same.
const colorOf = (id: string): AgentColor => COLORS[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % COLORS.length]!

// `ring`: the one responsible. `busy`: at work now.
export function Face({ who, size = 24, ring, busy }: { who: Who; size?: 20 | 24 | 28 | 36; ring?: boolean; busy?: boolean }): ReactNode {
  const agent = useStore((s) => (who.agent ? s.agents.find((a) => a.id === who.id) : undefined))
  return (
    <span className={`fl-face ${who.agent ? 'is-agent' : ''} ${ring ? 'is-ring' : ''} ${who.gone ? 'is-gone' : ''}`} style={{ width: size, height: size }} role="img" aria-label={who.name} title={who.name}>
      <span aria-hidden="true">
        {who.id === 'app' ? <TucaMark size={size} /> : who.agent ? <AgentAvatar agent={agent ?? { name: who.name, color: colorOf(who.id) }} size={size} busy={busy} /> : <PersonAvatar id={who.id} initials={initials(who.name)} size={size} />}
      </span>
    </span>
  )
}

// Several, one over the other, then how many more. The names are said once, together.
export function Faces({ all, max = 4, size = 24 }: { all: Who[]; max?: number; size?: 20 | 24 | 28 }): ReactNode {
  if (!all.length) return null
  const names = all.map((w) => w.name).join(', ')
  const more = all.length - max
  return (
    <span className="fl-faces" role="img" aria-label={names} title={names}>
      {all.slice(0, max).map((w) => <span key={w.id} aria-hidden="true"><Face who={w} size={size} /></span>)}
      {more > 0 && <b aria-hidden="true">+{more}</b>}
    </span>
  )
}
