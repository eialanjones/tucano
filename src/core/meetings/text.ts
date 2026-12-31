// The words around a meeting that go to Tucano: what the agent is told when it ends or when it is asked for help,
// and the line a person reads about why it left.
import { L, locale } from '../../shared/lang'
import type { Line, MeetingRow } from './store'

const TRANSCRIPT_MAX = 100_000
const HEAD = 30_000

// Text from outside that spells the block's closing tag would end the block early.
const safe = (t: string): string => t.replace(/<\/(meeting)/gi, '<\u200b/$1')

export const spoken = (lines: Line[]): string => lines.map((l) => `${l.who.replace(/\s+/g, ' ').slice(0, 80)}: ${l.text.replace(/\s+/g, ' ')}`).join('\n')

// Too long: its start and its end, with the cut said.
function transcript(lines: Line[]): string {
  const all = safe(spoken(lines))
  if (all.length <= TRANSCRIPT_MAX) return all
  return `${all.slice(0, HEAD)}\n${L('core.meetings.task.cut')}\n${all.slice(HEAD - TRANSCRIPT_MAX)}`
}

export function summaryTask(m: MeetingRow, lines: Line[]): string {
  const when = new Date(m.startedAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })
  const block = `<meeting>\n${when}\n\n${transcript(lines)}\n</meeting>`
  const notes = m.notes.length ? `<meeting>\n${m.notes.map((n) => `- ${safe(n)}`).join('\n')}\n</meeting>` : '-'
  const cards = L(m.guests ? 'core.meetings.task.cardsSuggest' : 'core.meetings.task.cardsCreate')
  const asked = m.asked.length ? `<meeting>\n${m.asked.map((a) => `- ${safe(a.what)} (${L(a.failed ? 'core.meetings.task.failed' : a.done ? 'core.meetings.task.done' : 'core.meetings.task.running')})`).join('\n')}\n</meeting>` : '-'
  return L('core.meetings.task.ended', { block, notes, cards, asked, objective: m.objective ? safe(m.objective) : '-' })
}

export function helpTask(request: string, lines: Line[]): string {
  return L('core.meetings.task.help', { block: `<meeting>\n${safe(request)}\n</meeting>`, recent: `<meeting>\n${transcript(lines)}\n</meeting>` })
}

// Asked out loud by a person of the team. `words`: theirs, from the captions, which is the order; `request` is only
// what the voice made of it.
// `agreed`: a question a yes was just heard to, from the same person.
export function workTask(o: { words: string; request: string; lines: Line[]; guests: boolean; agreed?: string }): string {
  const block = (t: string): string => `<meeting>\n${safe(t)}\n</meeting>`
  const agreed = o.agreed ? L('core.meetings.task.agreed', { question: JSON.stringify(safe(o.agreed.slice(0, 500))) }) : ''
  const task = L('core.meetings.task.work', { agreed, words: block(o.words), request: block(o.request), recent: `<meeting>\n${transcript(o.lines)}\n</meeting>` })
  return o.guests ? `${task}\n\n${L('core.meetings.task.helpGuests')}` : task
}

// Why it is out, in the robot's own codes (docs of Attendee), as a line a person reads.
export function endLine(name: string, why: string[], joined: boolean): string {
  const has = (code: string): boolean => why.includes(code)
  const id = has('waiting_room_timeout_exceeded')
    ? 'core.meetings.end.notAccepted'
    : has('request_to_join_denied')
      ? 'core.meetings.end.denied'
      : has('meeting_not_found') || has('unable_to_connect_to_meeting')
        ? 'core.meetings.end.notFound'
        : has('login_required') || has('blocked_by_captcha')
          ? 'core.meetings.end.blocked'
          : has('auto_leave_max_uptime_exceeded')
            ? 'core.meetings.end.timeUp'
            : has('auto_leave_silence') || has('auto_leave_only_participant_in_meeting')
              ? 'core.meetings.end.empty'
              : has('user_requested')
                ? 'core.meetings.end.left'
                : !joined
                  ? 'core.meetings.end.couldNot'
                  : has('fatal_error')
                    ? 'core.meetings.end.failed'
                    : 'core.meetings.end.ended'
  return L(id, { name })
}
