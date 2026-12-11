// The one question behind "automatic work that needs the person": a routine's or a board task's finished reply
// that, read by Jev, asks the person to decide, approve, provide something or solve a problem only they can.
// Asked of the 'routing' classifier (Settings › Classifiers), with a 4 s cap; no key, no answer: undefined, and
// the notice stays as the person's settings decided.
import type { ClassifierConfig, ClassifierJob } from '../shared/classifiers'
import { L } from '../shared/lang'
import { ask, type ClassifierQuestion } from './classifiers'

const TIMEOUT_MS = 4000
const HEAD = 1000
const TAIL = 2500 // what is asked usually comes at the end

export interface NeedsPersonDeps {
  target(job?: ClassifierJob): ClassifierConfig | undefined
  key(job?: ClassifierJob): Promise<string | undefined>
  fetch?: typeof fetch
}

// undefined when there is nothing to ask with (no classifier source at all).
export function needsPersonJudge(deps: NeedsPersonDeps | undefined): ((text: string) => Promise<boolean | undefined>) | undefined {
  if (!deps) return undefined
  return async (text) => {
    const target = deps.target('routing')
    if (!target) return undefined
    const key = await deps.key('routing')
    if (!key) return undefined
    const state = text.length > HEAD + TAIL ? `${text.slice(0, HEAD)}\n[...]\n${text.slice(-TAIL)}` : text
    const questions: ClassifierQuestion[] = [
      {
        name: 'needs',
        type: 'choice',
        instructions: L('core.attentionJev.doesThisReplyFromAutomatic'),
        criteria: {
          sim: L('core.attentionJev.itAsksForADecisionAnApproval'),
          nao: L('core.attentionJev.itIsOnlyAResultAReportOr')
        }
      }
    ]
    const answers = await ask({ target, key, state, questions, timeoutMs: TIMEOUT_MS, fetch: deps.fetch })
    if ('error' in answers) return undefined
    const a = answers['needs']
    if (typeof a?.probabilities?.['sim'] === 'number') return a.probabilities['sim'] >= 0.5
    return a?.choice === undefined ? undefined : a.choice === 'sim'
  }
}
