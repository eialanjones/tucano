// The board's own fields: what a card carries besides what every card has.
import { useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { FIELD_KINDS, type FieldKind, type FlowField } from '../../../../../shared/flow/types'
import type { FlowDone } from '../../../../../shared/flow/view'
import { call } from '../../../rpc'
import { confirmDialog } from '../../Dialogs'
import { Icon } from '../../ui'
import { FlIcon } from '../symbols'
import { Btn, Menu, menuFrom, Toggle, type MenuAt } from '../ui'
import { AddNamed, Bin, Item, Labelled, Words } from './parts'
import { MAX_NAME, same } from './save'
import { Err, useRules } from './saver'

const MAX_HINT = 200
export const kindName = (k: FieldKind): string => ({
  text: L('ui.flow.rules.kindText'), choice: L('ui.flow.rules.kindChoice'), yesno: L('ui.flow.rules.kindYesno'), number: L('ui.flow.rules.kindNumber'),
  money: L('ui.flow.rules.kindMoney'), date: L('ui.flow.rules.kindDate'), link: L('ui.flow.rules.kindLink'), person: L('ui.flow.rules.kindPerson')
})[k]
const kindIcon = { text: 'lines', choice: 'grid', yesno: 'check', number: 'hash', money: 'chart', date: 'calendar', link: 'link', person: 'user' } as const

export function FieldsTab(): ReactNode {
  const { view, save } = useRules()
  const [open, setOpen] = useState<string>()
  const { fields } = view.board
  // Born here, with how many cards were archived then: while no other was, no archived card has it filled in.
  const made = useRef(new Map<string, number>())
  return (
    <>
      <p className="fl-r-lead">{L('ui.flow.rules.fieldsAbout')}</p>
      {fields.length > 0 && (
        <ul className="fl-r-items">
          {fields.map((f) => (
            <Item key={f.id} id={f.id} icon={<span className="fl-r-ic"><Icon name={kindIcon[f.kind]} size={16} /></span>} name={f.name} side={kindName(f.kind)} open={open === f.id} onOpen={() => setOpen(open === f.id ? undefined : f.id)}>
              <Editor field={f} archived={view.away > 0 && made.current.get(f.id) !== view.away} onGone={() => setOpen(undefined)} />
            </Item>
          ))}
        </ul>
      )}
      <AddNamed k="newField" main label={L('ui.flow.rules.newField')} placeholder={L('ui.flow.rules.fieldName')} onAdd={async (name) => {
        const out = await save('newField', (on) => call('flowSaveField', { ...on, name, kind: 'text' }), same)
        if (out?.id) (made.current.set(out.id, view.away), setOpen(out.id))
        return out
      }} />
    </>
  )
}

type Change = Parameters<typeof call<'flowSaveField'>>[1]
function Editor({ field: f, archived, onGone }: { field: FlowField; archived: boolean; onGone: () => void }): ReactNode {
  const { view, save } = useRules()
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [choosing, setChoosing] = useState(false) // a choice with no option yet: the core keeps it from the first one on
  const filled = view.tiles.filter((t) => t.vals?.[f.id] !== undefined)
  const change = (key: string, c: Omit<Change, 'boardId' | 'version' | 'fieldId'>, to: Partial<FlowField>): Promise<FlowDone | undefined> =>
    save(`${f.id}.${key}`, (on) => call('flowSaveField', { ...on, fieldId: f.id, ...c }), (b) => ({ ...b, fields: b.fields.map((x) => (x.id === f.id ? { ...x, ...to } : x)) }))
  const mayLose = (title: string, body: string, confirm: string): Promise<boolean> => (filled.length || archived ? confirmDialog({ title, body: [filled.length > 0 && body, archived && L('ui.flow.rules.archivedToo')].filter(Boolean).join(' '), confirm, danger: true }) : Promise.resolve(true))
  const setKind = async (kind: FieldKind): Promise<void> => {
    if (kind === f.kind) return setChoosing(false)
    if (!(await mayLose(L('ui.flow.rules.changeKind', { kind: kindName(kind) }), L('ui.flow.rules.kindErases', { n: filled.length }), L('ui.flow.rules.changeIt')))) return
    if (kind === 'choice') return setChoosing(true)
    setChoosing(false)
    await change('kind', { kind }, { kind, options: [] })
  }
  const remove = async (): Promise<void> => {
    if (!(await mayLose(L('ui.flow.common.deleteAsk', { name: f.name }), L('ui.flow.rules.fieldGone', { n: filled.length }), L('ui.flow.common.delete')))) return
    onGone()
    await save(`${f.id}.name`, (on) => call('flowRemoveField', { ...on, fieldId: f.id }), (b) => ({ ...b, fields: b.fields.filter((x) => x.id !== f.id), stages: b.stages.map((s) => ({ ...s, need: s.need.filter((id) => id !== f.id) })) }), { say: L('ui.flow.common.wasDeleted', { name: f.name }) })
  }
  const kind = choosing ? 'choice' : f.kind
  return (
    <>
      <div className="fl-field fl-r-name"><Words of={`${f.id}.name`} value={f.name} label={L('ui.flow.rules.fieldName')} max={MAX_NAME} required onSave={(name) => change('name', { name }, { name })} /><Err of={`${f.id}.name`} /></div>
      <Labelled label={L('ui.flow.rules.kind')}>
        <button type="button" className="fl-pick" aria-haspopup="menu" aria-expanded={!!menu} aria-label={`${L('ui.flow.rules.kind')}: ${kindName(kind)}`} onClick={(e) => setMenu(menuFrom(e.currentTarget, L('ui.flow.rules.kind'), []))}><Icon name={kindIcon[kind]} size={16} /><span>{kindName(kind)}</span><FlIcon name="down" size={14} /></button>
        <Err of={`${f.id}.kind`} />
      </Labelled>
      {kind === 'choice' && <Options field={f} bare={choosing} onChange={(c, to) => change('options', { ...(choosing ? { kind: 'choice' } : {}), ...c }, { kind: 'choice', ...to }).then((r) => (r && setChoosing(false), r))} />}
      <Labelled label={L('ui.flow.rules.whatFor')}><Words of={`${f.id}.hint`} value={f.hint} label={L('ui.flow.rules.whatFor')} max={MAX_HINT} placeholder={L('ui.flow.rules.whatForHint')} onSave={(hint) => change('hint', { hint }, { hint })} /><Err of={`${f.id}.hint`} /></Labelled>
      <Toggle on={f.show} label={L('ui.flow.rules.showOnFront')} onChange={(show) => void change('show', { show }, { show })} />
      <Err of={`${f.id}.show`} />
      <div className="fl-r-end"><Bin label={L('ui.flow.rules.deleteField')} run={remove} /></div>
      {menu && <Menu at={{ ...menu, items: FIELD_KINDS.map((k) => ({ key: k, label: kindName(k), icon: <Icon name={kindIcon[k]} size={17} />, checked: k === kind, run: () => void setKind(k) })) }} onClose={() => setMenu(null)} />}
    </>
  )
}

// What is being written in an option stays with it: under a new name, refused and back to the old, with another gone.
interface Row { id: number; name: string; to?: string }
let rowSeq = 0
const written = new Map<string, Row[]>() // by field: the panel closes and opens again on the same ones
function rowsOf(all: string[], was: Row[]): Row[] {
  const free = new Set(was)
  const take = (r: Row | undefined): Row | undefined => (r && free.delete(r) ? r : undefined)
  const same = all.map((o, i) => (was[i] && (was[i].name === o || was[i].to === o) ? take(was[i]) : undefined))
  return all.map((o, i) => same[i] ?? take([...free].find((r) => r.name === o || r.to === o)) ?? { id: ++rowSeq, name: o })
}

// Each option is written in its place: with a new name, the cards that have it keep it.
function Options({ field: f, bare, onChange }: { field: FlowField; bare: boolean; onChange: (c: { options?: string[]; renamed?: Record<string, string> }, to: { options: string[] }) => Promise<FlowDone | undefined> }): ReactNode {
  const { view } = useRules()
  const [more, setMore] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const all = bare ? [] : f.options
  const rows = rowsOf(all, written.get(f.id) ?? [])
  written.set(f.id, rows)
  const add = async (): Promise<void> => {
    const words = more.trim()
    if (!words) return
    setMore('')
    if (!(await onChange({ options: [...all, words] }, { options: [...all, words] }))) setMore((m) => m || words)
    field.current?.focus({ preventScroll: true })
  }
  const takeOff = async (o: string): Promise<void> => {
    const n = view.tiles.filter((t) => t.vals?.[f.id] === o).length
    const options = all.filter((x) => x !== o)
    const body = [n > 0 && L('ui.flow.rules.optionGone', { n }), view.away > 0 && L('ui.flow.rules.archivedToo')].filter(Boolean).join(' ')
    if (body && !(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: o }), body, confirm: L('ui.flow.common.delete'), danger: true }))) return
    await onChange({ options }, { options })
  }
  return (
    <Labelled label={L('ui.flow.rules.options')}>
      <ul className="fl-r-opts">
        {all.map((o, i) => (
          <li key={rows[i]!.id}>
            <span className="fl-text-w"><Words of={`${f.id}.options`} keep={`rules:${f.id}.options.${rows[i]!.id}`} value={o} label={L('ui.flow.rules.optionN', { n: i + 1 })} max={MAX_NAME} required onSave={(v) => {
              const row = rows[i]!
              if (!written.get(f.id)?.includes(row)) return undefined // taken out by someone else meanwhile
              Object.assign(row, { name: o, to: v })
              return onChange({ renamed: { [o]: v } }, { options: all.map((x) => (x === o ? v : x)) })
            }} /></span>
            {all.length > 1 && <Btn kind="quiet" small icon={<FlIcon name="x" size={14} />} label={L('ui.flow.rules.takeOut', { name: o })} run={() => takeOff(o)} />}
          </li>
        ))}
        <li className="is-new"><input ref={field} className="fl-text" value={more} autoFocus={bare} maxLength={MAX_NAME} placeholder={all.length ? L('ui.flow.rules.anotherOption') : L('ui.flow.rules.firstOption')} aria-label={L('ui.flow.rules.anotherOption')} autoComplete="off" onChange={(e) => setMore(e.target.value)} onBlur={() => void add()} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), void add())} /></li>
      </ul>
      <Err of={`${f.id}.options`} />
    </Labelled>
  )
}
