// "Ajustar um por um": every kind of notice, in groups, with how it reaches the person. A kind left at
// what the pacote says carries no choice of its own, so changing the pacote still changes it.
import type { ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { PRESETS, typeLabel, levelLabel, type AttentionPrefs, type Level, type NoticeType } from '../../../../shared/attention'
import { flowOn } from '../../../../shared/types'
import { useStore } from '../../store'
import { savePrefs, type Stats } from './attention-data'
import { Seg } from './attention-parts'

// The two that cannot wait are never switched off.
export const NEVER_OFF: readonly NoticeType[] = ['approval_risk', 'question']

// The kinds that speak of tasks, in the words of the new board (`flow`: it is on).
export function noticeLabel(t: NoticeType, flow: boolean): string {
  if (!flow) return typeLabel(t)
  switch (t) {
    case 'delivery_for_me': return L('ui.flow.app.typeOk')
    case 'task_suggested': return L('ui.flow.app.typeSuggested')
    case 'task_for_me': return L('ui.flow.app.typeForMe')
    case 'task_waiting': return L('ui.flow.app.typeStopped')
    default: return typeLabel(t)
  }
}
const FLOW_SUB = (t: NoticeType): string | undefined => {
  switch (t) {
    case 'delivery_for_me': return L('ui.flow.app.subOk')
    case 'task_for_me': return L('ui.flow.app.subForMe')
    case 'task_waiting': return L('ui.flow.app.subStopped')
    case 'card_done': return L('ui.flow.app.subDone')
    default: return SUB(t)
  }
}

const GROUPS = (): { title: string; types: NoticeType[] }[] => [
  { title: L('ui.attention.attentionTypes.needsYou'), types: ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'task_suggested', 'raised_hand', 'task_waiting', 'task_for_me'] },
  { title: L('ui.attention.attentionTypes.wentWrong'), types: ['failed', 'goal_alert'] },
  { title: L('ui.attention.attentionTypes.finished'), types: ['card_done', 'done_mine', 'done_auto', 'routine_result'] },
  { title: L('ui.attention.attentionTypes.conversation'), types: ['mention', 'direct_message'] },
  { title: L('ui.attention.attentionTypes.summary'), types: ['digest'] }
]

const SUB = (t: NoticeType): string | undefined => {
  switch (t) {
    case 'delivery_for_me': return L('ui.attention.attentionTypes.deliveryOnlyYouCanAccept')
    case 'raised_hand': return L('ui.attention.attentionTypes.agentRaisesAHandWhenItNeeds')
    case 'task_for_me': return L('ui.attention.attentionTypes.someoneGaveYouATaskItSits')
    case 'task_waiting': return L('ui.attention.attentionTypes.taskWaitedThreeTimesForThe')
    case 'card_done': return L('ui.attention.attentionTypes.everyStepOfTheCard')
    case 'done_auto': return L('ui.attention.attentionTypes.boardReviewAndRequestsBetween')
    case 'routine_result': return L('ui.attention.attentionTypes.nothingNewNeverNotifies')
    case 'approval_risk': return L('ui.attention.attentionTypes.neverSwitchedOff')
    case 'question': return L('ui.attention.attentionTypes.neverSwitchedOff')
    default: return undefined
  }
}

export const levelOf = (prefs: AttentionPrefs, t: NoticeType): Level => prefs.types?.[t] ?? PRESETS[prefs.preset][t]

// How many came in the week, said honestly: with less than a week of history it says "até agora".
function countWords(stats: Stats | null, t: NoticeType): string {
  if (!stats) return ''
  const c = stats.byType[t]
  const n = c ? c.call + c.quiet + c.off : 0
  if (n === 0) return L('ui.attention.attentionTypes.noneYet')
  return stats.days >= 7 ? L('ui.attention.attentionTypes.nThisWeek', { n }) : L('ui.attention.attentionTypes.nSoFar', { n })
}

export function AttentionTypes({ prefs, stats }: { prefs: AttentionPrefs; stats: Stats | null }): ReactNode {
  const flow = useStore((s) => flowOn(s.settings))
  const sub = flow ? FLOW_SUB : SUB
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
          {g.types.filter((t) => !flow || t !== 'goal_alert').map((t) => {
            const levels: Level[] = NEVER_OFF.includes(t) ? ['call', 'quiet'] : ['call', 'quiet', 'off']
            const level = levelOf(prefs, t)
            return (
              <div key={t} className="att-line">
                <div className="att-line__text">
                  <div>{noticeLabel(t, flow)}</div>
                  {sub(t) && <div className="att-line__sub">{sub(t)}</div>}
                </div>
                <span className="att-count">{countWords(stats, t)}</span>
                <Seg label={noticeLabel(t, flow)} value={level} options={levels.map((l) => ({ value: l, label: levelLabel(l) }))} onChange={(l) => choose(t, l)} />
              </div>
            )
          })}
        </div>
      ))}
      <p className="note">{L('ui.attention.attentionTypes.offDeletesNothingTheReply')}</p>
    </div>
  )
}
