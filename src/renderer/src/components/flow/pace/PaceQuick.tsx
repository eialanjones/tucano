// What the board is doing now, and the change for a while: from its button in the bar and on top of its window.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView } from '../../../../../shared/flow/view'
import type { Rhythm } from '../../../../../shared/types'
import { flowNow, useNow } from '../../../store/flow'
import { FlIcon } from '../symbols'
import { Btn, Chip } from '../ui'
import { clockWords } from '../when'
import { backToPlan, holdFor, nowWords, offPlan, paceName, planned, setPace, untilWords, type PaceChange, type Sign } from './words'

const HOUR = 3_600_000
const SIGNS: Record<Sign, string> = {
  fast: 'M13 3 5 14h6l-1 7 8-11h-6z',
  normal: 'M8 5.5 18 12 8 18.500z',
  off: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.500z',
  stop: 'M9 5.500v13M15 5.500v13',
  paused: 'M9 5.500v13M15 5.500v13'
}
export const PaceSign = ({ of, size = 18 }: { of: Sign; size?: number }): ReactNode => (
  <svg className={`fl-i fl-ps is-${of}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={SIGNS[of]} /></svg>
)

type Lasts = '1' | '3' | 'next' | 'open'
// `said`: its button already tells until when.
export function PaceQuick({ view, wide, said, onSet }: { view: FlowBoardView; wide?: boolean; said?: boolean; onSet?: () => void }): ReactNode {
  const now = useNow()
  const { doing, hold, nextAt } = view.now
  const { rhythm, plan } = view.board.pace
  const [base, setBase] = useState<Rhythm | null>(null) // the pace before the first pick here
  const [asked, setAsked] = useState<Lasts | null>(null)
  const [busy, setBusy] = useState<Rhythm | Lasts | 'back' | null>(null)
  const [bad, setBad] = useState<string>()
  const admin = view.role === 'admin'
  const week = plan.mode === 'week'
  const off = doing === 'paused'
  const wanted: Rhythm | undefined = hold ? hold.pace : rhythm === 'stop' ? 'stop' : doing === 'off' || doing === 'paused' ? undefined : week ? (planned(view, now) as Rhythm) : rhythm

  const save = async (what: NonNullable<typeof busy>, c: PaceChange, then: () => void): Promise<void> => {
    if (busy) return
    setBusy(what)
    setBad(undefined)
    if (await setPace(view, c, { quiet: true, onFail: setBad })) then()
    setBusy(null)
  }
  const pick = (pace: Rhythm): void => {
    if (pace === wanted) return
    const was = base ?? rhythm
    // Picking what the hours say anyway is going back to them.
    const back = week && planned(view, now) === pace
    const until = pace !== 'stop' && week ? (nextAt ?? null) : null
    void save(pace, back ? backToPlan(view) : holdFor(view, pace, until, was), () => (setBase(back ? null : was), setAsked(null)))
  }
  const keep = (lasts: Lasts, until: number | null): void => {
    const pace = hold?.pace ?? wanted
    if (pace) void save(lasts, holdFor(view, pace, until, base ?? rhythm), () => (setBase(base ?? rhythm), setAsked(lasts)))
  }
  const near = !!hold?.until && !!nextAt && Math.abs(hold.until - nextAt) < 60_000
  const lasts: [Lasts, string, boolean, () => number | null][] = [
    ['1', L('ui.flow.rules.anHour'), asked === '1' && !!hold?.until, () => flowNow() + HOUR],
    ['3', L('ui.flow.rules.threeHours'), asked === '3' && !!hold?.until, () => flowNow() + 3 * HOUR],
    ...(nextAt ? [['next', L('ui.flow.pace.untilChip', { when: clockWords(nextAt, now) }), near && asked !== '1' && asked !== '3', () => nextAt] as [Lasts, string, boolean, () => number]] : []),
    ['open', L('ui.flow.pace.untilIChange'), !hold?.until, () => null]
  ]
  const paces: [Rhythm, string][] = [['fast', L('ui.flow.pace.fastNote')], ['normal', L('ui.flow.pace.normalNote')], ['stop', L('ui.flow.pace.stopNote')]]
  const changed = hold || (base !== null && base !== wanted && wanted !== undefined)
  // The one on says until when, unless that is on screen already, or why it isn't quite so. What is on gets a line of
  // its own only when none of them is.
  const until = said || changed ? '' : untilWords(view, now)
  const noteOf = (p: Rhythm, note: string): string => (p !== wanted ? note : p !== 'stop' && (view.now.braked || view.quiet) ? nowWords(view, now) : until ? `${note}, ${until}` : note)
  return (
    <div className={`fl-pq ${wide ? 'is-wide' : ''}`} aria-busy={!!busy}>
      {(!admin || off || !wanted) && (
        <div className={`fl-pq-now is-${doing}`} role="status">
          <i><PaceSign of={doing} size={20} /></i>
          <p><b>{paceName(doing)}</b><span>{nowWords(view, now)}</span></p>
        </div>
      )}
      {admin && !off && (
        <div className="fl-pq-pick" role="radiogroup" aria-label={L('ui.flow.pace.now')}>
          {paces.map(([p, note]) => (
            <button key={p} type="button" role="radio" aria-checked={wanted === p} data-first={(wanted ?? 'fast') === p || undefined} onClick={() => pick(p)} onKeyDown={(e) => {
              const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
              const all = by && [...e.currentTarget.parentElement!.querySelectorAll('button')]
              if (all) (e.preventDefault(), all[(all.indexOf(e.currentTarget) + by! + all.length) % all.length]!.focus())
            }}>
              {busy === p ? <i className="fl-spin" /> : <PaceSign of={p} />}
              <span><b>{p === 'stop' ? L('ui.flow.pace.pauseBoard') : paceName(p)}</b><small>{noteOf(p, note)}</small></span>
              {wanted === p && busy !== p && <FlIcon name="check" size={16} />}
            </button>
          ))}
        </div>
      )}
      {admin && !off && changed && (
        <div className="fl-pq-for">
          <p>{L('ui.flow.pace.forHowLong')}</p>
          <span className="fl-chips">{lasts.map(([id, label, on, to]) => <Chip key={id} on={on} onClick={() => !on && keep(id, to())}>{label}</Chip>)}</span>
        </div>
      )}
      {bad && <p className="fl-err" role="alert">{bad}</p>}
      {admin && !off && offPlan(view) && <Btn small run={() => save('back', backToPlan(view), () => (setBase(null), setAsked(null)))}>{week ? L('ui.flow.pace.backToPlan') : L('ui.flow.pace.backToUsual')}</Btn>}
      {!admin && !wide && <p className="fl-hint">{L('ui.flow.pace.adminsChange')}</p>}
      {onSet && <Btn kind="quiet" small run={onSet}>{admin ? L('ui.flow.pace.setHours') : L('ui.flow.pace.seeHours')}</Btn>}
    </div>
  )
}
