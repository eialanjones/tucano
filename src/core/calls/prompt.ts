// What the attendant is told at the start of one call. The agent's own instructions go in as they are; around
// them come the rules of talking on the phone. Written in the current language: the caller sets it for the call
// (inLang), since the text is for the voice model, in the language it will speak.
import { L, locale } from '../../shared/lang'

export interface PromptInput {
  agent: { name: string; role: string; instructions: string }
  team: string // the workspace's name
  person: { name: string; phone: string } // phone: digits, empty when unknown
  numberName: string
  outgoing?: { reason: string } // the agent is the one calling, and why
  recent?: { fromMe: boolean; text: string }[] // the latest messages with this person, oldest first
  minutesPerCall: number
  zone?: string // the hours' time zone, for today's date and time; without it, the date alone (a server's own clock is often UTC)
  extra?: string // the number's own instructions for calls
  client?: string // recognised as a client: their name in our records
  changes?: string // what they may have changed in their account; empty: nothing
  help?: boolean // the agent itself may be asked for help during the call
  web?: boolean // may search the web during the call
  lookups?: string // what this caller may ask to be looked up (lookupList); empty: nothing
}

const RECENT_TEXT_MAX = 300
const NAME_MAX = 80
const INSTRUCTIONS_MAX = 20_000

// The voice service reads {{name}} as one of its variables, so two braces in a row must not reach it. A "{" that is
// followed by another "{" gets a zero-width space after it: the text reads the same, and no "{{" is left.
export const braceSafe = (s: string): string => s.replace(/\{(?=\{)/g, '{\u200b')

// A name from outside (the caller's, the number's) goes in as one short line.
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
const oneBlock = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX)

export const defaultGreeting = (name: string): string => braceSafe(L('core.calls.prompt.greeting', { name }))

export const REASON_MAX = 1_000

// The first sentence of a call the agent places: by first name when the name on record reads as one.
export function outgoingGreeting(name: string, person: string): string {
  const first = person.trim().split(/\s+/)[0] ?? ''
  const known = /^\p{L}[\p{L}'’-]{1,29}$/u.test(first)
  return braceSafe(L('core.calls.prompt.greetingOut', { name, first: known ? first : '', known: known ? 'true' : 'false' }))
}

export function buildPrompt(p: PromptInput): string {
  const name = oneLine(p.person.name)
  const phone = p.person.phone ? `+${p.person.phone}` : ''
  const who = name || phone || L('core.calls.prompt.someone')
  const caller = name && phone ? `${name} (${phone})` : who
  const lines = [
    L(p.agent.role ? 'core.calls.prompt.youAreWithRole' : 'core.calls.prompt.youAre', { name: p.agent.name, role: p.agent.role, team: p.team, number: oneLine(p.numberName) }),
    ...(p.outgoing ? [L('core.calls.prompt.youCalled', { who: caller }), L('core.calls.prompt.callReason'), oneBlock(p.outgoing.reason)] : [L('core.calls.prompt.whoCalled', { who: caller })]),
    L('core.calls.prompt.today', { date: new Date().toLocaleString(locale(), { dateStyle: 'full', ...(p.zone ? { timeStyle: 'short', timeZone: p.zone } : {}) }) }),
    '',
    L('core.calls.prompt.instructionsTitle'),
    p.agent.instructions.trim().slice(0, INSTRUCTIONS_MAX),
    ...(p.extra?.trim() ? ['', L('core.calls.prompt.extraTitle'), p.extra.trim()] : []),
    '',
    L('core.calls.prompt.howToTalk'),
    L('core.calls.prompt.ruleShort'),
    L('core.calls.prompt.ruleNoLists'),
    L('core.calls.prompt.ruleNoCodes'),
    L('core.calls.prompt.ruleVirtual'),
    ...(p.outgoing ? [L('core.calls.prompt.ruleOutConfirm', { who }), L('core.calls.prompt.ruleOutBadTime'), L('core.calls.prompt.ruleOutMachine')] : []),
    L(p.help && p.client === undefined ? 'core.calls.prompt.ruleTools' : 'core.calls.prompt.ruleToolsClient'),
    ...(p.client !== undefined ? [L(p.outgoing ? 'core.calls.prompt.ruleClientOut' : 'core.calls.prompt.ruleClient')] : p.lookups ? [L('core.calls.prompt.ruleLookups')] : p.help ? [] : [L('core.calls.prompt.ruleNoLookups')]),
    L('core.calls.prompt.ruleOnlyFound'),
    L(p.help ? 'core.calls.prompt.ruleOnlyHereAsk' : 'core.calls.prompt.ruleOnlyHere'),
    ...(p.changes ? [L('core.calls.prompt.ruleChanges')] : [L(p.help ? 'core.calls.prompt.ruleAsk' : 'core.calls.prompt.ruleNothingSent')]),
    ...(p.help ? [L('core.calls.prompt.ruleHelp')] : []),
    ...(p.web ? [L('core.calls.prompt.ruleWeb')] : []),
    L('core.calls.prompt.ruleRole'),
    L('core.calls.prompt.ruleLength', { n: p.minutesPerCall }),
    L('core.calls.prompt.ruleEnd'),
    L('core.calls.prompt.ruleUnsure'),
    ...((p.lookups || p.help) && p.client === undefined ? [] : [L(p.outgoing ? 'core.calls.prompt.ruleOutsiderOut' : 'core.calls.prompt.ruleOutsider')]) // last of the rules: it holds over what the instructions name
  ]
  if (p.lookups) lines.push('', L('core.calls.prompt.lookupsTitle'), p.lookups)
  if (p.changes) lines.push('', L(p.outgoing ? 'core.calls.prompt.changesTitleOut' : 'core.calls.prompt.changesTitle'), p.changes)
  const recent = (p.recent ?? []).filter((m) => m.text.trim())
  if (recent.length) {
    lines.push('', L('core.calls.prompt.recentTitle'))
    for (const m of recent) lines.push(`- ${m.fromMe ? L('core.calls.prompt.us') : who}: ${m.text.trim().replace(/\s+/g, ' ').slice(0, RECENT_TEXT_MAX)}`)
  }
  lines.push('', L('core.calls.prompt.turns')) // last of all: what it forgets first
  return braceSafe(lines.join('\n'))
}
