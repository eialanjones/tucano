// The words around a call that the app writes: the short text version of its card (for the phone app and
// Telegram, which don't draw the card), what the agent is told when a call ends, and the value a connector's
// answer carries. Pure, so the core's wiring stays short.
import { L, locale } from '../../shared/lang'
import { UserError } from '../../shared/errors'
import type { CallCard } from '../../shared/calls'

const TURNS_SHOWN = 12 // the end of the conversation is what the agent needs; the rest is in the card
const TURN_CLIP = 300

const clip = (t: string, n: number): string => {
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

const length = (seconds: number): string => (seconds < 60 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`)

// Text from outside that spells the block's closing tag would end the block early: its "<" gets a zero-width space.
const safe = (t: string): string => t.replace(/<\/ligacao/gi, '<​/ligacao')

// The card as plain text: a first line that names the call, then the summary and what was agreed on lines of their
// own. The parts came from what the person said, so each is one short line and reads as a quote, not as an order.
export function callLine(c: CallCard): string {
  const person = clip(c.person, 80)
  const who = c.direction === 'in' ? L('core.calls.text.fromPerson', { person }) : L('core.calls.text.toPerson', { person })
  const number = c.numberName ? clip(c.numberName, 80) : ''
  const via = number ? L('core.calls.text.onTheNumberNumber', { number }) : ''
  const head = `${L('core.calls.text.whatsappCall')} ${who}${via}`
  if (c.state === 'live') return `${head}: ${L('core.calls.text.inProgress')}`
  if (c.state === 'missed') return `${head}: ${L('core.calls.text.itNeverConnected')}`
  if (c.state === 'failed') return `${head}: ${L('core.calls.text.itCouldNotBeCompleted')}`
  const lines = [L('core.calls.text.headLengthLong', { head, length: length(c.seconds ?? 0) })]
  if (c.summary) lines.push(`${L('core.calls.text.summary')}: ${clip(c.summary, 300)}`)
  else if (c.note) lines.push(clip(c.note, 300))
  if (c.agreed?.length) lines.push(`${L('core.calls.text.agreed')}:`, ...c.agreed.map((a) => `- ${clip(a, 300)}`))
  return lines.join('\n')
}

// What the agent reads when a call ends: the call, marked as text from outside, and what to do about it.
export function callTask(c: CallCard): string {
  const when = new Date(c.startedAt).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })
  const lines = [
    c.summary ? `${L('core.calls.text.summary')}: ${safe(clip(c.summary, 1_500))}` : c.note ? safe(c.note) : '',
    c.agreed?.length ? `${L('core.calls.text.agreed2')}:\n${c.agreed.map((a) => `- ${safe(clip(a, 300))}`).join('\n')}` : '',
    c.turns?.length ? `${L('core.calls.text.lastTurns')}:\n${c.turns.slice(-TURNS_SHOWN).map((t) => `${t.who === 'agent' ? L('core.calls.text.you') : L('core.calls.text.person')}: ${safe(clip(t.text, TURN_CLIP))}`).join('\n')}` : ''
  ].filter(Boolean)
  const block = `<ligacao>\n${safe(c.person)} · ${when} · ${length(c.seconds ?? 0)}\n${lines.join('\n\n')}\n</ligacao>`
  const who = c.direction === 'in' ? L('core.calls.text.fromSafe', { safe: safe(c.person) }) : L('core.calls.text.toSafe', { safe: safe(c.person) })
  return L('core.calls.text.whatsappCallWhoThroughThe', { who, safe: safe(c.numberName), numberId: c.numberId, chat: c.chat, block })
}

// What a connector's answer carries: its first text block as JSON when it parses, else as text. An error answer
// is a sentence for the person.
export function toolValue(r: { isError?: boolean; content?: unknown }): unknown {
  const blocks = Array.isArray(r.content) ? (r.content as { type?: unknown; text?: unknown }[]) : []
  const texts = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string)
  if (r.isError) throw new UserError(texts.join(' ').trim() || L('core.calls.text.serviceRefusedTheRequest'))
  const first = texts[0] ?? ''
  try {
    return JSON.parse(first)
  } catch {
    return first
  }
}
