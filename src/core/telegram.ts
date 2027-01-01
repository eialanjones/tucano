// The phone (spec §19): a Telegram bot of the user's own sends approvals with
// buttons, agents' questions (answered by replying to them) and what routines
// did. The app asks Telegram for updates (long polling), so nothing needs to
// reach this Mac. It answers only the chat paired with a code shown in the app.
import { randomInt, timingSafeEqual } from 'node:crypto'
import { L } from '../shared/lang'
import { offline, UserError } from '../shared/errors'
import { CONNECT_ACCOUNT, CONNECT_SERVICE, type Approval, type Message, type TelegramInfo } from '../shared/types'
import type { Secrets } from './secrets'
import { INTERNAL_BROWSER_LINK, linkHost, linkRisk, questionsAsText, questionsOf, type AskLink } from '../shared/questions'
import { COFRE, COFRE_CHAVE, ROTINA_WEBHOOK } from '../shared/vault'

const API = 'https://api.telegram.org'
const TOKEN = 'telegram:token'
const CHAT = 'telegram:chat'
const POLL_SECONDS = 50
const RETRY_MS = 15_000
const MAX_TEXT = 3_500 // Telegram allows 4096 per message

// Telegram's refusal, in what to do: the token was revoked, or another app reads the same bot.
export const refused = (status: number, description?: string): UserError =>
  new UserError(
    status === 401
      ? L('core.telegram.botsTokenIsntValidAnymore')
      : status === 409
        ? L('core.telegram.anotherAppIsReadingThisBot')
        : L('core.telegram.telegramRefusedDescription', { description: description ?? status })
  )

type Fetch = typeof fetch
type Update = {
  update_id: number
  message?: { message_id: number; chat: { id: number; first_name?: string; username?: string; title?: string }; text?: string; reply_to_message?: { message_id: number } }
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } }
}

export interface TelegramDeps {
  secrets: Pick<Secrets, 'get' | 'set'>
  decide(approvalId: string, decision: 'approved' | 'refused', reason?: string): Promise<void>
  approval(id: string): Approval | undefined
  answer(conversationId: string, text: string, threadId?: string): void // a reply to a question, as if I wrote it in the app (in its thread)
  changed(): void // the bot or the pairing changed: settings show it
  fetch?: Fetch
}

export class Telegram {
  private bot?: string
  private chat?: { id: number; name: string }
  private code = String(randomInt(100_000, 1_000_000))
  private tries = 0
  private error?: string
  private loop?: AbortController
  private offset = 0
  private questions = new Map<number, { conversationId: string; threadId?: string }>() // Telegram message id → where it was asked

  constructor(private deps: TelegramDeps) {}

  private get f(): Fetch {
    return this.deps.fetch ?? fetch
  }

  info(): TelegramInfo {
    return { bot: this.bot, chat: this.chat?.name, code: this.bot && !this.chat ? this.code : undefined, error: this.error }
  }

  async start(): Promise<void> {
    const token = await this.deps.secrets.get(TOKEN)
    if (!token) return
    this.chat = (await this.deps.secrets.get(CHAT).then((s) => (s ? (JSON.parse(s) as { id: number; name: string }) : undefined))) ?? undefined
    try {
      this.bot = await this.me(token)
      this.error = undefined
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
    this.deps.changed()
    this.listen(token)
  }

  stop(): void {
    this.loop?.abort()
    this.loop = undefined
  }

  // Checked with Telegram before it's saved; null forgets the bot and the pairing.
  async setToken(token: string | null): Promise<void> {
    const t = token?.trim()
    if (t) await this.me(t)
    this.stop()
    await this.deps.secrets.set(TOKEN, t || undefined)
    await this.deps.secrets.set(CHAT, undefined)
    this.bot = undefined
    this.chat = undefined
    this.error = undefined
    this.code = String(randomInt(100_000, 1_000_000))
    if (t) await this.start()
    else this.deps.changed()
  }

  async unpair(): Promise<void> {
    await this.deps.secrets.set(CHAT, undefined)
    this.chat = undefined
    this.code = String(randomInt(100_000, 1_000_000))
    this.deps.changed()
  }

  private async me(token: string): Promise<string> {
    let res: Response
    try {
      res = await this.f(`${API}/bot${token}/getMe`, { signal: AbortSignal.timeout(10_000) })
    } catch {
      throw new Error(L('core.telegram.iCouldntReachTelegramCheck'))
    }
    const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: { username?: string } } | null
    if (!res.ok || !body?.ok) throw new Error(L('core.telegram.telegramRefusedThatToken'))
    return `@${body.result?.username ?? 'bot'}`
  }

