// What each pace does, side by side, with its numbers open to change; and what no pace changes.
import type { ReactNode } from 'react'
import { SPEEDS, type BoardPlan, type Pace, type Speed } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import { CqIcon } from '../ui'
import { Check, Pick } from './fields'
import { nameOf, PaceSign, span } from './words'

type Options = [number, string][]
// The saved value is always among the choices, even one the list doesn't offer.
const choices = (list: number[], value: number | null, label: (n: number) => string): Options =>
  [...new Set([...list, ...(value === null ? [] : [value])])].sort((a, b) => a - b).map((n) => [n, label(n)])
const nextLabel = (m: number): string => (m === 0 ? L('ui.cards.pace.upToOneMinute') : L('ui.cards.pace.timeLater', { time: span(m) }))
const SAME = (): string[] => [L('ui.cards.pace.sameReview'), L('ui.cards.pace.sameOneTask'), L('ui.cards.pace.sameTone'), L('ui.cards.pace.sameChats')]

export function PaceRules({ plan, batch, agents, change, setBatch }: { plan: BoardPlan; batch: boolean; agents: number; change: (p: Partial<BoardPlan>) => void; setBatch: (on: boolean) => void }): ReactNode {
  const set = (pace: Pace, patch: Partial<Speed>): void => change({ speeds: { ...plan.speeds, [pace]: { ...plan.speeds[pace], ...patch } } })
  const max = (value: number): Options =>
    choices([0, ...Array.from({ length: Math.max(0, agents - 1) }, (_, i) => i + 1)], value, (n) => (n === 0 ? L('ui.cards.pace.allAgents', { n: agents }) : n === 1 ? L('ui.cards.pace.onlyOne') : L('ui.cards.pace.upTo', { n })))
  const rows: [string, string, (p: Pace) => ReactNode][] = [
    [L('ui.cards.pace.nextTask'), L('ui.cards.pace.nextTaskNote'), (p) => <Pick strong label={L('ui.cards.pace.nextTaskAt', { pace: nameOf(p) })} value={plan.speeds[p].next} options={choices([0, 5, 10, 20, 30, 60, 120], plan.speeds[p].next, nextLabel)} onPick={(next) => set(p, { next })} />],
    [L('ui.cards.pace.nudge'), L('ui.cards.pace.nudgeNote'), (p) => <Pick strong label={L('ui.cards.pace.nudgeAt', { pace: nameOf(p) })} value={plan.speeds[p].nudge} options={choices([2, 5, 10, 20, 30, 60], plan.speeds[p].nudge, (m) => L('ui.cards.pace.afterTime', { time: span(m) }))} onPick={(nudge) => set(p, { nudge })} />],
    [L('ui.cards.pace.atOnce'), L('ui.cards.pace.atOnceNote'), (p) => <Pick strong label={L('ui.cards.pace.atOnceAt', { pace: nameOf(p) })} value={plan.speeds[p].max} options={max(plan.speeds[p].max)} onPick={(n) => set(p, { max: n })} />],
    [L('ui.cards.pace.passOn'), L('ui.cards.pace.passOnNote'), (p) => <span className="cq-cmp-t">{p === 'fast' ? L('ui.cards.pace.passOnFast') : L('ui.cards.pace.passOnNormal')}</span>],
    [L('ui.cards.pace.quotaUse'), L('ui.cards.pace.quotaUseNote'), (p) => <span className="cq-cmp-t">{p === 'fast' ? L('ui.cards.pace.more') : L('ui.cards.pace.less')}</span>]
  ]
  const changed = JSON.stringify(plan.speeds) !== JSON.stringify(SPEEDS)
  return (
    <>
      <div className="cq-pd-t"><h3>{L('ui.cards.pace.whatChanges')}</h3>{changed && <button type="button" className="cq-link" onClick={() => change({ speeds: SPEEDS })}>{L('ui.cards.pace.backToDefault')}</button>}</div>
      <div className="cq-cmp" role="table" aria-label={L('ui.cards.pace.whatChanges')}>
        <div role="row" className="cq-cmp-h">
          <span role="columnheader" />
          <span role="columnheader"><PaceSign of="normal" />{nameOf('normal')}</span>
          <span role="columnheader" className="is-fast"><PaceSign of="fast" />{nameOf('fast')}</span>
        </div>
        {rows.map(([name, note, cell]) => (
          <div role="row" key={name}>
            <span role="rowheader"><b>{name}</b><small>{note}</small></span>
            <span role="cell" data-l={nameOf('normal')}>{cell('normal')}</span>
            <span role="cell" data-l={nameOf('fast')} className="is-fast">{cell('fast')}</span>
          </div>
        ))}
      </div>
      <h3>{L('ui.cards.pace.neverChanges')}</h3>
      <ul className="cq-same">{SAME().map((s) => <li key={s}><CqIcon name="lock" size={14} />{s}</li>)}</ul>
      <h3>{L('ui.cards.pace.limits')}</h3>
      <div className="cq-rows">
        <Check on={plan.brake !== null} label={L('ui.cards.pace.brake')} note={plan.brake === null ? L('ui.cards.pace.brakeOff') : L('ui.cards.pace.brakeOn', { n: plan.brake })} onPick={(on) => change({ brake: on ? 80 : null })} />
        {plan.brake !== null && <div className="cq-row is-sub"><span><b>{L('ui.cards.pace.brakeAt')}</b></span><Pick label={L('ui.cards.pace.brakeAt')} value={plan.brake} options={choices([50, 60, 70, 80, 90], plan.brake, (n) => `${n}%`)} onPick={(brake) => change({ brake })} /></div>}
        <Check on={batch} label={L('ui.cards.pace.batch')} note={L('ui.cards.pace.batchNote')} onPick={setBatch} />
      </div>
    </>
  )
}
