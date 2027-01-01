// A project's facts, beside its page: who has it, its category, its dates, what it comes after and its milestones. What
// a change would push is said before it is picked, where there is something to pick from.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../../shared/cards'
import { addDays, daysTo } from '../../../../../shared/flow/progress'
import type { FlowMilestone } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { Icon } from '../../ui'
import { Face, type Who } from '../Face'
import { CategoryMenu, DateMenu, WhoMenu } from '../pickers'
import { spentWords } from '../spent'
import { FlIcon } from '../symbols'
import { Btn, Menu, menuFrom, Text, type MenuAt } from '../ui'
import { dayOf } from '../when'
import { Lengths } from './DatesPop'
import { addMilestone, circles, edit, link, linkPlan, removeMilestone, saveMilestone, setDates } from './projectActions'
import { colorOf, dayText } from './state'

type Open = { what: 'lead' | 'category' | 'start' | 'end'; from: Element } | { what: 'mile' | 'new'; mile?: FlowMilestone; from: Element }

export function ProjectFacts({ view, p, who, now, edits }: { view: FlowBoardView; p: FlowProjectRow; who: (id: string) => Who; now: number; edits: boolean }): ReactNode {
  const [open, setOpen] = useState<Open | null>(null)
  const [after, setAfter] = useState<MenuAt | null>(null)
  const today = dayOf(now)
  const lead = p.lead ? who(p.lead) : undefined
  const category = view.board.categories.find((c) => c.id === p.categoryId)
  const before = view.projects.filter((x) => p.after.includes(x.id))
  const next = view.projects.filter((x) => x.after.includes(p.id))
  const day = (d: string): string => dayText(d, now)
  const spent = p.sum.tokens ? spentWords(p.sum.tokens, view.tokensSince, now) : undefined
  const base = open && { from: open.from, view, onClose: () => setOpen(null) }

  const pick = (what: 'lead' | 'category', value: ReactNode, none: string): ReactNode =>
    edits ? (
      <button type="button" className="fl-pick" aria-haspopup="menu" onClick={(e) => setOpen({ what, from: e.currentTarget })}>{value ?? <span className="is-none">{none}</span>}<FlIcon name="down" size={14} /></button>
    ) : <p className="fl-val">{value ?? <span className="fl-none">{none}</span>}</p>
  // Another beginning takes the end along: the work is as long as it was.
  const begin = (d: string | null): void => void setDates(view, p, d && p.start && p.end ? { start: d, end: addDays(d, daysTo(p.start, p.end)) } : { start: d })
  const date = (what: 'start' | 'end', label: string): ReactNode => {
    const value = p[what]
    return edits ? <button type="button" className="fl-pj-date" aria-haspopup="dialog" onClick={(e) => setOpen({ what, from: e.currentTarget })}><small>{label}</small><span className={value ? undefined : 'is-none'}><Icon name="calendar" size={14} />{value ? day(value) : L('ui.flow.common.choose')}</span></button> : <p className="fl-pj-date"><small>{label}</small><span>{value ? day(value) : '–'}</span></p>
  }
  const others = (): MenuAt['items'] =>
    view.projects.filter((x) => x.id !== p.id && !x.doneAt && !p.after.includes(x.id)).map((x) => {
      const n = circles(view.projects, p.id, x.id) ? -1 : linkPlan(view.projects, p.id, x.id).moved.length
      return {
        key: x.id, label: x.name, icon: <i className="fl-dot" style={{ ['--c' as string]: colorOf(view, x) }} />,
        ...(n < 0 ? { disabled: L('ui.flow.project.comesLater') } : n > 0 ? { note: L('ui.flow.project.moves', { n }) } : x.end ? { note: L('ui.flow.road.until', { day: day(x.end) }) } : {}),
        run: () => void link(view, p, x)
      }
    })
  const row = (x: FlowProjectRow, off?: () => void): ReactNode => (
    <li key={x.id} style={{ ['--c' as string]: colorOf(view, x) }}>
      <i className="fl-dot" /><span>{x.name}{x.end && p.start && !x.doneAt && x.end >= p.start && off ? <small className="is-warn">{L('ui.flow.project.endsAfter', { day: day(x.end) })}</small> : (off ? x.end : x.start) && <small>{off ? L('ui.flow.road.until', { day: day(x.end!) }) : L('ui.flow.project.from', { day: day(x.start!) })}</small>}</span>
      {off && edits && <Btn kind="quiet" small icon={<FlIcon name="x" size={15} />} label={L('ui.flow.new.takeOff', { what: x.name })} run={off} />}
    </li>
  )
  return (
    <aside className="fl-pj-side" aria-label={L('ui.flow.project.facts')}>
      <section>
        <h2>{L('ui.flow.new.owner')}</h2>
        {pick('lead', lead && <><Face who={lead} size={24} /><span>{lead.name}</span></>, L('ui.flow.common.nobody'))}
      </section>
      <section>
        <h2>{L('ui.flow.filter.category')}</h2>
        {pick('category', category && <><i className="fl-dot" style={{ ['--c' as string]: category.color }} /><span>{category.name}</span></>, L('ui.flow.new.noCategory'))}
      </section>
      <section>
        <h2>{L('ui.flow.road.dates')}</h2>
        <div className="fl-pj-two">{date('start', L('ui.flow.project.start'))}{date('end', L('ui.flow.project.end'))}</div>
        {edits && <Lengths start={p.start ?? today} end={p.start ? p.end : undefined} onPick={(end) => void setDates(view, p, { start: p.start ?? today, end })} />}
      </section>
      {(edits || before.length > 0) && (
        <section>
          <h2>{L('ui.flow.project.after')}</h2>
          {before.length > 0 && <ul className="fl-pj-links">{before.map((x) => row(x, () => link(view, p, x, false)))}</ul>}
          {edits && view.projects.length > 1 && <Btn kind="quiet" small menu icon={<FlIcon name="plus" size={15} />} run={(el) => setAfter(menuFrom(el, L('ui.flow.project.after'), others(), true))}>{L('ui.flow.project.pickProject')}</Btn>}
        </section>
      )}
      {next.length > 0 && <section><h2>{L('ui.flow.project.next')}</h2><ul className="fl-pj-links">{next.map((x) => row(x))}</ul></section>}
      {(edits || p.milestones.length > 0) && (
        <section>
          <h2>{L('ui.flow.project.milestones')}</h2>
          {p.milestones.length > 0 && (
            <ul className="fl-pj-miles">
              {p.milestones.map((m) => (
                <li key={m.id} className={m.done ? 'is-done' : m.date < today ? 'is-late' : undefined}>
                  <button type="button" role="checkbox" aria-checked={!!m.done} aria-label={L('ui.flow.project.reached', { name: m.name })} disabled={!edits} onClick={() => void saveMilestone(view, p, m, { done: !m.done })}><i>{m.done && <FlIcon name="check" size={11} />}</i></button>
                  <div>
                    {edits ? <Text multi required keep={`milestone:${m.id}`} value={m.name} label={L('ui.flow.project.milestoneName')} max={MAX_CARD_TITLE} onSave={(name) => saveMilestone(view, p, m, { name: name.replace(/\s+/g, ' ') })} /> : <p>{m.name}</p>}
                    {edits ? <button type="button" aria-haspopup="dialog" aria-label={L('ui.flow.road.milestone', { name: m.name, day: day(m.date) })} onClick={(e) => setOpen({ what: 'mile', mile: m, from: e.currentTarget })}>{day(m.date)}</button> : <small>{day(m.date)}</small>}
                  </div>
                  {edits && <Btn kind="quiet" small icon={<FlIcon name="x" size={14} />} label={L('ui.flow.new.takeOff', { what: m.name })} run={() => removeMilestone(view, p, m)} />}
                </li>
              ))}
            </ul>
          )}
          {edits && <NewMilestone view={view} p={p} now={now} />}
        </section>
      )}
      {spent && <section><h2>{L('ui.flow.spent.label')}</h2><p className="fl-val">{spent.total}</p><p className="fl-hint">{spent.note}</p></section>}
      {base && open.what === 'lead' && <WhoMenu {...base} title={L('ui.flow.new.owner')} value={p.lead} none={L('ui.flow.common.nobody')} onPick={(id) => void edit(view, p, { lead: id })} />}
      {base && open.what === 'category' && <CategoryMenu {...base} title={L('ui.flow.filter.category')} value={p.categoryId} none={L('ui.flow.new.noCategory')} onPick={(id) => void edit(view, p, { categoryId: id })} />}
      {base && open.what === 'start' && <DateMenu from={open.from} title={L('ui.flow.project.start')} value={p.start} clear={L('ui.flow.common.clear')} onPick={begin} onClose={base.onClose} />}
      {base && open.what === 'end' && <DateMenu from={open.from} title={L('ui.flow.project.end')} value={p.end} min={p.start} clear={L('ui.flow.common.clear')} onPick={(d) => void setDates(view, p, { end: d })} onClose={base.onClose} />}
      {base && open.what === 'mile' && open.mile && <DateMenu from={open.from} title={open.mile.name} value={open.mile.date} onPick={(d) => d && void saveMilestone(view, p, open.mile!, { date: d })} onClose={base.onClose} />}
      {after && <Menu at={after} onClose={() => setAfter(null)} />}
    </aside>
  )
}

