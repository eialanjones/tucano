// The agent itself, asked in the middle of a call. With a caller linked to their person, it does what was asked as
// them, in a thread of this call in their own conversation with it. Otherwise in the same thread as that person's
// messages, as work from outside. Either way what follows knows of it.
import { L } from '../../shared/lang'
import type { Db } from '../db'
import type { Runner } from '../runs'
import { chatKey } from '../whatsapp/tools'
import type { HelpAsk, HelpSaid } from './serve'
import { helpTask } from './text'

export interface CallHelpDeps {
  db: Db
  runner: Runner
  dm(agentId: string, personId: string): string
  numberName(numberId: string): string
  personName(numberId: string, chat: string): string | undefined
}

export async function callHelp(o: CallHelpDeps, ask: HelpAsk): Promise<HelpSaid> {
  const { db, runner } = o
  const agent = db.agent(ask.agentId)
  const conv = agent && !agent.archived ? db.conversation(o.dm(ask.agentId, ask.personId ?? db.ownerId())) : undefined
  if (!agent || !conv) return undefined
  const name = o.personName(ask.numberId, ask.chat) ?? L('core.calls.prompt.someone')
  const title = `WhatsApp · ${o.numberName(ask.numberId)} · ${name}`
  const note = `${title}: ${L('core.calls.helpNote')}`
  if (ask.personId) {
    const threadId = runner.inboundThread(conv.id, `call ${ask.callId}`, title)
    ask.placed?.({ agentId: agent.id, conversationId: conv.id, threadId })
    const reply = await runner.runMeeting(agent, conv, { act: ask.searched ? 'guests' : 'team', personId: ask.personId, ...(ask.answers ? { answers: ask.answers } : {}), threadId, note, task: helpTask(ask, name) })
    return reply && { text: reply.text, waits: reply.run?.status === 'waiting_approval' }
  }
  const reply = await runner.runInbound(agent, conv, note, helpTask(ask, name), chatKey(ask.numberId, ask.chat), title, undefined, true)
  const status = reply?.run?.status
  return reply && (status === 'done' || status === 'waiting_approval') ? { text: reply.text, waits: status === 'waiting_approval' } : undefined
}
