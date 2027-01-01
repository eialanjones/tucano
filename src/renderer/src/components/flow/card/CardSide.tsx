// The card's facts: who has it, then only what is filled in, a quiet line each. What is empty waits at the end as names
// to press, so a card with nothing filled in isn't a form.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FieldValue, FlowField } from '../../../../../shared/flow/types'
import { getState } from '../../../store'
import { confirmDialog } from '../../Dialogs'
import { card as act } from '../cardActions'
import { Face, Faces } from '../Face'
import { FieldInput } from '../FieldInput'
import { CategoryMenu, DateMenu, ProjectMenu, TypeMenu, WhoMenu, whoItems } from '../pickers'
import { menuFrom, openMenu, type MenuAt } from '../Pop'
import { FlIcon, Glyph } from '../symbols'
import { spentWords } from '../spent'
import { Btn } from '../ui'
import { dayOf, dueOf, dueWords, isLate } from '../when'
import { Fresh } from './bits'
import type { Cx } from './cx'

type Key = 'people' | 'due' | 'project' | 'category' | 'type' | 'askedBy'

const FEW = 3 // facts in sight on a narrow window, before the rest of the card

// `brief`: it stands in the middle of the card, so only the first facts show, and one word adds any of the others.
export function CardSide({ x, brief }: { x: Cx; brief: boolean }): ReactNode {
  const { view, card, t, who, now } = x
  const [pick, setPick] = useState<{ key: Key; from: Element } | null>(null)
  const [shown, setShown] = useState<string[]>([]) // empty fields asked for by name
  const [whole, setWhole] = useState(!brief)
  const shut = (): void => setPick(null)
  const { board } = view
  const project = view.projects.find((p) => p.id === t.projectId)
  // Only the card's answer knows the name of one that isn't on the board, and it is older than what was picked here.
  const projectName = project?.name ?? (t.projectId && card?.project?.id === t.projectId ? card.project.name : undefined)
  const category = board.categories.find((c) => c.id === t.categoryId)
  const type = board.types.find((y) => y.id === t.typeId)
  const people = t.people.map(who)
  const late = !x.settled && isLate(t.dueAt, now)

  // They stay open while several are picked: each pick puts the same menu back, with the new ticks.
  const askPeople = (at: MenuAt, on: string[]): void => openMenu({
    ...at, title: L('ui.flow.card.alsoOn'), search: true,
    // Who lost access stays in the list, only to be taken off: the core takes no change that still names them.
    items: whoItems(view, who, { also: t.people, hide: t.lead ? [t.lead] : [] }, () => {}).map((i) => (i === 'line' ? i : { ...i, checked: on.includes(i.key), run: (again) => {
      const next = on.includes(i.key) ? on.filter((y) => y !== i.key) : [...on, i.key]
      void act.edit(view, t, { people: next.filter((id) => view.workers.includes(id)) })
      askPeople(again, next)
    } }))
  })
  const open = (key: Key) => (from: Element): void => (key === 'people' ? askPeople(menuFrom(from, '', []), t.people) : setPick({ key, from }))

  const dot = (color: string | undefined): ReactNode => <i className="fl-dot" style={{ ['--c' as string]: color ?? 'var(--text-3)' }} />
  const facts: { key: Key; label: string; words?: string; value?: ReactNode; of: unknown }[] = [
    { key: 'people', label: L('ui.flow.card.alsoOn'), of: t.people, ...(people.length ? { words: people.map((w) => w.name).join(', '), value: people.length === 1 ? <><Face who={people[0]!} size={20} /><b>{people[0]!.name}</b></> : <Faces all={people} max={5} /> } : {}) },
    { key: 'due', label: L('ui.flow.card.due'), of: t.dueAt, ...(t.dueAt ? { words: dueWords(t.dueAt, now), value: <b className={late ? 'is-late' : undefined}>{x.settled ? dueWords(t.dueAt, Math.min(now, t.dueAt)) : dueWords(t.dueAt, now)}</b> } : {}) },
    { key: 'project', label: L('ui.flow.card.project'), of: t.projectId, ...(projectName ? { words: projectName, value: <>{dot(board.categories.find((c) => c.id === project?.categoryId)?.color)}<b>{projectName}</b></> } : {}) },
    { key: 'category', label: L('ui.flow.card.category'), of: t.categoryId, ...(category ? { words: category.name, value: <>{dot(category.color)}<b>{category.name}</b></> } : {}) },
    { key: 'type', label: L('ui.flow.card.type'), of: t.typeId, ...(type ? { words: type.name, value: <><Glyph icon={type.icon} size={20} /><b>{type.name}</b></> } : {}) }
  ]
  const has: Record<Key, boolean> = { people: true, due: true, askedBy: true, project: view.projects.some((p) => !p.doneAt), category: !!board.categories.length, type: !!board.types.length }

  const need = x.settled ? [] : (board.stages.find((s) => s.id === t.stageId)?.need ?? [])
  const missing = (f: FlowField): boolean => need.includes(f.id) && t.vals?.[f.id] === undefined
  const fields = [...board.fields].sort((a, b) => Number(missing(b)) - Number(missing(a)))
  const rows = fields.filter((f) => t.vals?.[f.id] !== undefined || (x.edits && (missing(f) || shown.includes(f.id))))
  const blank = fields.filter((f) => !rows.includes(f))
  const setField = (f: FlowField, v: FieldValue | null): unknown => act.edit(view, t, { fields: { [f.id]: v } })
  // The card's own facts by name; the board's fields, which may be many, behind one word. Narrow, all of them are.
  const adds: { key: string; label: string; run: (el: Element) => void }[] = [
    ...facts.filter((f) => !f.value && has[f.key]).map((f) => ({ key: f.key as string, label: f.label, run: open(f.key) })),
    ...(!t.urgent && !x.settled ? [{ key: 'urgent', label: L('ui.flow.card.urgent'), run: () => void act.edit(view, t, { urgent: true }) }] : [])
  ]
  const more = blank.map((f) => ({ key: f.id, label: f.name, run: () => (setWhole(true), setShown([...shown, f.id])) }))
  const direct = brief ? [] : more.length > 2 ? adds : [...adds, ...more]
  const listed = [...adds, ...more].filter((a) => !direct.includes(a))
  const list = (el: Element): void => openMenu(menuFrom(el, L('ui.flow.card.addFact'), listed.map((a) => ({ key: a.key, label: a.label, run: () => a.run(el) })), true))
  const filled = facts.filter((f) => f.value)
  const n = card?.tile.tokens ?? t.tokens
  const spent = n ? spentWords(n, view.tokensSince, now) : undefined
  const asked = filled.length + 1 + rows.length + (spent ? 1 : 0) // who asked is always there
  const fold = !whole && asked > FEW + 1
  const inSight = fold ? filled.slice(0, FEW) : filled

  const giveAsker = async (id: string | null): Promise<void> => {
    if (!id || id === t.askedBy) return
    const { name } = who(id)
    if (await confirmDialog({ title: L('ui.flow.card.askerChange', { name }), body: L('ui.flow.card.askerNote', { name }), confirm: L('ui.flow.card.askerYes') })) await act.edit(view, t, { askedBy: id }, { say: true })
  }
  return (
    <div className="fl-cx-side">
      {(t.lead || !x.settled) && <Owner x={x} />}
      <dl className="fl-cx-facts">
        {inSight.map((f) => <Fact key={f.key} label={f.label} words={f.words!} of={f.of} x={x} run={x.edits ? open(f.key) : undefined}>{f.value}</Fact>)}
        {!fold && <Fact label={L('ui.flow.card.asker')} words={who(t.askedBy).name} of={t.askedBy} x={x} run={x.edits && card?.can.askedBy ? open('askedBy') : undefined}><Face who={who(t.askedBy)} size={20} /><b>{who(t.askedBy).name}</b></Fact>}
        {!fold && spent && <div><dt>{L('ui.flow.spent.label')}</dt><dd><span className="fl-cx-val"><b>{spent.total}</b></span><p className="fl-hint">{spent.note}</p></dd></div>}
      </dl>
      {(fold ? rows.some(missing) : rows.length > 0) && (
        <dl className="fl-cx-facts is-fields">
          {rows.filter((f) => !fold || missing(f)).map((f) => (
            <div key={f.id} className={`is-${f.kind}`}>
              <dt>{f.name}</dt>
              <dd>
                <Fresh x={x} of={t.vals?.[f.id]}>
                  <Asked on={shown.includes(f.id) && t.vals?.[f.id] === undefined}>
                    <FieldInput keep={`card:${t.id}:${f.id}`} field={f} value={t.vals?.[f.id]} view={view} readOnly={!x.edits} missing={missing(f)} onChange={(v) => setField(f, v)} />
                  </Asked>
                </Fresh>
                {missing(f) && <p className="fl-cx-need">{L('ui.flow.card.neededHere')}</p>}
                {!missing(f) && f.hint && shown.includes(f.id) && <p className="fl-hint">{f.hint}</p>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {((x.edits && direct.length + listed.length > 0) || fold) && (
        <div className="fl-cx-adds" role="group" aria-label={L('ui.flow.card.addFact')}>
          {fold && <button type="button" onClick={() => setWhole(true)}><FlIcon name="down" size={13} />{L('ui.flow.card.moreFacts', { n: asked - inSight.length - rows.filter(missing).length })}</button>}
          {x.edits && direct.map((a) => <button key={a.key} type="button" onClick={(e) => a.run(e.currentTarget)}><FlIcon name="plus" size={13} />{a.label}</button>)}
          {x.edits && listed.length > 0 && <button type="button" aria-haspopup="menu" onClick={(e) => list(e.currentTarget)}><FlIcon name="plus" size={13} />{brief ? L('ui.flow.card.addDetail') : L('ui.flow.card.moreFields', { n: listed.length })}</button>}
        </div>
      )}
      {pick?.key === 'due' && <DateMenu from={pick.from} title={L('ui.flow.card.due')} value={t.dueAt ? dayOf(t.dueAt) : undefined} clear={L('ui.flow.common.clear')} onPick={(day) => void act.edit(view, t, { dueAt: day ? dueOf(day) : null })} onClose={shut} />}
      {pick?.key === 'project' && <ProjectMenu from={pick.from} title={L('ui.flow.card.project')} view={view} value={t.projectId} none={L('ui.flow.card.noProject')} onPick={(id) => void act.edit(view, t, { projectId: id })} onClose={shut} />}
      {pick?.key === 'category' && <CategoryMenu from={pick.from} title={L('ui.flow.card.category')} view={view} value={t.categoryId} none={L('ui.flow.card.noCategory')} onPick={(id) => void act.edit(view, t, { categoryId: id })} onClose={shut} />}
      {pick?.key === 'type' && <TypeMenu from={pick.from} title={L('ui.flow.card.type')} view={view} value={t.typeId} none={L('ui.flow.card.noType')} onPick={(id) => void act.edit(view, t, { typeId: id })} onClose={shut} />}
      {pick?.key === 'askedBy' && <WhoMenu from={pick.from} title={L('ui.flow.card.asker')} view={view} value={t.askedBy} only="people" onPick={(id) => void giveAsker(id)} onClose={shut} />}
    </div>
  )
}

// A field asked for by name opens right away: its menu, or the cursor in it.
function Asked({ on, children }: { on: boolean; children: ReactNode }): ReactNode {
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!on) return
    const el = box.current?.querySelector<HTMLElement>('.fl-pick, input, button')
    if (el?.matches('.fl-pick')) el.click()
    else el?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <span ref={box}>{children}</span>
}

function Fact({ label, words, of, x, run, children }: { label: string; words: string; of: unknown; x: Cx; run?: (el: Element) => void; children: ReactNode }): ReactNode {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <Fresh x={x} of={of}>
          {run ? <button type="button" className="fl-cx-val" aria-haspopup="menu" aria-label={L('ui.flow.card.factChange', { fact: label, value: words })} onClick={(e) => run(e.currentTarget)}>{children}</button> : <span className="fl-cx-val">{children}</span>}
        </Fresh>
      </dd>
    </div>
  )
}

function Owner({ x }: { x: Cx }): ReactNode {
  const { view, card, t, who } = x
  const lead = t.lead ? who(t.lead) : undefined
  const free = x.edits && !x.settled
  const stage = view.board.stages.find((s) => s.id === t.stageId)
  const ask = (el: Element): void => openMenu(menuFrom(el, L('ui.flow.card.owner'), [
    ...(lead && !lead.me ? [{ key: 'take', label: L('ui.flow.card.take'), icon: <FlIcon name="check" size={16} />, run: () => void act.take(view, t) }] : []),
    ...(lead ? [{ key: 'drop', label: L('ui.flow.card.letGo'), icon: <FlIcon name="x" size={16} />, run: () => void act.drop(view, t) }, 'line' as const] : []),
    // "Assumir" is the reader already: not a second time by name.
    ...whoItems(view, who, { value: t.lead, first: stage?.people, ...(lead && !lead.me ? { hide: [getState().you] } : {}) }, (id) => id && void act.give(view, t, id))
  ], true))
  const inside = (
    <>
      {lead ? <Face who={lead} size={36} /> : <i className="fl-cx-noface" />}
      <span>
        <small>{L('ui.flow.card.owner')}</small>
        <b className={lead ? undefined : 'is-none'}>{lead ? (lead.me ? L('ui.flow.common.nameYou', { name: lead.name }) : lead.name) : L('ui.flow.card.noOwner')}</b>
      </span>
    </>
  )
  return (
    <div className="fl-cx-owner">
      <Fresh x={x} of={t.lead}>
        {free ? <button type="button" className="fl-cx-owner-b" aria-haspopup="menu" aria-label={L('ui.flow.card.factChange', { fact: L('ui.flow.card.owner'), value: lead?.name ?? L('ui.flow.card.noOwner') })} onClick={(e) => ask(e.currentTarget)}>{inside}<FlIcon name="down" size={14} /></button> : <span className="fl-cx-owner-b">{inside}</span>}
      </Fresh>
      {free && !lead && <Btn small run={() => act.take(view, t)}>{L('ui.flow.card.take')}</Btn>}
      {card?.shared && <p className="fl-hint">{L('ui.flow.card.shared')}</p>}
    </div>
  )
}
