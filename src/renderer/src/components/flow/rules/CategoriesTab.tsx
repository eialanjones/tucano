// The categories: subjects that go on after a project ends.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowCategory } from '../../../../../shared/flow/types'
import { call } from '../../../rpc'
import { confirmDialog } from '../../Dialogs'
import { COLORS } from '../symbols'
import { AddNamed, Bin, Item, Swatches, Words } from './parts'
import { MAX_NAME, same } from './save'
import { Err, useRules } from './saver'

const Dot = ({ color }: { color: string }): ReactNode => <span className="fl-r-dot" style={{ ['--c' as string]: color }} />

export function CategoriesTab(): ReactNode {
  const { view, save } = useRules()
  const [open, setOpen] = useState<string>()
  const all = view.board.categories
  const count = (id: string): number => view.tiles.filter((t) => t.categoryId === id).length
  return (
    <>
      <p className="fl-r-lead">{L('ui.flow.rules.categoriesAbout')}</p>
      {all.length > 0 && (
        <ul className="fl-r-items">
          {all.map((c) => (
            <Item key={c.id} id={c.id} icon={<Dot color={c.color} />} name={c.name} side={L('ui.flow.common.nCards', { n: count(c.id) })} open={open === c.id} onOpen={() => setOpen(open === c.id ? undefined : c.id)}>
              <Editor category={c} n={count(c.id)} onGone={() => setOpen(undefined)} />
            </Item>
          ))}
        </ul>
      )}
      <AddNamed k="newCategory" main label={L('ui.flow.rules.newCategory')} placeholder={L('ui.flow.rules.categoryName')} onAdd={async (name) => {
        const color = COLORS.find((x) => !all.some((c) => c.color === x)) ?? COLORS[all.length % COLORS.length]!
        const out = await save('newCategory', (on) => call('flowSaveCategory', { ...on, name, color }), same)
        if (out?.id) setOpen(out.id)
        return out
      }} />
    </>
  )
}

function Editor({ category: c, n, onGone }: { category: FlowCategory; n: number; onGone: () => void }): ReactNode {
  const { view, save } = useRules()
  const projects = view.projects.filter((p) => p.categoryId === c.id).length
  const change = (key: string, to: Partial<Pick<FlowCategory, 'name' | 'color'>>): Promise<unknown> =>
    save(`${c.id}.${key}`, (on) => call('flowSaveCategory', { ...on, categoryId: c.id, ...to }), (b) => ({ ...b, categories: b.categories.map((x) => (x.id === c.id ? { ...x, ...to } : x)) }))
  const remove = async (): Promise<void> => {
    const body = [(n > 0 || projects > 0) && L('ui.flow.rules.withoutCategory', { n, p: projects }), view.away > 0 && L('ui.flow.rules.archivedToo')].filter(Boolean).join(' ')
    if (body && !(await confirmDialog({ title: L('ui.flow.common.deleteAsk', { name: c.name }), body, confirm: L('ui.flow.common.delete'), danger: true }))) return
    onGone()
    await save(`${c.id}.name`, (on) => call('flowRemoveCategory', { ...on, categoryId: c.id }), (b) => ({ ...b, categories: b.categories.filter((x) => x.id !== c.id) }), { say: L('ui.flow.common.wasDeleted', { name: c.name }) })
  }
  return (
    <>
      <div className="fl-field fl-r-name"><Words of={`${c.id}.name`} value={c.name} label={L('ui.flow.rules.categoryName')} max={MAX_NAME} required onSave={(name) => change('name', { name })} /><Err of={`${c.id}.name`} /></div>
      <Swatches value={c.color} onPick={(color) => void change('color', { color })} />
      <Err of={`${c.id}.color`} />
      <div className="fl-r-end"><Bin label={L('ui.flow.rules.deleteCategory')} run={remove} /></div>
    </>
  )
}
