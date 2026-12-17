// Ignored WhatsApp messages: a number's rules that keep some arrivals (an automatic notice that always
// says the same, a bot's lead alert) from waking its agents. An ignored message is still stored, marked
// with the rule that caught it, so the agent (whatsapp_ignored) or a person (the number's screen) can see
// it later, and hand it to the agent after all. Shared by the core, the window and the tests: the shapes
// and the one comparison both sides use, so the screen's "would catch N" never disagrees with the core.
import { ALL_CHATS } from './whatsapp'

export type IgnoreMode = 'has' | 'is' // the message contains the text, or is exactly it

export const IGNORE_MIN = 4 // shorter than this (once normalized), a rule would catch real messages
export const AGENT_ALL_MIN = 12 // an agent's rule for every conversation of a number needs a longer text (once normalized)
export const IGNORE_MAX = 200
export const IGNORED_KEEP_MS = 30 * 24 * 3_600_000 // the "ignored" mark of a message older than this is dropped
export const PREFILL_MAX = 60

// Who made a rule: a person on the screen, or an agent with whatsapp_ignore.
export type IgnoreBy = { kind: 'person'; id?: string } | { kind: 'agent'; id: string }

export interface WhatsAppIgnoreRule {
  id: string
  numberId: string
  chat: string // a conversation's id, or ALL_CHATS: every conversation of the number, groups included
  text: string // as typed: shown back as it was written
  mode: IgnoreMode
  by: IgnoreBy
  on: boolean // switched off: kept, but catches nothing
  createdAt: number
  hits: number // messages it caught (still kept)
  lastHitAt?: number
}

// One ignored message, as the screen and whatsapp_ignored list it.
export interface WhatsAppIgnored {
  id: string // the message id
  chat: string
  chatName: string
  text: string
  at: number
  senderName?: string // a group message: who wrote it
  ruleId: string
  ruleText: string
  ruleMode: IgnoreMode
}

// What a conversation message says about WhatsApp, when it is one of these (Message.whatsapp). The screens
// draw it from here, not from the text:
// - 'wake': the line posted in the agent's DM when messages woke it. Carries "Ignorar parecidas".
// - 'rule': an agent started ignoring a text (whatsapp_ignore). Carries "Ajustar" and "Desfazer".
// - 'ignored_day': one line per conversation per day, updated in place: how many were ignored today.
export interface WaNote {
  kind: 'wake' | 'rule' | 'ignored_day'
  numberId: string
  chat: string
  chatName: string
  ids?: string[] // 'wake': the messages that woke the agent
  prefill?: string // 'wake': the text "Ignorar parecidas" starts with (ignorePrefill of the last message)
  ruleId?: string // 'rule': the rule; 'wake': the rule made from this line, once one was (the line is struck through)
  ruleText?: string // 'rule'
  ruleMode?: IgnoreMode // 'rule'
  agentId?: string // 'rule': the agent that made it
  undone?: boolean // 'rule': the rule was taken back from this line
  count?: number // 'ignored_day'
  day?: string // 'ignored_day': YYYY-MM-DD, local time of the core
}

// The form both sides compare: no accents, no case, no WhatsApp marks (*bold*, _italic_, ~strike~), spaces folded.
export function normalizeIgnore(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

// Whether a text may be a rule: long enough once normalized, not too long as typed.
export const ignoreTextOk = (text: string): boolean => normalizeIgnore(text).length >= IGNORE_MIN && text.trim().length <= IGNORE_MAX

export function ruleMatches(rule: Pick<WhatsAppIgnoreRule, 'chat' | 'text' | 'mode' | 'on'>, chat: string, text: string): boolean {
  if (!rule.on) return false
  if (rule.chat !== ALL_CHATS && rule.chat !== chat) return false
  const want = normalizeIgnore(rule.text)
  if (want.length < IGNORE_MIN) return false
  const got = normalizeIgnore(text)
  return rule.mode === 'is' ? got === want : got.includes(want)
}

// The first rule that catches this message, if any. A rule for that very conversation goes before an every-conversation one.
export function firstMatch<R extends Pick<WhatsAppIgnoreRule, 'chat' | 'text' | 'mode' | 'on'>>(rules: readonly R[], chat: string, text: string): R | undefined {
  return rules.find((r) => r.chat === chat && ruleMatches(r, chat, text)) ?? rules.find((r) => r.chat === ALL_CHATS && ruleMatches(r, chat, text))
}

// What "Ignorar parecidas" starts with: the message's first line that has letters, without emoji or WhatsApp
// marks, cut at PREFILL_MAX on a word. "❓ *PERGUNTA NO WEBINAR DO CHAT* Nome: …" → "PERGUNTA NO WEBINAR DO CHAT Nome: …".
export function ignorePrefill(text: string): string {
  const lines = text.split('\n').map((l) =>
    l
      .replace(/[*_~`]/g, '')
      .replace(/[^\p{L}\p{N}\s.,:;!?@#&()/'"-]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
  const line = lines.find((l) => /\p{L}/u.test(l)) ?? ''
  if (line.length <= PREFILL_MAX) return line
  const cut = line.slice(0, PREFILL_MAX)
  const space = cut.lastIndexOf(' ')
  return (space > 20 ? cut.slice(0, space) : cut).trim()
}

const KINDS: readonly WaNote['kind'][] = ['wake', 'rule', 'ignored_day']

const noteText = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)

// A note read back from the database: anything that does not look like one is dropped, never thrown.
export function parseWaNote(raw: unknown): WaNote | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    const numberId = noteText(v?.['numberId'], 200)
    const chat = noteText(v?.['chat'], 300)
    if (!v || !KINDS.includes(v['kind'] as WaNote['kind']) || !numberId || !chat) return undefined
    const ids = Array.isArray(v['ids']) ? v['ids'].filter((x): x is string => typeof x === 'string').slice(0, 100) : undefined
    const mode = v['ruleMode'] === 'is' ? 'is' : v['ruleMode'] === 'has' ? 'has' : undefined
    const prefill = noteText(v['prefill'], 300)
    const ruleId = noteText(v['ruleId'], 100)
    const ruleText = noteText(v['ruleText'], 300)
    const agentId = noteText(v['agentId'], 100)
    const day = noteText(v['day'], 10)
    return {
      kind: v['kind'] as WaNote['kind'],
      numberId,
      chat,
      chatName: noteText(v['chatName'], 300) ?? '',
      ...(ids ? { ids } : {}),
      ...(prefill ? { prefill } : {}),
      ...(ruleId ? { ruleId } : {}),
      ...(ruleText ? { ruleText } : {}),
      ...(mode ? { ruleMode: mode } : {}),
      ...(agentId ? { agentId } : {}),
      ...(v['undone'] === true ? { undone: true } : {}),
      ...(typeof v['count'] === 'number' ? { count: v['count'] } : {}),
      ...(day ? { day } : {})
    }
  } catch {
    return undefined
  }
}