  private async api(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const token = await this.deps.secrets.get(TOKEN)
    if (!token) return undefined
    const res = await this.f(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: signal ?? AbortSignal.timeout(15_000)
    })
    const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; description?: string } | null
    if (!body?.ok) throw refused(res.status, body?.description)
    return body.result
  }

  private listen(token: string): void {
    this.stop()
    const ctl = new AbortController()
    this.loop = ctl
    void (async () => {
      while (!ctl.signal.aborted) {
        try {
          const res = await this.f(`${API}/bot${token}/getUpdates?timeout=${POLL_SECONDS}&offset=${this.offset}&allowed_updates=${encodeURIComponent('["message","callback_query"]')}`, {
            signal: AbortSignal.any([ctl.signal, AbortSignal.timeout((POLL_SECONDS + 10) * 1000)])
          })
          const body = (await res.json()) as { ok: boolean; result?: Update[]; description?: string }
          if (!body.ok) throw refused(res.status, body.description)
          for (const u of body.result ?? []) {
            this.offset = u.update_id + 1
            await this.handle(u).catch((e: unknown) => console.error('[telegram]', e))
          }
          if (this.error) {
            this.error = undefined
            this.deps.changed()
          }
        } catch (e) {
          if (ctl.signal.aborted) return
          // Telegram said no (and why), or it didn't answer at all: the loop asks again in a moment.
          const why =
            e instanceof UserError
              ? e.message
              : offline(e)
                ? L('core.telegram.noInternetIllTryAgainOnMy')
                : L('core.telegram.telegramDidntAnswerProperly')
          if (why !== this.error) {
            this.error = why
            this.deps.changed()
          }
          await new Promise((r) => setTimeout(r, RETRY_MS))
        }
      }
    })()
  }

  private async handle(u: Update): Promise<void> {
    const m = u.message
    if (m?.text !== undefined) {
      if (!this.chat) {
        // Pairing: only someone who sees the code in the app can take the bot.
        const guess = m.text.replace('/start', '').trim()
        const a = Buffer.from(guess)
        const b = Buffer.from(this.code)
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          this.tries++
          if (this.tries >= 10) {
            this.code = String(randomInt(100_000, 1_000_000))
            this.tries = 0
            this.deps.changed()
          }
          return
        }
        this.tries = 0
        this.chat = { id: m.chat.id, name: m.chat.title ?? m.chat.first_name ?? m.chat.username ?? 'Telegram' }
        await this.deps.secrets.set(CHAT, JSON.stringify(this.chat))
        this.deps.changed()
        await this.send(
          L('core.telegram.doneThisChatGetsTheApprovals')
        )
        return
      }
      if (m.chat.id !== this.chat.id) return
      const asked = m.reply_to_message && this.questions.get(m.reply_to_message.message_id)
      if (asked) {
        this.deps.answer(asked.conversationId, m.text, asked.threadId)
        await this.send(L('core.telegram.iSentYourAnswer'), { reply_to_message_id: m.message_id })
      } else {
        await this.send(L('core.telegram.toAnswerAnAgentReplyToThe'))
      }
      return
    }

    const q = u.callback_query
    if (!q?.data || !this.chat || q.message?.chat.id !== this.chat.id) return
    const [kind, id, action] = q.data.split(':')
    const ap = kind === 'ap' && id ? this.deps.approval(id) : undefined
    const edit = (text: string, buttons?: unknown): Promise<unknown> =>
      this.api('editMessageText', { chat_id: this.chat!.id, message_id: q.message!.message_id, text, ...(buttons ? { reply_markup: buttons } : {}) })
    if (!ap || ap.state !== 'pending') {
      await this.api('answerCallbackQuery', { callback_query_id: q.id, text: L('core.telegram.thatRequestWasAlreadyDecided') })
      if (ap) await edit(`${approvalText(ap)}\n\n${ap.state === 'approved' ? L('core.telegram.approved') : ap.state === 'refused' ? L('core.telegram.refused') : L('core.telegram.expired')}`).catch(() => {})
      return
    }
    if (action === 'ok' && ap.highRisk) {
      // In the app this needs a long press; here, a second tap.
      await this.api('answerCallbackQuery', { callback_query_id: q.id })
      await edit(`${approvalText(ap)}\n\n${L('core.telegram.highRiskAreYouSure')}`, {
        inline_keyboard: [[{ text: L('core.telegram.yesRunIt'), callback_data: `ap:${ap.id}:sure` }, { text: L('core.telegram.refuse'), callback_data: `ap:${ap.id}:no` }]]
      })
      return
    }
    const approve = action === 'ok' || action === 'sure'
    // A key or a login asked for (request_key) is pasted in the app's card, never typed into a chat.
    if (approve && ap.connectorId === COFRE) {
      await this.api('answerCallbackQuery', { callback_query_id: q.id, text: L('core.telegram.pasteTheKeyInTheCardInTucano') })
      return
    }
    // A team key, or an address from outside, is approved in the app's card, not from a chat: a yes here decides nothing (ok and sure both land here).
    if (approve && (ap.connectorId === COFRE_CHAVE || ap.connectorId === ROTINA_WEBHOOK)) {
      await this.api('answerCallbackQuery', { callback_query_id: q.id, text: L('core.telegram.approveThisInTheApp') })
      return
    }
    // An account asked for (request_account) is connected in the app's card: a yes here would connect nothing.
    if (approve && (ap.tool === CONNECT_ACCOUNT || ap.tool === CONNECT_SERVICE)) {
      await this.api('answerCallbackQuery', { callback_query_id: q.id, text: L('core.telegram.connectTheAccountInTheCard') })
      return
    }
    await this.api('answerCallbackQuery', { callback_query_id: q.id, text: approve ? L('core.telegram.approved2') : L('core.telegram.refused2') })
    await edit(`${approvalText(ap)}\n\n${approve ? L('core.telegram.approvedFromTelegram') : L('core.telegram.refusedFromTelegram')}`)
    await this.deps.decide(ap.id, approve ? 'approved' : 'refused', approve ? undefined : L('core.telegram.refusedFromTelegram2'))
  }

  private async send(text: string, extra: Record<string, unknown> = {}): Promise<number | undefined> {
    if (!this.chat) return undefined
    const r = (await this.api('sendMessage', { chat_id: this.chat.id, text: clip(text), ...extra }).catch((e: unknown) => console.error('[telegram]', e))) as { message_id?: number } | undefined
    return r?.message_id
  }

  // ---------- what goes to the phone ----------

  async approvalAsked(ap: Approval, agentName: string): Promise<void> {
    if (ap.connectorId === COFRE_CHAVE) {
      const { nome, hasCom, com } = keyWords(ap)
      await this.send(
        `${L('core.telegram.keyAsked', { agentName, nome, hasCom, com })}${ap.why ? `\n\n${ap.why}` : ''}\n\n${L('core.telegram.approveItInTheCardInTheConversation')}`,
        { reply_markup: { inline_keyboard: [[{ text: L('core.telegram.refuse'), callback_data: `ap:${ap.id}:no` }]] } }
      )
      return
    }
    if (ap.connectorId === ROTINA_WEBHOOK) {
      await this.send(`${L('core.telegram.alertAsked', { agentName, nome: String(ap.args['nome'] ?? '') })}${ap.why ? `\n\n${ap.why}` : ''}\n\n${L('core.telegram.approveItInTheCardInTheConversation')}`, {
        reply_markup: { inline_keyboard: [[{ text: L('core.telegram.refuse'), callback_data: `ap:${ap.id}:no` }]] }
      })
      return
    }
    if (ap.connectorId === COFRE) {
      const what = typeof ap.args['name'] === 'string' ? L('core.telegram.nomeKey', { keyName: ap.args['name'] }) : L('core.telegram.loginForSite', { site: String(ap.args['site'] ?? '') })
      await this.send(
        `${L('core.telegram.agentnameAsksForWhat', { agentName, what })}${ap.why ? `\n\n${ap.why}` : ''}\n\n${L('core.telegram.pasteItInTheCardInTheConversation')}`,
        { reply_markup: { inline_keyboard: [[{ text: L('core.telegram.refuse'), callback_data: `ap:${ap.id}:no` }]] } }
      )
      return
    }
    if (ap.tool === CONNECT_ACCOUNT || ap.tool === CONNECT_SERVICE) {
      await this.send(
        `${ap.tool === CONNECT_SERVICE ? L('core.runs.nameAsksToConnectService', { name: agentName, service: ap.connectorName }) : L('core.telegram.agentnameAsksYouToConnect', { agentName, connectorName: ap.connectorName })}${ap.why ? `\n\n${ap.why}` : ''}\n\n${L('core.telegram.connectItInTheCardInTheConversation')}`,
        { reply_markup: { inline_keyboard: [[{ text: L('core.telegram.notNow'), callback_data: `ap:${ap.id}:no` }]] } }
      )
      return
    }
    await this.send(`${L('core.telegram.agentnameAsksForApproval', { agentName })}\n\n${approvalText(ap)}`, {
      reply_markup: { inline_keyboard: [[{ text: L('core.telegram.approve'), callback_data: `ap:${ap.id}:ok` }, { text: L('core.telegram.refuse'), callback_data: `ap:${ap.id}:no` }]] }
    })
  }

  async questionAsked(msg: Message, agentName: string, where: string): Promise<void> {
    const questions = questionsOf(msg.run)
    if (!questions.length) return
    const text = questionsAsText(questions)
    // The context the agent wrote for the card goes first; its web links go as buttons where Telegram takes them (the browser panel is the app's).
    const context = msg.run?.askContext
    const links = (context?.links ?? []).filter((l) => l.url !== INTERNAL_BROWSER_LINK && linkHost(l.url))
    const warnings = [...new Set(links.map((l) => linkRisk(l.label, l.url)).filter((r): r is string => !!r))].map((r) => `⚠ ${r}`)
    const before = [context?.text.trim(), ...warnings].filter(Boolean).join('\n')
    const askedIn = msg.threadId ? { threadId: msg.threadId } : {}
    // A message takes one kind of keyboard: with links, the buttons go on one message and the reply is asked on the next.
    if (links.length) {
      const lead = `${L('core.telegram.agentnameAsksWhere', { agentName, where })}${before ? `\n\n${before}` : ''}`
      const asLines = (ls: AskLink[]): string => ls.map((l) => `${riskMark(l)}${l.label}: ${l.url}`).join('\n')
      const plain = links.filter((l) => !buttonable(l))
      const id = await this.sendLinks(plain.length ? `${lead}\n\n${asLines(plain)}` : lead, links.filter(buttonable), `${lead}\n\n${asLines(links)}`)
      if (id) this.questions.set(id, { conversationId: msg.conversationId, ...askedIn })
      const ask = await this.send(L('core.telegram.textReplyToThisMessage', { text }), { reply_markup: { force_reply: true, input_field_placeholder: L('core.telegram.yourAnswer') } })
      if (ask) this.questions.set(ask, { conversationId: msg.conversationId, ...askedIn })
      return
    }
    const id = await this.send(
      L('core.telegram.agentnameAsksWhereTextReply2', { agentName, where, hasBefore: !!before, before, text }),
      { reply_markup: { force_reply: true, input_field_placeholder: L('core.telegram.yourAnswer') } }
    )
    if (id) this.questions.set(id, { conversationId: msg.conversationId, ...askedIn })
  }

  // Telegram refuses a button it can't take: the same message then goes as text, so the question still arrives.
  private async sendLinks(text: string, buttons: AskLink[], fallback: string): Promise<number | undefined> {
    if (!buttons.length) return this.send(text)
    if (!this.chat) return undefined
    try {
      const r = (await this.api('sendMessage', {
        chat_id: this.chat.id,
        text: clip(text),
        reply_markup: { inline_keyboard: buttons.map((l) => [{ text: `${riskMark(l)}${l.label}`, url: l.url }]) }
      })) as { message_id?: number } | undefined
      return r?.message_id
    } catch (e) {
      console.error('[telegram]', e)
      return this.send(fallback)
    }
  }

  async notice(title: string, body: string): Promise<void> {
    for (const chunk of splitIntoChunks(`${title}\n\n${body}`, MAX_TEXT)) await this.send(chunk)
  }
}

