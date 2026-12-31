// Called and not able to speak: the answer goes to the meeting's chat. It only looks things up.
import { L } from '../../shared/lang'
import type { MeetingsDeps } from './deps'
import { meetPrompt } from './prompt'
import type { Line, MeetingRow } from './store'
import { helpTask } from './text'

const CHAT_MAX = 450
const WRITTEN_MAX = 20
const RECENT_MS = 3 * 60_000

export interface AnswerHost {
  deps: MeetingsDeps
  row: MeetingRow
  access(): 'team' | 'guests'
  objective(access: 'team' | 'guests'): { objective?: string; aside?: boolean }
  people(): number
  lines(since: number): Line[]
  recent(): string
  words<T>(fn: () => T): T
  chat(text: string): Promise<void>
  answered(text: string): void
  save(): void
  over(): boolean
}

export class WrittenAnswers {
  private busy = false
  private overSaid = false

  constructor(private host: AnswerHost) {}

  async answer(question: string): Promise<void> {
    const { host } = this
    const { row, deps } = host
    if (this.busy) return
    const agent = deps.agent(row.agentId)
    if (!agent) return
    if (row.written >= WRITTEN_MAX) {
      if (this.overSaid) return
      this.overSaid = true
      return host.chat(host.words(() => L('core.meetings.chat.writtenOver')))
    }
    row.written++
    host.save()
    this.busy = true
    try {
      const access = host.access()
      let answer: string | undefined
      if (access === 'team') {
        const conversationId = deps.dm(row.agentId, row.askedBy)
        const title = host.words(() => L('core.meetings.helpTitle'))
        const task = host.words(() => helpTask(L('core.meetings.task.written', { question }), host.lines(Date.now() - RECENT_MS)))
        const reply = await deps.run({ agentId: row.agentId, personId: row.askedBy, conversationId, threadId: deps.thread(conversationId, `meet ${row.id}`, title), note: title, task, readOnly: true })
        if (reply?.run?.status === 'done') answer = reply.text
      } else {
        const [system, prompt] = host.words(() => [
          meetPrompt({ agent, team: deps.workspace(), access, written: true, people: host.people(), ...host.objective(access) }),
          L('core.meetings.prompt.question', { recent: host.recent(), question })
        ])
        answer = await deps.written(agent.id, system!, prompt!)
      }
      // A stranger came in while it was being written: not sent.
      if (host.over() || (access === 'team' && host.access() !== 'team')) return
      const text = (answer?.trim() || host.words(() => L('core.meetings.chat.noAnswer'))).slice(0, CHAT_MAX)
      await host.chat(text)
      host.answered(text)
    } finally {
      this.busy = false
    }
  }
}
