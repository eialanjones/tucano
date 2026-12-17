// The board's right-hand panel, "Para você": what other people gave me ("Comigo") and what agents suggested
// ("Sugestões"), kept beside the columns instead of above them. On a wide window it stays open (the choice is
// remembered); on a narrow one it slides over the board, closed until asked for.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Task } from '../../../shared/types'
import { useStore, type Agent } from '../store'
import { Suggestion } from './BoardTasks'
import { MyLane } from './MyLane'

const KEY = 'tucano.board.side'
const NARROW = '(max-width: 1000px)'
const ASIDE_ID = 'bd-aside'
const TOGGLE_ID = 'bd-aside-toggle'

export interface BoardSideState {
  open: boolean
  toggle: () => void
  close: () => void
}

const readPref = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

export function useBoardSide(): BoardSideState {
  const [wide, setWide] = useState(() => !window.matchMedia(NARROW).matches)
  const [pref, setPref] = useState(readPref)
  const [overlay, setOverlay] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia(NARROW)
    const on = (): void => {
      setWide(!mq.matches)
      // Leaving the overlay mode closes it, so coming back to a narrow window starts shut.
      if (!mq.matches) setOverlay(false)
    }
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const open = wide ? pref : overlay
  const toFront = (): void => void requestAnimationFrame(() => document.getElementById(TOGGLE_ID)?.focus())
  const toggle = useCallback((): void => {
    if (!wide) return setOverlay((v) => !v)
    setPref((v) => {
      try {
        localStorage.setItem(KEY, v ? '0' : '1')
      } catch {
        // The choice just isn't remembered.
      }
      return !v
    })
  }, [wide])
  // Closing from inside the panel hands the focus back to the button that opened it.
  const close = useCallback((): void => {
    if (wide) {
      setPref(false)
      try {
        localStorage.setItem(KEY, '0')
      } catch {
        // The choice just isn't remembered.
      }
    } else setOverlay(false)
    toFront()
  }, [wide])
  useEffect(() => {
    if (wide || !overlay) return
    const on = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [wide, overlay, close])
  // The overlay opens with the focus on its close button.
  useEffect(() => {
    if (!wide && overlay) requestAnimationFrame(() => document.querySelector<HTMLElement>('.bd-aside-x')?.focus())
  }, [wide, overlay])
  return { open, toggle, close }
}

const openMine = (forMe: Task[] | null): Task[] => (forMe ?? []).filter((t) => t.state !== 'done')

// The button in the board's header: opens and closes the panel, with how many things wait in it.
export function SideToggle({ side, suggestions }: { side: BoardSideState; suggestions: number }): ReactNode {
  const forMe = useStore((s) => s.forMe)
  const n = openMine(forMe).length + suggestions
  // A single, calm pulse on the badge when something new waits while the panel is shut (and once on mount if it already does).
  const [pulse, setPulse] = useState(0)
  const seen = useRef(-1)
  useEffect(() => {
    if (!side.open && suggestions > 0 && n > seen.current) setPulse((k) => k + 1)
    seen.current = n
  }, [n, side.open, suggestions])
  return (
    <button id={TOGGLE_ID} className="bd-btn soft bd-aside-toggle" aria-expanded={side.open} aria-controls={ASIDE_ID} onClick={side.toggle}>
      {L('ui.boardSide.title')}
      {n > 0 && <span key={pulse} className={pulse ? 'bd-aside-badge is-pulse' : 'bd-aside-badge'}>{n}</span>}
    </button>
  )
}

export function BoardSide({ side, suggestions, agents, team, onOpen }: { side: BoardSideState; suggestions: Task[]; agents: Map<string, Agent>; team: boolean; onOpen: (id: string) => void }): ReactNode {
  const forMe = useStore((s) => s.forMe)
  const mine = openMine(forMe).length
  return (
    <aside id={ASIDE_ID} className={`bd-aside ${side.open ? '' : 'closed'}`} aria-label={L('ui.boardSide.title')} aria-hidden={!side.open}>
      <div className="bd-aside-in">
        <div className="bd-aside-top">
          <h2>{L('ui.boardSide.title')}</h2>
          <button className="bd-aside-x" aria-label={L('ui.boardSide.close')} onClick={side.close}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="bd-aside-body">
          {(team || mine > 0) && (
            <section className="bd-aside-sec" aria-labelledby="bd-aside-h-mine">
              <h3 id="bd-aside-h-mine">{L('ui.boardSide.mine')}<span>· {mine}</span></h3>
              <MyLane onOpen={onOpen} />
            </section>
          )}
          <section className="bd-aside-sec" aria-labelledby="bd-aside-h-sug">
            <h3 id="bd-aside-h-sug">{L('ui.boardSide.suggestions')}<span>· {suggestions.length}</span></h3>
            {suggestions.length ? (
              <div className="bd-aside-sugs">{suggestions.map((t) => <Suggestion key={t.id} t={t} agent={t.suggestedBy ? agents.get(t.suggestedBy) : undefined} />)}</div>
            ) : (
              <div className="bd-my bd-my-empty"><b>{L('ui.boardSide.noSuggestions')}</b></div>
            )}
          </section>
        </div>
      </div>
    </aside>
  )
}
