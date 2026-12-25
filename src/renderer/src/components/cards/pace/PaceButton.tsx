// The pace of the board, in its header: what is on now, a quick change, and the way to the hours.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { L } from '../../../../../shared/lang'
import type { Rhythm } from '../../../../../shared/types'
import { amAdmin, toast, useStore } from '../../../store'
import { CqIcon } from '../ui'
import type { CardsData } from '../useCards'
import { PaceDialog } from './PaceDialog'
import { saveBoard, usePace, type PaceNow } from './usePace'
import { brakes, longLine, nameOf, nextWords, PaceSign, shortLine, whenWords } from './words'

const HOUR = 3_600_000
type Patch = Parameters<typeof saveBoard>[0]
type Lasts = '1h' | '3h' | 'next' | 'open'

function Quick({ p, at, onSet, onClose }: { p: PaceNow; at: DOMRect; onSet: () => void; onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const admin = useStore(amAdmin)
  const [before, setBefore] = useState<Rhythm | null>(null) // the pace a pick here replaced, to go back to after a while
  const [asked, setAsked] = useState<Lasts | null>(null) // the duration picked for the change
  const [saving, setSaving] = useState<Rhythm | Lasts | 'back' | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const week = p.plan.mode === 'week'
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.left = `${Math.max(12, Math.min(at.right - el.offsetWidth, innerWidth - el.offsetWidth - 12))}px`
    el.style.top = `${at.bottom + 8}px`
  }, [at])
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    ref.current?.focus({ preventScroll: true })
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    addEventListener('pointerdown', away, true)
    return () => {
      removeEventListener('pointerdown', away, true)
      if (back?.isConnected) back.focus({ preventScroll: true })
    }
  }, [])
  // One change is one patch: the pace and the change for a while go together.
  const save = (what: Rhythm | Lasts | 'back', patch: Patch, then: () => void): void => {
    if (saving) return
    setSaving(what)
    saveBoard(patch).then(
      () => (setSaving(null), then()),
      () => (setSaving(null), toast(L('ui.cards.pace.couldntChange')))
    )
  }
  const pick = (pace: Rhythm): void => {
    if (pace === p.wanted) return
    const patch: Patch =
      pace !== 'stop' && week
        ? { rhythm: p.base === 'stop' ? pace : p.base, boardHold: { pace, until: p.nextAt ?? null } }
        : { rhythm: pace, boardHold: null }
    save(pace, patch, () => (setBefore(before ?? p.base), setAsked(null)))
  }
  const keep = (lasts: Lasts, until: number | null): void => {
    const pace = p.wanted
    if (pace === 'off' || pace === 'paused') return
    const was = before ?? p.base
    // With hours, the saved pace is never "stopped" under a change: when it ends, the hours must come back.
    const base = was !== 'stop' ? was : week ? (pace === 'stop' ? 'fast' : pace) : 'stop'
    const patch: Patch = until === null && (pace === 'stop' || !week) ? { rhythm: pace, boardHold: null } : { rhythm: base, boardHold: { pace, until } }
    save(lasts, patch, () => setAsked(lasts))
  }
  const paces: [Rhythm, string][] = [
    ['fast', nextWords(p.plan.speeds.fast)],
    ['normal', nextWords(p.plan.speeds.normal)],
    ['stop', L('ui.cards.pace.stopNote')]
  ]
  const until = p.hold?.until
  const near = (t: number | undefined): boolean => !!until && !!t && Math.abs(until - t) < 60_000
  const lasts: [Lasts, string, boolean, () => number | null][] = [
    ['1h', L('ui.cards.pace.hours', { h: 1 }), asked === '1h' && !!until, () => Date.now() + HOUR],
    ['3h', L('ui.cards.pace.hours', { h: 3 }), asked === '3h' && !!until, () => Date.now() + 3 * HOUR],
    ...(p.nextAt ? [['next', L('ui.cards.pace.untilChip', { when: whenWords(p, p.nextAt) }), (!asked || asked === 'next') && near(p.nextAt), () => p.nextAt!] as [Lasts, string, boolean, () => number]] : []),
    ['open', L('ui.cards.pace.untilIChangeChip'), (!asked || asked === 'open') && !until, () => null]
  ]
  const changed = !!p.hold || (before !== null && before !== p.wanted && p.wanted !== 'off')
  return createPortal(
    <div ref={ref} className="cq cq-menu cq-quick" role="dialog" aria-label={L('ui.cards.pace.boardPace')} aria-busy={!!saving} tabIndex={-1} data-own-esc onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <p className="cq-quick-say" role="status"><b>{nameOf(p.doing)}</b> {longLine(p)}</p>
      {brakes(p).map((b) => <p key={b} className="cq-quick-warn">{b}</p>)}
      {admin && (
        <div role="radiogroup" aria-label={L('ui.cards.pace.paceNow')}>
          {paces.map(([id, note]) => (
            <button key={id} type="button" role="radio" aria-checked={p.wanted === id} aria-busy={saving === id} aria-disabled={!!saving} disabled={p.doing === 'paused'} onClick={() => pick(id)}>
              <PaceSign of={id} />
              <span className="cq-menu-t"><b>{nameOf(id)}</b><small>{note}</small></span>
              {saving === id ? <i className="cq-spin" aria-hidden="true" /> : p.wanted === id && <CqIcon name="check" />}
            </button>
          ))}
        </div>
      )}
      {admin && changed && p.doing !== 'paused' && p.wanted !== 'off' && (
        <div className="cq-quick-for">
          <span>{L('ui.cards.pace.forHowLong')}</span>
          <div>{lasts.map(([id, label, on, to]) => <button key={id} type="button" className="cq-chip" aria-pressed={on} aria-busy={saving === id} aria-disabled={!!saving} onClick={() => keep(id, to())}>{label}</button>)}</div>
        </div>
      )}
      <div className="cq-quick-f">
        {admin && p.hold && p.doing !== 'paused' && (
          <button type="button" className="cq-btn cq-quick-back" aria-busy={saving === 'back'} aria-disabled={!!saving} onClick={() => save('back', { boardHold: null }, () => (setBefore(null), setAsked(null)))}>{L('ui.cards.pace.backToPlan')}</button>
        )}
        {admin ? <button type="button" className="cq-btn is-ink" onClick={onSet}><CqIcon name="clock" />{L('ui.cards.pace.setUp')}</button> : <small>{L('ui.cards.pace.adminsOnly')}</small>}
      </div>
    </div>,
    document.body
  )
}

export function PaceButton({ data }: { data: CardsData }): ReactNode {
  const p = usePace()
  const [at, setAt] = useState<DOMRect | null>(null)
  const [setting, setSetting] = useState(false)
  if (!data.team.length) return null
  const short = shortLine(p)
  return (
    <>
      <button
        type="button"
        className={`cq-btn cq-pace is-${p.doing}`}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        title={[`${nameOf(p.doing)}. ${longLine(p)}`, ...brakes(p)].join(' ')}
        onPointerDown={(e) => at && e.stopPropagation()}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        <PaceSign of={p.doing} />
        <b>{nameOf(p.doing)}</b>
        {short && <span>{short}</span>}
        <CqIcon name="chev" size={14} />
      </button>
      {at && <Quick p={p} at={at} onClose={() => setAt(null)} onSet={() => (setAt(null), setSetting(true))} />}
      {setting && <PaceDialog data={data} onClose={() => setSetting(false)} />}
    </>
  )
}
