// Who gets in on the board. The whole team has one place, and only who is different from it is listed: a team of thirty
// is still a short list. People and agents work the same way.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowAccess, FlowRole } from '../../../../../shared/flow/types'
import { isTeam } from '../../../../../shared/types'
import { call } from '../../../rpc'
import { useStore } from '../../../store'
import { confirmDialog } from '../../Dialogs'
import { Face, useWho } from '../Face'
import { FlIcon } from '../symbols'
import { Btn, Menu, menuFrom, Seg, Toggle, type MenuAt } from '../ui'
import { Group } from './parts'
import { Err, useRules } from './saver'

type Base = FlowAccess['base']
type Side = 'people' | 'agents'
export const roleName = (r: FlowRole): string => ({ admin: L('ui.flow.rules.roleAdmin'), edit: L('ui.flow.rules.roleEdit'), view: L('ui.flow.rules.roleView'), none: L('ui.flow.rules.roleNone') })[r]
const roleNote = (r: FlowRole, side: Side): string =>
  ({ admin: side === 'agents' ? L('ui.flow.rules.agentAdminNote') : L('ui.flow.rules.adminNote'), edit: L('ui.flow.rules.editNote'), view: L('ui.flow.rules.viewNote'), none: L('ui.flow.rules.noneNote') })[r]
export const teamWords = (a: FlowAccess): string => ({ edit: L('ui.flow.rules.teamEdits'), view: L('ui.flow.rules.teamViews'), none: L('ui.flow.rules.teamOut') })[a.base]
const ROLES: FlowRole[] = ['admin', 'edit', 'view', 'none']

export function TeamTab(): ReactNode {
  const { view, save } = useRules()
  return (
    <>
      <Access side="people" />
      <Access side="agents" />
      <Group title={L('ui.flow.rules.sameCard')}>
        <Toggle on={!!view.board.multi} label={L('ui.flow.rules.multi')} note={view.board.multi ? L('ui.flow.rules.multiOn') : L('ui.flow.rules.multiOff')} onChange={(multi) => void save('multi', (on) => call('flowEditBoard', { ...on, multi }), (b) => ({ ...b, multi: multi || undefined }))} />
        <Err of="multi" />
      </Group>
    </>
  )
}

function Access({ side }: { side: Side }): ReactNode {
  const { view, save } = useRules()
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const who = useWho(view.names)
  const people = useStore((s) => s.people)
  const agents = useStore((s) => s.agents)
  const access = view.board.access!
  const base = side === 'people' ? access.base : access.agentBase
  const own = access[side]
  const owner = side === 'people' ? people.find((p) => p.role === 'owner')?.id : undefined
  const known = side === 'people' ? people.map((p) => p.id) : agents.filter(isTeam).map((a) => a.id)
  // Those this person can't open elsewhere are on the board all the same.
  const all = [...new Set([...known, ...Object.keys(own), ...view.workers.filter((id) => who(id).agent === (side === 'agents'))])].map(who).filter((w) => !w.gone)
  const name = (a: { name: string; me: boolean }): string => (a.me ? L('ui.flow.common.nameYou', { name: a.name }) : a.name)
  const different = all.filter((w) => w.id !== owner && own[w.id]).sort((a, b) => ROLES.indexOf(own[a.id]!) - ROLES.indexOf(own[b.id]!) || a.name.localeCompare(b.name))
  const rest = all.filter((w) => w.id !== owner && !own[w.id]).sort((a, b) => a.name.localeCompare(b.name))

  const setBase = (r: Base): void =>
    void save(side, (on) => call('flowSetAccess', side === 'people' ? { ...on, base: r } : { ...on, agentBase: r }), (b) => ({ ...b, access: { ...b.access!, ...(side === 'people' ? { base: r } : { agentBase: r }) } }))
  const setRole = async (id: string, r: FlowRole | null): Promise<void> => {
    if (who(id).me && own[id] === 'admin' && r !== 'admin' && !(await confirmDialog({ title: L('ui.flow.rules.leaveAdmin'), body: L('ui.flow.rules.leaveAdminNote'), confirm: L('ui.flow.rules.leaveAdminYes'), danger: true }))) return
    const to = (m: Record<string, FlowRole>): Record<string, FlowRole> => {
      const { [id]: _, ...others } = m
      return r ? { ...others, [id]: r } : others
    }
    await save(side, (on) => call('flowSetAccess', side === 'people' ? { ...on, people: { [id]: r } } : { ...on, agents: { [id]: r } }), (b) => ({ ...b, access: { ...b.access!, [side]: to(b.access![side]) } }))
  }
  const roleItems = (id: string): MenuAt['items'] => [
    ...ROLES.map((r) => ({ key: r, label: roleName(r), note: roleNote(r, side), checked: own[id] === r, run: () => void setRole(id, r) })),
    ...(own[id] ? ['line' as const, { key: 'base', label: L('ui.flow.rules.sameAsTeam'), note: roleName(base), run: () => void setRole(id, null) }] : [])
  ]
  const pickOne = (el: Element): void =>
    setMenu(menuFrom(el, side === 'people' ? L('ui.flow.rules.whichPerson') : L('ui.flow.rules.whichAgent'), rest.map((w) => ({ key: w.id, label: name(w), icon: <Face who={w} size={24} />, run: (at) => setMenu({ ...at, title: name(w), items: roleItems(w.id), search: false }) })), true))
  return (
    <Group title={side === 'people' ? L('ui.flow.rules.people') : L('ui.flow.rules.agents')}>
      <div className="fl-r-base">
        <b>{side === 'people' ? L('ui.flow.rules.wholeTeam') : L('ui.flow.rules.allAgents')}</b>
        <Seg<Base> label={side === 'people' ? L('ui.flow.rules.wholeTeam') : L('ui.flow.rules.allAgents')} value={base} options={(['edit', 'view', 'none'] as Base[]).map((r) => [r, roleName(r)])} onChange={setBase} />
        <p className="fl-hint">{side === 'people' ? { edit: L('ui.flow.rules.baseEdit'), view: L('ui.flow.rules.baseView'), none: L('ui.flow.rules.baseNone') }[base] : { edit: L('ui.flow.rules.agentsEdit'), view: L('ui.flow.rules.agentsView'), none: L('ui.flow.rules.agentsNone') }[base]}</p>
      </div>
      <Err of={side} />
      <ul className="fl-r-team">
        {owner && <li><Face who={who(owner)} size={28} /><b>{name(who(owner))}</b><small>{L('ui.flow.rules.owner')}</small></li>}
        {different.map((w) => (
          <li key={w.id}><Face who={w} size={28} /><b>{name(w)}</b><button type="button" className="fl-pick" aria-haspopup="menu" aria-label={L('ui.flow.rules.placeOf', { name: w.name, role: roleName(own[w.id]!) })} onClick={(e) => setMenu(menuFrom(e.currentTarget, name(w), roleItems(w.id)))}><span>{roleName(own[w.id]!)}</span><FlIcon name="down" size={14} /></button></li>
        ))}
      </ul>
      {rest.length > 0 && <Btn kind="quiet" small menu open={!!menu} icon={<FlIcon name="plus" size={16} />} run={pickOne}>{side === 'people' ? L('ui.flow.rules.exceptPerson') : L('ui.flow.rules.exceptAgent')}</Btn>}
      {menu && <Menu key={menu.title} at={menu} onClose={() => setMenu(null)} />}
    </Group>
  )
}
