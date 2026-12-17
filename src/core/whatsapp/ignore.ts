// What the service does with ignore rules (src/shared/whatsapp-ignore.ts): making, switching and removing them,
// listing what they caught, and handing a caught message to the agent after all. The service in index.ts lends
// the host and only delegates here; the checks live here so a person's click and an agent's tool agree.
import { randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import { UserError } from '../../shared/errors'
import { ALL_CHATS, type WhatsAppNumber } from '../../shared/whatsapp'
import { ignoreTextOk, AGENT_ALL_MIN, IGNORE_MIN, IGNORE_MAX, normalizeIgnore, type IgnoreBy, type IgnoreMode, type WhatsAppIgnored, type WhatsAppIgnoreRule } from '../../shared/whatsapp-ignore'
import type { Arrivals } from './inbound'
import type { NumberRow, WhatsAppStore } from './store'

export interface IgnoreHost {
  store(): WhatsAppStore
  need(id: unknown): NumberRow // the number, or the "that number no longer exists" refusal
  view(id: string): WhatsAppNumber
  changed(): void
  arrivals: Arrivals
}

export interface IgnoreInput {
  chat: string
  text: string
  mode: IgnoreMode
  by: IgnoreBy
}

export class Ignores {
  constructor(private h: IgnoreHost) {}

  // A rule with the same words, comparison and conversation is the same rule: switched on if it was off, never made twice.
  add(id: string, input: IgnoreInput): { number: WhatsAppNumber; rule: WhatsAppIgnoreRule } {
    const n = this.h.need(id)
    const text = typeof input?.text === 'string' ? input.text.trim() : ''
    if (!ignoreTextOk(text)) throw new UserError(text.length > IGNORE_MAX ? L('core.whatsapp.ignore.textTooLong', { max: IGNORE_MAX }) : L('core.whatsapp.ignore.textTooShort', { min: IGNORE_MIN }))
    if (input.mode !== 'has' && input.mode !== 'is') throw new UserError(L('core.whatsapp.ignore.modeUnknown'))
    // An agent's rule for every conversation must be specific enough not to catch what matters by chance.
    if (input.chat === ALL_CHATS && input.by.kind === 'agent' && normalizeIgnore(text).length < AGENT_ALL_MIN) throw new UserError(L('core.whatsapp.ignore.everyChatTextShort'))
    const store = this.h.store()
    if (input.chat !== ALL_CHATS && !store.chat(n.id, input.chat)) throw new UserError(L('core.whatsapp.ignore.chatUnknown'))
    const same = store.ignores.rules(n.id).find((r) => r.chat === input.chat && r.mode === input.mode && normalizeIgnore(r.text) === normalizeIgnore(text))
    if (same && !same.on) store.ignores.setRule(n.id, same.id, true)
    const rule: WhatsAppIgnoreRule = same ? { ...same, on: true } : { id: randomUUID(), numberId: n.id, chat: input.chat, text, mode: input.mode, by: input.by, on: true, createdAt: Date.now(), hits: 0 }
    if (!same) store.ignores.addRule(rule)
    this.h.changed()
    return { number: this.h.view(n.id), rule }
  }

  set(id: string, ruleId: string, on: boolean): WhatsAppNumber {
    const n = this.h.need(id)
    if (!this.h.store().ignores.setRule(n.id, String(ruleId), on === true)) throw new UserError(L('core.whatsapp.ignore.ruleGone'))
    this.h.changed()
    return this.h.view(n.id)
  }

  // A rule already gone is no error: the person's click and the agent's undo may both arrive.
  remove(id: string, ruleId: string): WhatsAppNumber {
    const n = this.h.need(id)
    this.h.store().ignores.removeRule(n.id, String(ruleId))
    this.h.changed()
    return this.h.view(n.id)
  }

  list(id: string, q: { ruleId?: string | undefined; chat?: string | undefined }): WhatsAppIgnored[] {
    const n = this.h.need(id)
    return this.h.store().ignores.ignored(n.id, { ...(q?.ruleId ? { ruleId: String(q.ruleId) } : {}), ...(q?.chat ? { chat: String(q.chat) } : {}) })
  }

  // Wakes the agent that answers in this conversation with these messages, now.
  deliver(id: string, chat: string, ids: string[]): void {
    const n = this.h.need(id)
    if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string')) throw new UserError(L('core.whatsapp.ignore.pickMessages'))
    const out = this.h.arrivals.deliverIgnored(n.id, String(chat), ids)
    if (out === 'nobody') throw new UserError(L('core.whatsapp.ignore.nobodyAnswers'))
    if (out === 'paused') throw new UserError(L('core.whatsapp.ignore.chatPaused'))
    if (out === 'none') throw new UserError(L('core.whatsapp.ignore.nothingToHandOver'))
  }
}
