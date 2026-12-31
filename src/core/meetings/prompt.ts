// What the voice (or, without it, the short written answer) is told: who it is, the room it is in and what may be
// said there. Written in the current language: the caller sets it (inLang).
import { L, locale } from '../../shared/lang'
import { braceSafe } from '../calls/prompt'

const INSTRUCTIONS_MAX = 20_000

export interface MeetPrompt {
  agent: { name: string; role: string; instructions: string }
  team: string // the workspace's name
  access: 'team' | 'guests'
  objective?: string
  aside?: boolean // written for a room with guests, read by the team alone: it forbids nothing
  people: number // in the room, besides itself
  lookups?: string // the list, only in a room of the team
  web?: boolean
  written?: boolean // answering in the meeting's chat, without the voice
}

// Alone with one person, everything said is for it.
export const peopleLine = (people: number): string => (people === 1 ? L('core.meetings.prompt.alone') : people > 1 ? L('core.meetings.prompt.several', { count: people }) : '')

export function meetPrompt(p: MeetPrompt): string {
  const team = p.access === 'team'
  const lines = [
    L('core.meetings.prompt.youAre', { name: p.agent.name, role: p.agent.role || '-', team: p.team }),
    L('core.meetings.prompt.today', { date: new Date().toLocaleDateString(locale(), { dateStyle: 'full' }) }),
    ...(p.objective ? [L(p.aside ? 'core.meetings.prompt.objectiveAside' : 'core.meetings.prompt.objective', { objective: p.objective })] : []),
    // With guests, nothing the agent was told by its team goes in: what isn't there can't be said.
    ...(team ? ['', L('core.calls.prompt.instructionsTitle'), p.agent.instructions.trim().slice(0, INSTRUCTIONS_MAX)] : []),
    '',
    L(p.written ? 'core.meetings.prompt.written' : 'core.meetings.prompt.spoken'),
    L(team ? 'core.meetings.prompt.roomTeam' : 'core.meetings.prompt.roomGuests'),
    ...(p.written ? [] : [L('core.meetings.prompt.noChanges'), peopleLine(p.people)]),
    L('core.meetings.prompt.notAuthority'),
    ...(p.web && !p.written ? [L('core.meetings.prompt.web')] : []),
    ...(p.lookups ? ['', L('core.calls.prompt.lookupsTitle'), p.lookups] : [])
  ]
  return braceSafe(lines.join('\n'))
}
