// What each pace means, and the agents that keep one of their own.
import { useState, type ReactNode } from 'react'
import type { BoardPlan, Pace, Speed } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView } from '../../../../../shared/flow/view'
import { Face, useWho } from '../Face'
import { WhoMenu } from '../pickers'
import { FlIcon } from '../symbols'
import { Btn, Menu, menuFrom, Seg, type MenuAt } from '../ui'
import { PaceSign } from './PaceQuick'
import { minutesWords, paceName } from './words'

const PACES: Pace[] = ['normal', 'fast']
const CHOICES: Record<keyof Speed, number[]> = { next: [0, 5, 10, 20, 30, 60, 120], nudge: [2, 5, 10, 20, 30, 60], max: [0, 1, 2, 3, 4, 5, 6, 8, 10, 15] }
const says = (k: keyof Speed, n: number): string => (k === 'max' ? (n ? L('ui.flow.pace.nAgents', { n }) : L('ui.flow.pace.all')) : minutesWords(n))
export const speedWords = (s: Speed): string => L('ui.flow.pace.speedSay', { next: minutesWords(s.next).toLocaleLowerCase() })

export function PaceNumbers({ plan, readOnly, onChange }: { plan: BoardPlan; readOnly: boolean; onChange: (c: Partial<BoardPlan>) => void }): ReactNode {
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const rows: [keyof Speed, string, string][] = [['next', L('ui.flow.pace.next'), L('ui.flow.pace.nextNote')], ['nudge', L('ui.flow.pace.nudge'), L('ui.flow.pace.nudgeNote')], ['max', L('ui.flow.pace.max'), L('ui.flow.pace.maxNote')]]
  const pick = (el: Element, p: Pace, k: keyof Speed, title: string): void => {
    const now = plan.speeds[p][k]
    const all = [...new Set([...CHOICES[k], now])].sort((a, b) => a - b)
    setMenu(menuFrom(el, `${title}, ${paceName(p)}`, all.map((n) => ({ key: String(n), label: says(k, n), checked: n === now, run: () => onChange({ speeds: { ...plan.speeds, [p]: { ...plan.speeds[p], [k]: n } } }) }))))
  }
  return (
    <div className="fl-pn">
      <div className="fl-pn-h" aria-hidden="true"><span />{PACES.map((p) => <b key={p}><PaceSign of={p} size={15} />{paceName(p)}</b>)}</div>
      {rows.map(([k, name, note]) => (
        <div key={k} className="fl-pn-r">
          <span><b>{name}</b><small>{note}</small></span>
          {PACES.map((p) => (readOnly ? <span key={p} className="fl-val">{says(k, plan.speeds[p][k])}</span> : <button key={p} type="button" className="fl-pick" aria-haspopup="menu" aria-label={`${name}, ${paceName(p)}: ${says(k, plan.speeds[p][k])}`} onClick={(e) => pick(e.currentTarget, p, k, name)}><small aria-hidden="true">{paceName(p)}</small><span>{says(k, plan.speeds[p][k])}</span><FlIcon name="down" size={14} /></button>))}
        </div>
      ))}
      {menu && <Menu key={menu.title} at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

export function OwnPaces({ view, own, readOnly, onChange }: { view: FlowBoardView; own: Record<string, Pace>; readOnly: boolean; onChange: (own: Record<string, Pace>) => void }): ReactNode {
  const who = useWho(view.names)
  const [from, setFrom] = useState<Element | null>(null)
  const ids = Object.keys(own)
  const free = view.workers.some((id) => who(id).agent && !own[id])
  return (
    <div className="fl-po">
      <p className="fl-hint">{L('ui.flow.pace.ownNote')}</p>
      {ids.map((id) => (
        <div key={id}>
          <Face who={who(id)} size={28} /><b>{who(id).name}</b>
          {readOnly ? <span className="fl-val">{paceName(own[id]!)}</span> : (
            <>
              <Seg<Pace> label={L('ui.flow.pace.paceOf', { name: who(id).name })} value={own[id]!} options={[['normal', paceName('normal')], ['fast', paceName('fast')]]} onChange={(p) => onChange({ ...own, [id]: p })} />
              <Btn kind="quiet" small icon={<FlIcon name="x" size={14} />} label={L('ui.flow.rules.takeOut', { name: who(id).name })} run={() => onChange(Object.fromEntries(Object.entries(own).filter(([k]) => k !== id)))} />
            </>
          )}
        </div>
      ))}
      {!readOnly && free && <Btn kind="quiet" small menu open={!!from} icon={<FlIcon name="plus" size={16} />} run={(el) => setFrom(el)}>{L('ui.flow.pace.addAgent')}</Btn>}
      {from && <WhoMenu from={from} title={L('ui.flow.pace.addAgent')} view={view} only="agents" hide={ids} onPick={(id) => id && onChange({ ...own, [id]: 'fast' })} onClose={() => setFrom(null)} />}
    </div>
  )
}
