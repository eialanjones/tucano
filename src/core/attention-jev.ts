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
        instructions: L(
          'Esta resposta de trabalho automático pede que a pessoa decida, aprove, forneça algo, ou avisa de um problema que só ela pode resolver?',
          'Does this reply from automatic work ask the person to decide, approve, provide something, or report a problem only they can solve?'
        ),
        criteria: {
          sim: L(
            'Pede uma decisão, uma aprovação ou algo da pessoa, ou relata um problema que só ela resolve (acesso, pagamento, conta, escolha).',
            'It asks for a decision, an approval or something from the person, or reports a problem only they can solve (access, payment, account, a choice).'
          ),
          nao: L(
            'É só um resultado, um relatório ou um aviso de que deu certo: nada que a pessoa precise fazer.',
            'It is only a result, a report or a note that it went well: nothing the person has to do.'
          )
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
