// The types of card: what kind of work each one is. Agents read when to use them.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowIcon, FlowType } from '../../../../../shared/flow/types'
import { call } from '../../../rpc'
import { confirmDialog } from '../../Dialogs'
import { COLORS, FlIcon, Glyph } from '../symbols'
import { IconPicker } from './IconPicker'
import { AddNamed, Bin, Item, Labelled, Words } from './parts'
import { MAX_NAME, same } from './save'
import { Err, useRules } from './saver'

const MAX_HINT = 200
const sym = (v: string, c: string): FlowIcon => ({ k: 'sym', v, c })
const READY = (): { name: string; hint: string; icon: FlowIcon }[] => [
  { name: L('ui.flow.rules.typeBug'), hint: L('ui.flow.rules.typeBugHint'), icon: sym('bug', COLORS[1]) },
  { name: L('ui.flow.rules.typeNew'), hint: L('ui.flow.rules.typeNewHint'), icon: sym('spark', COLORS[3]) },
  { name: L('ui.flow.rules.typeBetter'), hint: L('ui.flow.rules.typeBetterHint'), icon: sym('up', COLORS[6]) },
  { name: L('ui.flow.rules.typeUpkeep'), hint: L('ui.flow.rules.typeUpkeepHint'), icon: sym('wrench', COLORS[9]) }
]

export function TypesTab(): ReactNode {
  const { view, save } = useRules()
  const [open, setOpen] = useState<string>()
  const { types } = view.board
  const [bare] = useState(!types.length) // it began with none: the ready ones stay until all are in
  const ready = bare ? READY().filter((r) => !types.some((t) => t.name.toLocaleLowerCase() === r.name.toLocaleLowerCase())) : []
  const count = (id: string): number => view.tiles.filter((t) => t.typeId === id).length
  return (
    <>
      <p className="fl-r-lead">{L('ui.flow.rules.typesAbout')}</p>
      {types.length > 0 && (
        <ul className="fl-r-items">
          {types.map((t) => (
            <Item key={t.id} id={t.id} icon={<Glyph icon={t.icon} size={26} />} name={t.name} side={L('ui.flow.common.nCards', { n: count(t.id) })} open={open === t.id} onOpen={() => setOpen(open === t.id ? undefined : t.id)}>
              <Editor type={t} n={count(t.id)} onGone={() => setOpen(undefined)} />
            </Item>
          ))}
        </ul>
      )}
      {ready.length > 0 && (
        <div className="fl-r-ready">
          <p className="fl-hint">{L('ui.flow.rules.readyOnes')}</p>
          {ready.map((r) => <button key={r.name} type="button" onClick={() => void save('newType', (on) => call('flowSaveType', { ...on, ...r }), same)}><Glyph icon={r.icon} size={26} /><span><b>{r.name}</b><small>{r.hint}</small></span><FlIcon name="plus" size={16} /></button>)}
        </div>
      )}
      <AddNamed k="newType" main={!ready.length} label={L('ui.flow.rules.newType')} placeholder={L('ui.flow.rules.typeName')} onAdd={async (name) => {
        const out = await save('newType', (on) => call('flowSaveType', { ...on, name, icon: sym('check', COLORS[types.length % COLORS.length]!) }), same)
        if (out?.id) setOpen(out.id)
        return out
      }} />
    </>
  )
}

function Editor({ type: t, n, onGone }: { type: FlowType; n: number; onGone: () => void }): ReactNode {
  const { view, save } = useRules()
  const [from, setFrom] = useState<Element | null>(null)
  const change = (key: string, c: Partial<Pick<FlowType, 'name' | 'hint' | 'icon'>>): Promise<unknown> =>
    save(`${t.id}.${key}`, (on) => call('flowSaveType', { ...on, typeId: t.id, ...c }), (b) => ({ ...b, types: b.types.map((x) => (x.id === t.id ? { ...x, ...c } : x)) }))
  const remove = async (): Promise<void> => {
    const body = [n > 0 && L('ui.flow.rules.withoutType', { n }), view.away > 0 && L('ui.flow.rules.archivedToo')].filter(Boolean).join(' ')
    if ((n || view.away) && !(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: t.name }), body, confirm: L('ui.flow.common.delete'), danger: true }))) return
    onGone()
    await save(`${t.id}.name`, (on) => call('flowRemoveType', { ...on, typeId: t.id }), (b) => ({ ...b, types: b.types.filter((x) => x.id !== t.id) }), { say: L('ui.flow.common.wasDeleted', { name: t.name }) })
  }
  return (
    <>
      <div className="fl-r-top">
        <button type="button" className="fl-r-mark" aria-haspopup="dialog" aria-expanded={!!from} aria-label={L('ui.flow.rules.changeIcon')} title={L('ui.flow.rules.changeIcon')} onClick={(e) => setFrom(e.currentTarget)}><Glyph icon={t.icon} size={24} /><FlIcon name="down" size={12} /></button>
        <div className="fl-field fl-r-name"><Words of={`${t.id}.name`} value={t.name} label={L('ui.flow.rules.typeName')} max={MAX_NAME} required onSave={(name) => change('name', { name })} /><Err of={`${t.id}.name`} /></div>
      </div>
      <Err of={`${t.id}.icon`} />
      <Labelled label={L('ui.flow.rules.whenToUse')}><Words of={`${t.id}.hint`} value={t.hint} label={L('ui.flow.rules.whenToUse')} max={MAX_HINT} placeholder={L('ui.flow.rules.whenToUseHint')} onSave={(hint) => change('hint', { hint })} /><Err of={`${t.id}.hint`} /></Labelled>
      <div className="fl-r-end"><Bin label={L('ui.flow.rules.deleteType')} run={remove} /></div>
      {from && <IconPicker from={from} value={t.icon} must onPick={(icon) => icon && void change('icon', { icon })} onClose={() => setFrom(null)} />}
    </>
  )
}
