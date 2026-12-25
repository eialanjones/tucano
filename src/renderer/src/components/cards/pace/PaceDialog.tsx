// The board's hours and pace: when the team works, what each pace does, and who is in it. Nothing changes until saved.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { clashes, weekMinutes, type BoardPlan } from '../../../../../shared/board-hours'
import { checkersIn, planOf } from '../../../../../shared/board-now'
import { L } from '../../../../../shared/lang'
import { toast, useStore } from '../../../store'
import { Modal } from '../../Modal'
import { CqIcon } from '../ui'
import type { CardsData } from '../useCards'
import { PacePeople, type Crew } from './PacePeople'
import { PaceRules } from './PaceRules'
import { PaceWeek } from './PaceWeek'
import { mergeList, mergePlan, same } from './merge'
import { saveBoard, usePace } from './usePace'
import { nameOf, span } from './words'

export type Part = 'when' | 'pace' | 'who'
const PARTS: [Part, () => string][] = [['when', () => L('ui.cards.pace.tabHours')], ['pace', () => L('ui.cards.pace.tabPace')], ['who', () => L('ui.cards.pace.tabWho')]]

interface Draft {
  plan: BoardPlan
  base: 'normal' | 'fast'
  crew: Crew
  batch: boolean
}

export function PaceDialog({ data, start = 'when', onClose }: { data: CardsData; start?: Part; onClose: () => void }): ReactNode {
  const p = usePace()
  const settings = useStore((s) => s.settings)
  const [was] = useState((): Draft => ({
    plan: p.plan,
    base: p.base === 'normal' ? 'normal' : 'fast',
    crew: { gets: settings.rhythmAgents ?? [], checks: checkersIn(settings) },
    batch: settings.boardBatch !== false
  }))
  const [now, setNow] = useState(was)
  const [part, setPart] = useState<Part>(start)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const open = useRef(true) // it may be closed while the save is still on its way
  useEffect(() => ((open.current = true), () => void (open.current = false)), [])
  const { plan } = now
  const edit = (next: (d: Draft) => Draft): void => (setError(''), setNow(next))
  const change = (patch: Partial<BoardPlan>): void => edit((n) => ({ ...n, plan: { ...n.plan, ...patch } }))
  const stopped = p.base === 'stop'
  // Agents that are gone stay saved as they are, but aren't shown or counted.
  const gets = now.crew.gets.filter((id) => data.team.some((a) => a.id === id)).length
  const wrong = plan.mode === 'week' ? clashes(plan.week) : new Set<number>()
  const total = weekMinutes(plan.week)
  const fast = weekMinutes(plan.week, 'fast')
  const problem = wrong.size ? L('ui.cards.pace.periodsCross') : plan.mode === 'week' && !total ? L('ui.cards.pace.needOnePeriod') : !gets && was.crew.gets.length ? L('ui.cards.pace.needOneAgent') : ''
  const dirty = !same(now, was)
  const sum =
    plan.mode === 'always' ? (stopped ? L('ui.cards.pace.sumStopped') : L('ui.cards.pace.sumAlways', { pace: nameOf(now.base) }))
    : !fast ? L('ui.cards.pace.sumNormal', { time: span(total) })
    : fast < total ? L('ui.cards.pace.sumMixed', { time: span(total), fast: span(fast) })
    : L('ui.cards.pace.sumFast', { time: span(total) })
  // Only what changed here, over what is saved now: someone else's change to the rest stays.
  const save = (): void => {
    if (saving) return
    const patch: Parameters<typeof saveBoard>[0] = {}
    if (!same(now.plan, was.plan)) {
      patch.boardPlan = mergePlan(was.plan, now.plan, planOf(settings))
      // New hours end a change for a while; the numbers and who takes part don't.
      const hours = ({ mode, week, tz }: typeof plan): unknown => ({ mode, week, tz })
      if (!same(hours(now.plan), hours(was.plan))) patch.boardHold = null
    }
    if (!stopped && now.base !== was.base) patch.rhythm = now.base
    if (!same(now.crew.gets, was.crew.gets)) patch.rhythmAgents = mergeList(was.crew.gets, now.crew.gets, settings.rhythmAgents ?? [], (id) => id)
    if (!same(now.crew.checks, was.crew.checks)) patch.boardCheckers = mergeList(was.crew.checks, now.crew.checks, checkersIn(settings), (c) => c.id)
    if (now.batch !== was.batch) patch.boardBatch = now.batch
    setSaving(true)
    setError('')
    saveBoard(patch).then(
      () => (toast(stopped ? L('ui.cards.pace.savedStopped') : L('ui.cards.pace.saved')), open.current && onClose()),
      (e: unknown) => {
        const said = e instanceof Error && e.message ? e.message : L('ui.store.tryAgain')
        const reason = said === L('ui.rpc.noConfirmation') ? L('ui.cards.pace.noAnswer') : said
        if (!open.current) return toast(L('ui.cards.pace.couldntSave', { reason }))
        setSaving(false)
        setError(reason)
      }
    )
  }
  return (
    <Modal usage="board_card_ask" title={L('ui.cards.pace.dialogTitle')} variant="form" onClose={onClose} className="cq-pace-dlg">
      <div className="cq cq-pd">
        <header className="cq-pd-h">
          <h2>{L('ui.cards.pace.dialogHeading')}</h2>
          <button type="button" className="cq-icon" aria-label={L('ui.cards.pace.close')} onClick={onClose}><CqIcon name="x" /></button>
        </header>
        <nav className="cq-tabs" aria-label={L('ui.cards.pace.parts')}>
          {PARTS.map(([id, label]) => <button key={id} type="button" aria-current={part === id ? 'page' : undefined} onClick={() => setPart(id)}>{label()}</button>)}
        </nav>
        <div className="cq-pd-b" key={part} aria-busy={saving}>
          {part === 'when' ? (
            <PaceWeek plan={plan} base={now.base} stopped={stopped} wrong={wrong} at={p.at} change={change} setBase={(base) => edit((n) => ({ ...n, base }))} />
          ) : part === 'pace' ? (
            <PaceRules plan={plan} batch={now.batch} agents={gets} change={change} setBatch={(batch) => edit((n) => ({ ...n, batch }))} />
          ) : (
            <PacePeople plan={plan} data={data} crew={now.crew} change={change} setCrew={(crew) => edit((n) => ({ ...n, crew }))} />
          )}
        </div>
        <footer className="cq-pd-f">
          <p className={error || problem ? 'is-warn' : ''} role="status">{error ? L('ui.cards.pace.couldntSave', { reason: error }) : problem || sum}</p>
          <span className="cq-gap" />
          <button type="button" className="cq-btn is-ghost" onClick={onClose}>{L('ui.cards.pace.cancel')}</button>
          <button type="button" className="cq-btn is-ink" aria-busy={saving} aria-disabled={saving} disabled={!saving && (!!problem || !dirty)} onClick={save}>
            {saving && <i className="cq-spin" aria-hidden="true" />}{saving ? L('ui.cards.pace.saving') : L('ui.cards.pace.save')}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
