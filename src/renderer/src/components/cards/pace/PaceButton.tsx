// The pace of the board, in its header: what is on now, a quick change, and the way to the hours.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Rhythm } from '../../../../../shared/types'
import { amAdmin, useStore } from '../../../store'
import { CqIcon } from '../ui'
import type { CardsData } from '../useCards'
import { PaceDialog } from './PaceDialog'
import { setBase, setHold, usePace, type PaceNow } from './usePace'
import { longLine, NAMES, nextWords, PaceSign, shortLine, whenWords } from './words'

const HOUR = 3_600_000

function Quick({ p, at, onSet, onClose }: { p: PaceNow; at: DOMRect; onSet: () => void; onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const admin = useStore(amAdmin)
  const [before, setBefore] = useState<Rhythm | null>(null) // the pace a pick here replaced, to go back to after a while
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
  const pick = (pace: Rhythm): void => {
    if (pace === p.doing) return
    setBefore(before ?? p.base)
    if (pace === 'stop' || !week) return (setHold(null), setBase(pace))
    if (p.base === 'stop') setBase(pace)
    setHold({ pace, until: p.next ? p.at + p.next.inMin * 60_000 : null })
  }
  const keep = (until: number | null): void => {
    const pace = p.doing as Rhythm
    if (!week && until === null) return (setHold(null), setBase(pace))
    if (before && !week) setBase(before)
    setHold({ pace, until })
  }
  const paces: [Rhythm, string][] = [
    ['fast', nextWords(p.plan.speeds.fast)],
    ['normal', nextWords(p.plan.speeds.normal)],
    ['stop', 'Ninguém pega tarefa nova.']
  ]
  const until = p.hold?.until
  const nextAt = week && p.next ? p.at + p.next.inMin * 60_000 : undefined
  const near = (t: number | undefined): boolean => !!until && !!t && Math.abs(until - t) < 60_000
  const [asked, setAsked] = useState<number>(0) // hours picked for the change
  const lasts: [string, boolean, () => void][] = [
    ['1 h', asked === 1, () => (setAsked(1), keep(Date.now() + HOUR))],
    ['3 h', asked === 3, () => (setAsked(3), keep(Date.now() + 3 * HOUR))],
    ...(nextAt ? [[`Até ${whenWords(p.next!)}`, near(nextAt) && !asked, () => (setAsked(0), keep(nextAt))] as [string, boolean, () => void]] : []),
    ['Até eu mudar', !until && !asked, () => (setAsked(0), keep(null))]
  ]
  const changed = (before !== null && p.doing !== 'stop' && (week || before !== p.doing)) || !!p.hold
  return createPortal(
    <div ref={ref} className="cq cq-menu cq-quick" role="dialog" aria-label="Ritmo do quadro" tabIndex={-1} data-own-esc onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <p className="cq-quick-say"><b>{NAMES[p.doing]}</b> {longLine(p)}</p>
      <div role="radiogroup" aria-label="Ritmo agora">
        {paces.map(([id, note]) => (
          <button key={id} type="button" role="radio" aria-checked={p.doing === id} disabled={!admin || p.doing === 'paused'} onClick={() => pick(id)}>
            <PaceSign of={id} />
            <span className="cq-menu-t"><b>{NAMES[id]}</b><small>{note}</small></span>
            {p.doing === id && <CqIcon name="check" />}
          </button>
        ))}
      </div>
      {admin && changed && p.doing !== 'paused' && (
        <div className="cq-quick-for">
          <span>Por quanto tempo?</span>
          <div>{lasts.map(([label, on, run]) => <button key={label} type="button" className="cq-chip" aria-pressed={on} onClick={run}>{label}</button>)}</div>
        </div>
      )}
      <div className="cq-quick-f">
        {admin ? <button type="button" className="cq-btn is-ink" onClick={onSet}><CqIcon name="clock" />Configurar horário e ritmo</button> : <small>Só quem administra muda o ritmo.</small>}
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
        title={`${NAMES[p.doing]}. ${longLine(p)}`}
        onPointerDown={(e) => at && e.stopPropagation()}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        <PaceSign of={p.doing} />
        <b>{NAMES[p.doing]}</b>
        {short && <span>{short}</span>}
        <CqIcon name="chev" size={14} />
      </button>
      {at && <Quick p={p} at={at} onClose={() => setAt(null)} onSet={() => (setAt(null), setSetting(true))} />}
      {setting && <PaceDialog p={p} data={data} onClose={() => setSetting(false)} />}
    </>
  )
}