function approvalText(ap: Approval): string {
  if (ap.connectorId === ROTINA_WEBHOOK) return `${L('core.telegram.alertApprovalText', { nome: String(ap.args['nome'] ?? '') })}${ap.why ? `\n\n${ap.why}` : ''}`
  if (ap.connectorId === COFRE_CHAVE) {
    const { nome, hasCom, com } = keyWords(ap)
    return `${L('core.telegram.keyApprovalText', { nome, hasCom, com })}${ap.why ? `\n\n${ap.why}` : ''}`
  }
  const args = JSON.stringify(ap.args, null, 1)
  return `${ap.connectorName} · ${ap.tool}${ap.why ? `\n${L('core.telegram.reason')}: ${ap.why}` : ''}\n\n${args.length > 1500 ? `${args.slice(0, 1500)}…` : args}`
}

// A team key asked to be saved: its name and the colleagues it is for, as plain text for the phone.
function keyWords(ap: Approval): { nome: string; hasCom: boolean; com: string } {
  const com = Array.isArray(ap.args['com']) ? ap.args['com'].filter((c): c is string => typeof c === 'string') : []
  return { nome: typeof ap.args['nome'] === 'string' ? ap.args['nome'] : '', hasCom: com.length > 0, com: com.join(', ') }
}

const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s)

// Telegram takes a URL button only for a public https site: a local, bare or IP host goes as a text line instead.
const buttonable = (l: AskLink): boolean => {
  let u: URL
  try {
    u = new URL(l.url)
  } catch {
    return false
  }
  const host = u.hostname
  return u.protocol === 'https:' && host.includes('.') && host !== 'localhost' && !host.endsWith('.localhost') && !/^[\d.]+$/.test(host) && !host.includes(':')
}
const riskMark = (l: AskLink): string => (linkRisk(l.label, l.url) ? '⚠ ' : '')

// Cuts at the last line break that fits, and drops it; a line longer than maxLength is cut at maxLength.
export function splitIntoChunks(text: string, maxLength: number): string[] {
  const chunks: string[] = []
  let remaining = text

  while (remaining.length > maxLength) {
    const lineBreak = remaining.lastIndexOf('\n', maxLength)
    const endsAtLineBreak = lineBreak > 0
    const end = endsAtLineBreak ? lineBreak : maxLength

    chunks.push(remaining.slice(0, end))
    remaining = remaining.slice(endsAtLineBreak ? end + 1 : end)
  }

  chunks.push(remaining)
  return chunks
}
