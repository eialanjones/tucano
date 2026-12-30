// Hours and pace of the board: what it does now, when agents work, and how fast. The hours are worked out here and
// saved together, only what changed over what is saved by then; the change for a while on top goes at once, as anywhere.
import { useState, type ReactNode } from 'react'
import { DAY, PRESETS, sameWeek, weekMinute, weekMinutes, type BoardPlan, type Pace } from '../../../../../shared/board-hours'
import { L } from '../../../../../shared/lang'
import type { Rhythm } from '../../../../../shared/types'
import { flowView, useNow } from '../../../store/flow'
import { confirmDialog } from '../../Dialogs'
import type { PaceDialogProps } from '../props'
import { Fold } from '../rules/parts'
import { FlIcon } from '../symbols'
import { Btn, Dialog, Menu, menuFrom, Seg, Toggle, usePhone, type MenuAt } from '../ui'
import { listWords } from '../words'
import { useWho } from '../Face'
import { mergePlan, same } from './merge'
import { PaceDay } from './PaceDay'
import { OwnPaces, PaceNumbers, speedWords } from './PaceNumbers'
import { PaceQuick } from './PaceQuick'
import { Mini, PaceWeek } from './PaceWeek'
import { cityName, paceName, setPace, timeThere, weekWords, zoneName } from './words'

type Kind = 'always' | 'office' | 'nights' | 'own'
const BRAKE = 80