// A name and a day: it proposes the end of the project, where most of them are.
function NewMilestone({ view, p, now }: { view: FlowBoardView; p: FlowProjectRow; now: number }): ReactNode {
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string>()
  const [from, setFrom] = useState<Element | null>(null)
  const today = dayOf(now)
  const day = picked ?? (p.end && p.end >= today ? p.end : addDays(today, 7))
  const add = async (): Promise<void> => {
    const words = name.trim()
    if (!words) return
    setName('')
    if (!(await addMilestone(view, p, words, day))) setName((x) => x || words) // it didn't go: the words come back
    else setPicked(undefined)
  }
  return (
    <div className="fl-pj-newmile">
      <input type="text" value={name} maxLength={MAX_CARD_TITLE} placeholder={L('ui.flow.project.newMilestone')} aria-label={L('ui.flow.project.newMilestone')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), void add())} />
      {name.trim() && <><Btn small icon={<Icon name="calendar" size={14} />} run={(el) => setFrom(el)}>{dayText(day, now)}</Btn><Btn small kind="main" run={add}>{L('ui.flow.common.add')}</Btn></>}
      {from && <DateMenu from={from} title={L('ui.flow.project.newMilestone')} value={day} onPick={(d) => d && setPicked(d)} onClose={() => setFrom(null)} />}
    </div>
  )
}
