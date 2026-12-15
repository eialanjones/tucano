// The board's "Aguardando" glyph (a drawn clock: its tasks only wait for a time or another task, src/shared/board-work.ts
// onHold) and the "Preparado" column: work that is merged and only waits for the release train (src/shared/board-work.ts
// onTrain), and the sideways scroll that six columns need. Board.tsx places these pieces; the rules are in the core
// (src/core/board-train.ts): "O trem subiu" calls the agent of every prepared task to check it in production.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { L, locale } from '../../../shared/lang'
import { prsWords } from '../../../shared/board-work'
import type { Task } from '../../../shared/types'
import { call } from '../rpc'
import { loadTasks, toast, type Agent } from '../store'
import { Face } from './BoardTasks'
import { releaseHolds } from './boardHold'

export const HoldGlyph = (): ReactNode => (
  <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--text-3)" strokeWidth="1.6" /><path d="M8 4.6V8l2.3 1.4" fill="none" stroke="var(--text-3)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
)

export const TrainGlyph = (): ReactNode => (
  <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="var(--ok)" /><path d="M5 8.2l2 2 4-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
)

// "14:30", or "amanhã 14:30"-style short day first when it is not today.
function whenWords(at: number, now: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
}

// The top of the column: how many wait, and the one button that sends them to production check.
// First press asks once ("Chamar os N devs…?"), so a stray click never wakes the whole team.
// `taskIds`: the prepared tasks the column shows; the call goes to exactly these, so the count is who is called.
export function TrainStrip({ taskIds }: { taskIds: string[] }): ReactNode {
  const count = taskIds.length
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!count) setAsking(false)
  }, [count])
  // The confirm step appears from a click: keyboard users land on "Chamar" at once.
  useEffect(() => {
    if (asking) confirmRef.current?.focus()
  }, [asking])
  const go = async (): Promise<void> => {
    releaseHolds()
    setBusy(true)
    try {
      const r = await call('trainLeft', { taskIds })
      toast(r.failed ? L('ui.boardTrain.calledButSomeCouldNotBe', { called: r.called, failed: r.failed }) : L('ui.boardTrain.calledToCheck', { called: r.called }))
      setAsking(false)
    } catch (e) {
      toast(e instanceof Error ? e.message : L('ui.boardTrain.couldntCallThemTryAgain'))
      void loadTasks()
    } finally {
      setBusy(false)
    }
  }
  if (!count) return null
  return asking ? (
    <div className="bd-train-bar ask" role="group" aria-label={L('ui.boardTrain.confirmTheTrainLeft')}>
      <span>{L('ui.boardTrain.callTheDevsToCheckInProduction', { count })}</span>
      <span className="act">
        <button ref={confirmRef} className="bd-btn ink sm" disabled={busy} onClick={() => void go()}>{L('ui.boardTrain.call')}</button>
        <button className="bd-btn quiet sm" disabled={busy} onClick={() => setAsking(false)}>{L('ui.boardTrain.notNow')}</button>
      </span>
    </div>
  ) : (
    <div className="bd-train-bar">
      <span><b>{L('ui.boardTrain.countWaiting', { count })}</b></span>
      <button className="bd-btn ink sm" onClick={() => setAsking(true)}>{L('ui.boardTrain.theTrainLeft')}</button>
    </div>
  )
}

// One prepared task: who has it, its title, and when it is checked if it has a clock.
export function TrainCard({ t, agents, focus, onOpen, onDown, now, tag }: { t: Task; agents: Map<string, Agent>; focus: boolean; onOpen: () => void; onDown: (e: ReactPointerEvent) => void; now: number; tag?: ReactNode }): ReactNode {
  const a = t.agentId ? agents.get(t.agentId) : undefined
  const prs = t.progress?.prs?.length ? prsWords(t.progress.prs) : ''
  const open = (e: ReactKeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card task train ${focus ? 'focus' : ''}`} onPointerDown={onDown} onClick={onOpen} onKeyDown={open} aria-label={prs ? L('ui.boardTrain.titleWaitingForPrs', { title: t.title, prs }) : L('ui.boardTrain.titleWaitingForTheTrain', { title: t.title })}>
      <div className="bd-c-top"><Face agent={a} /><span className="nm">{a?.name ?? L('ui.board.noAgent')}</span></div>
      <div className="bd-c-title">{t.title}</div>
      {tag}
      <div className="bd-c-foot"><span className="bd-train-pill">{prs ? (t.progress?.until !== undefined ? L('ui.boardTrain.waitsForPrsChecksAt', { prs, when: whenWords(t.progress.until, now) }) : L('ui.boardTrain.waitsForPrs', { prs })) : t.progress?.until !== undefined ? L('ui.boardTrain.trainChecksAt', { when: whenWords(t.progress.until, now) }) : L('ui.boardTrain.waitingForTheTrain')}</span></div>
    </div>
  )
}

// Sideways hints for the scroller that holds the columns: a soft fade and an arrow on each side, shown only when
// there is more to that side. Arrows carry no text (a drawn chevron) and are named for screen readers.
export function ScrollHints({ scroller }: { scroller: RefObject<HTMLElement | null> }): ReactNode {
  const [more, setMore] = useState({ left: false, right: false })
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = (): void => {
      const next = { left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 }
      setMore((m) => (m.left === next.left && m.right === next.right ? m : next))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [scroller])
  // One column and its gap at a time.
  const by = (dir: 1 | -1): void => {
    const el = scroller.current
    const col = el?.querySelector<HTMLElement>('.bd-col')
    el?.scrollBy({ left: dir * ((col?.offsetWidth ?? 280) + 18), behavior: 'smooth' })
  }
  const chevron = (d: string): ReactNode => <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
  return (
    <>
      <div className={`bd-fade l ${more.left ? 'on' : ''}`} aria-hidden="true" />
      <div className={`bd-fade r ${more.right ? 'on' : ''}`} aria-hidden="true" />
      {more.left && <button className="bd-arrow l" aria-label={L('ui.boardTrain.seeTheColumnsOnTheLeft')} onClick={() => by(-1)}>{chevron('M10 3L5 8l5 5')}</button>}
      {more.right && <button className="bd-arrow r" aria-label={L('ui.boardTrain.seeMoreColumns')} onClick={() => by(1)}>{chevron('M6 3l5 5-5 5')}</button>}
    </>
  )
}
