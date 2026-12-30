// How a person does a subtask an agent asked of them: why, the way there, and the steps.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { GuideScreen, PersonGuide } from '../../../../../shared/person-guide'
import { navigate, openExternal, type View } from '../../../store'
import { Icon } from '../../ui'
import { Btn } from '../ui'

const SCREENS: Record<GuideScreen, View> = { vault: { kind: 'vault', tab: 'keys' }, logins: { kind: 'vault', tab: 'logins' }, connectors: { kind: 'connectors' }, routines: { kind: 'routines' }, board: { kind: 'board' }, settings: { kind: 'settings' } }

export function HowTo({ guide: g }: { guide: PersonGuide }): ReactNode {
  const go = g.url && /^https:\/\//i.test(g.url) ? () => openExternal(g.url!) : g.place === 'tucano' && g.screen ? () => navigate(SCREENS[g.screen!]) : undefined
  return (
    <div className="fl-cx-how">
      {g.why && <p>{g.why}</p>}
      <b>{L('ui.flow.step.howTo')}</b>
      <ol>{g.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
      {go ? <Btn small icon={<Icon name="link" size={15} />} run={go}>{L('ui.flow.step.openPlace', { place: g.label })}</Btn> : <p className="fl-hint">{L('ui.flow.step.where', { place: g.label })}</p>}
    </div>
  )
}
