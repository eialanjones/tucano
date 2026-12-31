// The words around a call that the app writes: the short text version of its card (for the phone app and
// Telegram, which don't draw the card) and what the agent is told when a call ends.
import { L, locale } from '../../shared/lang'
import type { CallCard } from '../../shared/calls'
import type { HelpAsk } from './serve'

const TURNS_SHOWN = 12 // the end of the conversation is what the agent needs; the rest is in the card
const TURN_CLIP = 300

const clip = (t: string, n: number): string => {
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

// The expressive voice writes how to say a sentence inside it, like [laughs]: that is for the voice, not for reading.
export const withoutVoiceTags = (t: string): string => t.replace(/\[[a-z][a-z ,'-]{0,40}\]\s*/gi, '').trim()

export const duration = (seconds: number): string => (seconds < 60 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`)

// Text from outside that spells the block's closing tag would end the block early: its "<" gets a zero-width space.
const safe = (t: string): string => t.replace(/<\/(ligacao|call)/gi, '<\u200b/$1')

// The card as plain text: a first line that names the call, then the summary and what was agreed on lines of their
// own. The parts came from what the person said, so each is one short line and reads as a quote, not as an order.
export function callLine(c: CallCard): string {
  const out = c.direction === 'out'
  const head = L(out ? 'core.calls.line.headOut' : 'core.calls.line.head', { person: clip(c.person, 80), number: clip(c.numberName, 80) })
  if (c.state === 'ringing') return `${head}: ${L('core.calls.line.ringing')}`
  if (c.state === 'live') return `${head}: ${L('core.calls.line.live')}`
  if (c.state !== 'done') return [`${head}: ${L(c.state === 'missed' ? 'core.calls.line.missed' : 'core.calls.line.failed')}`, ...(c.note ? [clip(c.note, 300)] : [])].join('\n')
  const lines = [L('core.calls.line.done', { head, length: duration(c.seconds ?? 0) })]
  if (c.summary) lines.push(`${L('core.calls.summary')}: ${clip(c.summary, 300)}`)
  if (c.note) lines.push(clip(c.note, 300))
  if (c.done?.length) lines.push(`${L('core.calls.done')}:`, ...c.done.map((a) => `- ${clip(a, 300)}`))
  if (c.toConfirm?.length) lines.push(`${L('core.calls.toConfirm')}:`, ...c.toConfirm.map((x) => `- ${clip(x.summary, 300)}`))
  if (c.agreed?.length) lines.push(`${L('core.calls.agreed')}:`, ...c.agreed.map((a) => `- ${clip(a, 300)}`))
  return lines.join('\n')
}

// What the agent reads when a call ends: the call, marked as text from outside, and what to do about it.
// `noAudio`: the agent couldn't hear the person, so it offers to go on by message.
export function callTask(c: CallCard, noAudio: boolean): string {
  const when = new Date(c.startedAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })
  const out = c.direction === 'out'
  const parts = [
    c.reason ? `${L('core.calls.reason')}: ${safe(clip(c.reason, 1_000))}` : '',
    c.summary ? `${L('core.calls.summary')}: ${safe(clip(c.summary, 1_500))}` : '',
    c.note ? safe(c.note) : '',
    c.done?.length ? `${L('core.calls.done')}:\n${c.done.map((a) => `- ${safe(clip(a, 300))}`).join('\n')}` : '',
    c.agreed?.length ? `${L('core.calls.agreed')}:\n${c.agreed.map((a) => `- ${safe(clip(a, 300))}`).join('\n')}` : '',
    c.turns?.length ? `${L('core.calls.lastTurns')}:\n${c.turns.slice(-TURNS_SHOWN).map((t) => `${L(t.who === 'agent' ? 'core.calls.you' : 'core.calls.person')}: ${safe(clip(t.text, TURN_CLIP))}`).join('\n')}` : ''
  ].filter(Boolean)
  const block = `<call>\n${safe(c.person)} · ${when} · ${duration(c.seconds ?? 0)}\n${parts.join('\n\n')}\n</call>`
  const told = L(out ? (noAudio ? 'core.calls.task.noAudioOut' : 'core.calls.task.endedOut') : noAudio ? 'core.calls.task.noAudio' : 'core.calls.task.ended', { person: safe(c.person), number: safe(c.numberName), numberId: c.numberId, chat: c.chat, block })
  if (!c.toConfirm?.length) return told
  // The fields are the program's, tied to the caller's own account; the words beside them came from the call.
  const items = c.toConfirm.map((x, i) => `${i + 1}. ${x.change} ${safe(x.args)}\n   ${JSON.stringify(safe(clip(x.summary, 300)))}`).join('\n')
  return `${told}\n\n${L('core.calls.task.toConfirm', { items: `<call>\n${items}\n</call>` })}`
}

// What the agent reads when it is asked for help in the middle of a call. Its reply goes back to the voice.
export function helpTask(a: HelpAsk, person: string): string {
  const parts = { person: safe(person), block: `<call>\n${safe(a.request)}\n</call>`, agreed: a.agreed ? L('core.calls.task.agreed', { question: JSON.stringify(safe(clip(a.agreed, 500))) }) : '' }
  return a.personId ? L('core.calls.task.helpLinked', parts) : L('core.calls.task.help', { ...parts, who: L(a.out ? 'core.calls.task.helpTeamOut' : 'core.calls.task.helpTeam') })
}