export function PaceDialog({ view, onClose }: PaceDialogProps): ReactNode {
  const phone = usePhone()
  const now = useNow()
  const who = useWho(view.names)
  const readOnly = view.role !== 'admin'
  const saved = view.board.pace
  const [was, setWas] = useState({ plan: saved.plan, rhythm: saved.rhythm })
  const [plan, setPlan] = useState<BoardPlan>(saved.plan)
  const [rhythm, setRhythm] = useState<Rhythm>(saved.rhythm)
  const [mine, setMine] = useState(false) // "do meu jeito", even while the week still equals a ready-made one
  const [own, setOwn] = useState(saved.plan.week) // the week of one's own, kept while looking at the others
  const [bad, setBad] = useState<string>()
  const [zones, setZones] = useState<MenuAt | null>(null)
  // Nothing touched here: what someone else saves meanwhile just shows. Touched, it waits under what was changed.
  const touched = !same(plan, was.plan) || rhythm !== was.rhythm
  if (!touched && (!same(saved.plan, was.plan) || saved.rhythm !== was.rhythm)) {
    setWas({ plan: saved.plan, rhythm: saved.rhythm })
    setPlan(saved.plan)
    setRhythm(saved.rhythm)
  }

  const change = (c: Partial<BoardPlan>): void => (setBad(undefined), setPlan((p) => ({ ...p, ...c })))
  const kind: Kind = plan.mode === 'always' ? 'always' : mine ? 'own' : sameWeek(plan.week, PRESETS.office) ? 'office' : sameWeek(plan.week, PRESETS.nights) ? 'nights' : 'own'
  const paint = (week: BoardPlan['week']): void => (setMine(true), setOwn(week), change({ week }))
  const pick = (k: Kind): void => {
    setMine(k === 'own')
    if (k === 'always') change({ mode: 'always' })
    else change({ mode: 'week', week: k === 'own' ? own : PRESETS[k] })
  }
  const all: BoardPlan['week'] = Array.from({ length: 7 }, () => [{ from: 0, to: 0, pace: rhythm === 'fast' ? 'fast' : 'normal' }])
  const cards: [Kind, string, string, BoardPlan['week']][] = [
    ['always', L('ui.flow.pace.always'), L('ui.flow.pace.alwaysNote'), all],
    ['office', L('ui.flow.pace.office'), L('ui.flow.pace.officeNote'), PRESETS.office],
    ['nights', L('ui.flow.pace.nights'), L('ui.flow.pace.nightsNote'), PRESETS.nights],
    ['own', L('ui.flow.pace.myWay'), phone ? L('ui.flow.pace.myWayPhone') : L('ui.flow.pace.myWayNote'), own]
  ]
  const close = async (): Promise<void> => {
    if (!touched || readOnly || (await confirmDialog({ title: L('ui.flow.pace.dropChanges'), confirm: L('ui.flow.new.discard') }))) onClose()
  }
  const save = async (): Promise<void> => {
    if (plan.mode === 'week' && !weekMinutes(plan.week)) return setBad(L('ui.flow.pace.needHours'))
    const last = flowView(view.board.id) ?? view
    const next = mergePlan(was.plan, plan, last.board.pace.plan)
    const out = await setPace(last, { ...(same(next, last.board.pace.plan) ? {} : { plan: next }), ...(rhythm !== was.rhythm ? { rhythm } : {}) }, { quiet: true, onFail: setBad, say: L('ui.flow.pace.savedHours') })
    if (out) onClose()
  }
  const today = Math.floor(weekMinute(now, plan.tz) / DAY)
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone
  const zone = (
    <p className="fl-hint fl-pc-z">
      {plan.tz === here ? L('ui.flow.pace.zone', { zone: zoneName(plan.tz) }) : L('ui.flow.pace.zoneOther', { zone: zoneName(plan.tz), time: timeThere(plan.tz, now) })}{' '}
      {!readOnly && <button type="button" className="fl-link" onClick={(e) => setZones(menuFrom(e.currentTarget, L('ui.flow.pace.whichZone'), [...new Set([plan.tz, here, ...Intl.supportedValuesOf('timeZone')])].map((z) => ({ key: z, label: cityName(z), note: z.split('/').slice(0, -1).join(' · ').replace(/_/g, ' '), checked: z === plan.tz, run: () => change({ tz: z }) })), true))}>{L('ui.flow.pace.changeZone')}</button>}
    </p>
  )
  const extras: [boolean, string, string, (on: boolean) => void][] = [
    [plan.urgent, L('ui.flow.pace.urgent'), L('ui.flow.pace.urgentNote'), (urgent) => change({ urgent })],
    [plan.brake !== null, L('ui.flow.pace.brake'), L('ui.flow.pace.brakeNote', { n: plan.brake ?? BRAKE }), (on) => change({ brake: on ? (was.plan.brake ?? BRAKE) : null })]
  ]
  const owners = Object.keys(plan.own).map((id) => who(id).name)
  return (
    <Dialog usage="flow_pace" title={L('ui.flow.board.pace')} onClose={() => void close()} {...(readOnly ? {} : { foot: <>{bad && <p className="fl-err fl-pc-bad" role="alert">{bad}</p>}<Btn kind="quiet" run={() => void close()}>{touched ? L('ui.flow.common.cancel') : L('ui.flow.pace.close')}</Btn><Btn kind="main" disabled={!touched} run={save}>{L('ui.flow.common.save')}</Btn></> })}>
      <div className="fl-pc">
        <PaceQuick view={view} wide />
        {readOnly && <p className="fl-hint">{L('ui.flow.pace.adminsChange')}</p>}
        <section>
          <h3>{L('ui.flow.pace.whenWork')}</h3>
          <div className="fl-pc-k" role="radiogroup" aria-label={L('ui.flow.pace.whenWork')}>
            {cards.filter(([k]) => !readOnly || k === kind).map(([k, name, note, week]) => <button key={k} type="button" role="radio" aria-checked={k === kind} disabled={readOnly} onClick={() => k !== kind && pick(k)}><Mini week={week} /><b>{name}</b><small>{note}</small></button>)}
          </div>
          {kind === 'always' && !readOnly && (
            <div className="fl-pc-a"><span>{L('ui.flow.pace.atPace')}</span><Seg<Rhythm> label={L('ui.flow.pace.rhythm')} value={rhythm} options={[['normal', paceName('normal')], ['fast', paceName('fast')]]} onChange={(r) => (setBad(undefined), setRhythm(r))} />{rhythm === 'stop' && <small className="fl-hint">{L('ui.flow.pace.picksUp')}</small>}</div>
          )}
          {kind === 'own' && (readOnly ? <p className="fl-hint">{weekWords(plan.week)}</p> : phone ? <PaceDay week={plan.week} start={today} onChange={paint} /> : <PaceWeek week={plan.week} tz={plan.tz} onChange={paint} />)}
          {kind !== 'always' && zone}
        </section>
        <section className="fl-pc-t">
          {readOnly ? (
            // Read, not switched: a switch that can't be used is only grey.
            extras.map(([on, name, note]) => <p key={name} className="fl-pc-r"><FlIcon name={on ? 'check' : 'x'} size={16} /><span><b>{name}</b><small>{on ? note : L('ui.flow.pace.isOff')}</small></span></p>)
          ) : (
            extras.map(([on, name, note, set]) => <Toggle key={name} on={on} label={name} note={note} onChange={set} />)
          )}
        </section>
        <div className="fl-r-folds">
          <Fold title={L('ui.flow.pace.howFast')} now={(['normal', 'fast'] as Pace[]).map((p) => `${paceName(p)}: ${speedWords(plan.speeds[p])}`).join(' · ')}><PaceNumbers plan={plan} readOnly={readOnly} onChange={change} /></Fold>
          <Fold title={L('ui.flow.pace.ownPace')} now={owners.length ? listWords(owners) : L('ui.flow.pace.ownNone')} on={owners.length > 0}><OwnPaces view={view} own={plan.own} readOnly={readOnly} onChange={(o) => change({ own: o })} /></Fold>
        </div>
      </div>
      {zones && <Menu at={zones} onClose={() => setZones(null)} />}
    </Dialog>
  )
}
