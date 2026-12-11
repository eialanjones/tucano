// The one question behind "follow without @": the person's message has no @, but they called an agent a
// moment ago. Does it go on with that agent? Asked of a classifier (Settings › Classifiers), and only after the
// deterministic rules (src/shared/continuation.ts) found an agent to ask about.
import type { ClassifierConfig } from '../shared/classifiers'
import { L } from '../shared/lang'
import type { Agent } from '../shared/types'
import { ask, type ClassifierQuestion } from './classifiers'

export const FOLLOW_RUN_AT = 0.75 // at least this: the agent answers, as if it had been called
export const FOLLOW_OFFER_AT = 0.4 // from here to the line above: the person is asked ("Chamar?")
const TIMEOUT_MS = 4000

// How likely the last line of the transcript goes on with `agent`; undefined when the classifier fails.
export async function decideFollow(opts: {
  target: ClassifierConfig
  key: string
  agent: Pick<Agent, 'name' | 'handle'>
  transcript: { who: string; text: string }[]
  fetch?: typeof fetch
}): Promise<number | undefined> {
  const name = opts.agent.name
  const questions: ClassifierQuestion[] = [
    {
      name: 'follow',
      type: 'choice',
      instructions: L('core.continuation.doesTheLastMessageOfTheConversation', { name }),
      criteria: {
        continua: L('core.continuation.lastMessageGoesOnWithName', { name }),
        pessoas: L('core.continuation.lastMessageTalksToOrAbout'),
        encerra: L('core.continuation.lastMessageThanksSaysOkOr'),
        novo: L('core.continuation.lastMessageIsANewSubject', { name })
      }
    }
  ]
  const state = opts.transcript.map((l) => `${l.who}: ${l.text}`).join('\n')
  const answers = await ask({ target: opts.target, key: opts.key, state, questions, timeoutMs: TIMEOUT_MS, fetch: opts.fetch })
  if ('error' in answers) return undefined
  const a = answers['follow']
  if (typeof a?.probabilities?.['continua'] === 'number') return a.probabilities['continua']
  return a?.choice === undefined ? undefined : a.choice === 'continua' ? 1 : 0
}
