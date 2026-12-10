// "Ajustar um por um": every kind of notice, in groups, with how it reaches the person. A kind left at
// what the pacote says carries no choice of its own, so changing the pacote still changes it.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { PRESETS, typeLabel, levelLabel, type AttentionPrefs, type Level, type NoticeType } from '../../../../shared/attention'
import { savePrefs, type Stats } from './attention-data'
import { Seg } from './attention-parts'

// The two that cannot wait are never switched off.
export const NEVER_OFF: readonly NoticeType[] = ['approval_risk', 'question']

const GROUPS = (): { title: string; types: NoticeType[] }[] => [
  { title: L('Precisa de você', 'Needs you'), types: ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'task_suggested', 'raised_hand', 'task_waiting', 'task_for_me'] },
  { title: L('Deu errado', 'Went wrong'), types: ['failed', 'goal_alert', 'account_limit'] },
  { title: L('Terminou', 'Finished'), types: ['done_mine', 'done_auto', 'routine_result'] },
  { title: L('Conversa', 'Conversation'), types: ['mention', 'direct_message'] },
  { title: L('Resumo', 'Summary'), types: ['digest'] }
]

const SUB = (t: NoticeType): string | undefined => {
  switch (t) {
    case 'delivery_for_me': return L('Uma entrega que só você pode aceitar.', 'A delivery only you can accept.')
    case 'raised_hand': return L('O agente levanta a mão quando precisa de você.', 'The agent raises a hand when it needs you.')
    case 'task_for_me': return L('Alguém passou uma tarefa para você: ela fica na raia "Comigo" do Quadro.', 'Someone gave you a task: it sits in the "With me" lane of the Board.')
    case 'task_waiting': return L('Uma tarefa esperou três vezes pela mesma coisa e parou.', 'A task waited three times for the same thing and stopped.')
    case 'done_auto': return L('Quadro, revisão e pedidos entre agentes.', 'Board, review and requests between agents.')
    case 'routine_result': return L('"Sem novidade." nunca avisa.', '"Nothing new." never notifies.')
    case 'approval_risk': return L('Nunca fica desligado.', 'Never switched off.')
    case 'question': return L('Nunca fica desligado.', 'Never switched off.')
    default: return undefined
  }
}

export const levelOf = (prefs: AttentionPrefs, t: NoticeType): Level => prefs.types?.[t] ?? PRESETS[prefs.preset][t]

// How many came in the week, said honestly: with less than a week of history it says "até agora".
function countWords(stats: Stats | null, t: NoticeType): string {
  if (!stats) return ''
  const c = stats.byType[t]
  const n = c ? c.call + c.quiet + c.off : 0
  if (n === 0) return L('nenhum ainda', 'none yet')
  return stats.days >= 7 ? L(`${n} na semana`, `${n} this week`) : L(`${n} até agora`, `${n} so far`)
}

export function AttentionTypes({ prefs, stats }: { prefs: AttentionPrefs; stats: Stats | null }): ReactNode {
  const choose = (t: NoticeType, level: Level): void => {
    const types = { ...prefs.types }
    if (PRESETS[prefs.preset][t] === level) delete types[t]
    else types[t] = level
    void savePrefs({ types })
  }
  return (
    <div className="att-types">
      {GROUPS().map((g) => (
        <div key={g.title}>
          <div className="att-types__group">{g.title}</div>
          {g.types.map((t) => {
            const levels: Level[] = NEVER_OFF.includes(t) ? ['call', 'quiet'] : ['call', 'quiet', 'off']
            const level = levelOf(prefs, t)
            return (
              <div key={t} className="att-line">
                <div className="att-line__text">
                  <div>{typeLabel(t)}</div>
                  {SUB(t) && <div className="att-line__sub">{SUB(t)}</div>}
                </div>
                <span className="att-count">{countWords(stats, t)}</span>
                <Seg label={typeLabel(t)} value={level} options={levels.map((l) => ({ value: l, label: levelLabel(l) }))} onChange={(l) => choose(t, l)} />
              </div>
            )
          })}
        </div>
      ))}
      <p className="note">{L('Desligado não apaga nada: a resposta continua na conversa e em Respostas.', 'Off deletes nothing: the reply stays in the conversation and in Replies.')}</p>
    </div>
  )
}
