// The WhatsApp lines an agent's DM carries beyond a wake's own note (Message.whatsapp, src/shared/whatsapp-ignore.ts):
// the day's count of ignored messages in a conversation, the rule an agent made, and the marks a person's click
// leaves on a line ("Ignorar parecidas" struck through, "Desfazer"). They are plain system messages saved and
// shown like any other, and never wake anyone or start a run.
import { createHash, randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import type { Message } from '../../shared/types'
import { chatKey } from './tools'
import type { WaNote, WhatsAppIgnoreRule } from '../../shared/whatsapp-ignore'
import type { Db } from '../db'

export { parseWaNote } from '../../shared/whatsapp-ignore'

const pad = (n: number): string => String(n).padStart(2, '0')
// The local day of the core, "2026-12-17".
export const dayOf = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export interface DmNotesHost {
  db: Pick<Db, 'message' | 'saveMessage' | 'agent'>
  emit(m: Message): void
  dm(agentId: string): string // the agent's DM with its owner
  thread(conversationId: string, chat: string, title: string): string // the thread a WhatsApp conversation's wakes go to in that DM
}

export class DmNotes {
  constructor(private h: DmNotesHost) {}

  private save(m: Message): void {
    this.h.db.saveMessage(m)
    this.h.emit({ ...m })
  }

  // Messages an ignore rule kept from waking an agent: one line per conversation per day in that conversation's thread,
  // updated in place, so a chatty bot costs one line and no run.
  ignoredToday(n: { numberId: string; numberName: string; chat: string; chatName: string; agentIds: string[] }): void {
    const now = Date.now()
    const day = dayOf(now)
    for (const agentId of n.agentIds) {
      const agent = this.h.db.agent(agentId)
      if (!agent || agent.archived) continue
      const conversationId = this.h.dm(agentId)
      const key = chatKey(n.numberId, n.chat)
      const id = `wa-ign-${createHash('sha256').update(`${conversationId}\n${key}\n${day}`).digest('hex').slice(0, 32)}`
      const old = this.h.db.message(id)
      const count = (old?.whatsapp?.count ?? 0) + 1
      const base: Message = old ?? { id, conversationId, author: { kind: 'system' }, text: '', at: now, threadId: this.h.thread(conversationId, key, `WhatsApp · ${n.numberName} · ${n.chatName}`) }
      this.save({ ...base, text: L('core.whatsapp.ignore.dayNote', { count, chat: n.chatName }), whatsapp: { kind: 'ignored_day', numberId: n.numberId, chat: n.chat, chatName: n.chatName, count, day } })
    }
  }

  // An agent made a rule: a line in its DM (the main line, where the person reads) says so.
  ruled(n: { agentId: string; numberId: string; chatName: string; rule: WhatsAppIgnoreRule }): void {
    const agent = this.h.db.agent(n.agentId)
    if (!agent) return
    const { rule } = n
    this.save({
      id: randomUUID(),
      conversationId: this.h.dm(n.agentId),
      author: { kind: 'system' },
      text: L('core.whatsapp.ignore.ruleNote', { agent: agent.name, text: rule.text, chat: n.chatName, exact: rule.mode === 'is' }),
      at: Date.now(),
      whatsapp: { kind: 'rule', numberId: n.numberId, chat: rule.chat, chatName: n.chatName, ruleId: rule.id, ruleText: rule.text, ruleMode: rule.mode, agentId: n.agentId }
    })
  }

  // "Ignorar parecidas" was pressed on a wake's line: it now points at the rule it made (and is struck through).
  // Only a line of that number's wake is changed.
  ruleMadeFrom(noteId: string, numberId: string, ruleId: string): void {
    const m = this.h.db.message(noteId)
    if (m?.whatsapp?.kind === 'wake' && m.whatsapp.numberId === numberId) this.save({ ...m, whatsapp: { ...m.whatsapp, ruleId } })
  }

  // "Desfazer" was pressed on an agent's rule line. Only the line of that very rule, of that number, is changed.
  ruleUndone(noteId: string, numberId: string, ruleId: string): void {
    const m = this.h.db.message(noteId)
    if (!m?.whatsapp || m.whatsapp.numberId !== numberId || m.whatsapp.ruleId !== ruleId) return
    if (m.whatsapp.kind === 'rule') this.save({ ...m, whatsapp: { ...m.whatsapp, undone: true } })
    // The wake line a rule was made from: taken back, the line reads as before and offers "Ignorar parecidas" again.
    else if (m.whatsapp.kind === 'wake') {
      const { ruleId: _gone, ...rest } = m.whatsapp
      this.save({ ...m, whatsapp: rest })
    }
  }
}
