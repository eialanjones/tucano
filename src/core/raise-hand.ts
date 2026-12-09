// `acionar_pessoa`: an agent whose work nobody is waiting for (the board's, a routine's, an agent's) raises a
// hand when it needs the person. It is the only way automatic work calls someone; the notifier still decides
// how (src/core/attention.ts), and an agent that keeps calling goes quiet after DAILY_RAISES a day.
import { L } from '../shared/lang'
import type { ToolDef } from './gateway'

export const DAILY_RAISES = 3 // per agent, per person, per day
export const RAISE_REASON_MAX = 140

export const ACIONAR_PESSOA: ToolDef = {
  name: 'acionar_pessoa',
  get description() {
    return L(
      'Chama a pessoa. Use só quando você precisa dela pra seguir (uma decisão, um acesso, algo que só ela faz) ou achou algo que ela precisa saber hoje. Nunca use pra dizer que terminou: o resultado vai na resposta.',
      'Calls the person. Use it only when you need them to go on (a decision, an access, something only they can do) or found something they must know today. Never use it to say you finished: the result goes in the reply.'
    )
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        motivo: { type: 'string', description: L(`O motivo em uma linha (até ${RAISE_REASON_MAX} caracteres).`, `The reason in one line (up to ${RAISE_REASON_MAX} characters).`) },
        urgente: { type: 'boolean', description: L('Só quando não pode esperar horas.', 'Only when it cannot wait hours.') }
      },
      required: ['motivo']
    }
  }
}

// What routine and board runs are told, so they know the way to reach the person (and when not to).
export const raiseHandHint = (me: string): string =>
  L(
    `Ninguém está esperando esta resposta: ela não avisa ${me}. Se você precisar de ${me} pra seguir (uma decisão, um acesso, algo que só ${me} faz) ou achou algo que ${me} precisa saber hoje, chame acionar_pessoa com o motivo em uma linha. Pra perguntar com opções, use a pergunta normal. Não chame só pra dizer que terminou.`,
    `Nobody is waiting for this reply: it does not notify ${me}. If you need ${me} to go on (a decision, an access, something only ${me} does) or found something ${me} needs to know today, call acionar_pessoa with the reason in one line. To ask with options, use the normal question. Do not call it just to say you finished.`
  )

// Midnight of the day `now` falls on, in the server's local time.
export const startOfDay = (now: number): number => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
