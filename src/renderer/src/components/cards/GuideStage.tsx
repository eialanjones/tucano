// The agent's browser inside the card: the steps on one side, the live page on the other. The person drives it while
// this is on screen; leaving without finishing hands it back.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { GuideOpened } from '../../../../shared/person-guide'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { browserInput, toast, useFrame, useStore, windowless } from '../../store'
import { DrivenScreen, UrlBar } from '../Panel'
import { PersonActions, useAsker } from '../PersonTask'
import { said } from './actions'
import { forgetHeld, inTurn, openedGuides, rememberHeld, useAgentWaits } from './guide'
import { GuideFinish } from './GuideFinish'
import { GuideSteps } from './PersonGuide'

const FINISH_ID = 'cq-guide-finish'

// A phone opens its keyboard only for a real field: what is typed here goes to the page and is kept nowhere.
function TouchKeys({ agentId, whose }: { agentId: string; whose: 'mine' | 'team' }): ReactNode {
  const field = useRef<HTMLInputElement>(null)
  const flush = (el: HTMLInputElement | null): void => {
    if (!el) return
    if (el.value) browserInput(agentId, { kind: 'text', text: el.value }, whose)
    el.value = ''
  }
  const press = (key: 'Backspace' | 'Enter'): void => browserInput(agentId, { kind: 'key', key }, whose)
  return (
    <div className="cq-guide-keys">
      <input
        ref={field}
        type="text"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={L('ui.personGuide.typeHere')}
        aria-label={L('ui.personGuide.typeHere')}
        onInput={(e) => !(e.nativeEvent as InputEvent).isComposing && flush(e.currentTarget)}
        onCompositionEnd={(e) => flush(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), flush(e.currentTarget), press('Enter'))
          else if (e.key === 'Backspace' && !e.currentTarget.value) press('Backspace')
        }}
      />
      <button type="button" className="cq-btn" onPointerDown={(e) => e.preventDefault()} onClick={() => (field.current?.value ? (field.current.value = field.current.value.slice(0, -1)) : press('Backspace'))}>{L('ui.personGuide.erase')}</button>
      <button type="button" className="cq-btn" onPointerDown={(e) => e.preventDefault()} onClick={() => (flush(field.current), press('Enter'))}>{L('ui.personGuide.enter')}</button>
    </div>
  )
}

export function GuideStage({ t, onBack, onDone }: { t: Task; onBack: () => void; onDone: () => void }): ReactNode {
  const g = t.guide!
  const { name } = useAsker(t)
  const waits = useAgentWaits(t)
  const [got, setGot] = useState<GuideOpened | null>(null) // null: still opening
  const [asking, setAsking] = useState(false)
  const held = useRef(false)
  const finishing = useRef(false)
  const mounted = useRef(0)
  const wasShown = useRef(false)
  const started = useRef(false)
  const [tries, setTries] = useState(0)
  const [late, setLate] = useState(false) // no picture after a while: offer another try

  const leave = (): Promise<void> =>
    inTurn(t.id, async () => {
      if (!held.current) return
      held.current = false
      await call('leaveGuide', { taskId: t.id })
      forgetHeld()
    }).catch(() => {})
  const open = (): void => {
    wasShown.current = false
    setGot(null)
    setLate(false)
    setTries((n) => n + 1)
    void inTurn(t.id, async () => {
      const r = await call('openGuide', { taskId: t.id })
      held.current = r.state === 'browser'
      if (held.current) rememberHeld(t.id)
      if (r.state === 'browser') openedGuides.add(t.id)
      return r
    }).then(setGot, (e: unknown) => setGot({ state: 'failed', reason: said(e, L('ui.personGuide.couldntOpen')) }))
  }
  useEffect(() => {
    mounted.current++
    if (!started.current) {
      started.current = true
      open()
    }
    return () => {
      mounted.current--
      // A moment later: in development React takes effects down and puts them right back.
      queueMicrotask(() => {
        if (!mounted.current && !finishing.current) void leave()
      })
    }
  }, [])

  const browser = got?.state === 'browser' ? got : undefined
  const view = useStore((s) => (browser ? s.browsers.find((b) => b.agentId === browser.agentId && b.lane === browser.lane) : undefined))
  const frame = useFrame(browser?.lane ?? '') ?? view?.frame
  if (view?.shown) wasShown.current = true
  const lost = wasShown.current && !view?.shown && !finishing.current
  const waiting = !frame && (!got || got.state === 'browser')
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setLate(true), 15_000)
    return () => clearTimeout(timer)
  }, [waiting, tries])
  // On a phone a whole page is too small to touch: enlarged, starting from its middle, where a sign-in sits.
  const narrow = matchMedia('(max-width: 760px)').matches
  const [enlarged, setWide] = useState(false)
  const wide = enlarged && narrow // turned on its side, the page is big enough
  const pane = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (wide && pane.current) pane.current.scrollTo((pane.current.scrollWidth - pane.current.clientWidth) / 2, (pane.current.scrollHeight - pane.current.clientHeight) / 2)
  }, [wide])
  const live = !!browser && !lost && !(late && !frame)

  const askAgain = async (): Promise<void> => {
    setAsking(true)
    try {
      await leave() // the page goes back to the person first; the agent is asked after
      await call('askGuideAgain', { taskId: t.id })
      toast(L('ui.personGuide.asked', { name }))
      onBack()
    } catch (e) {
      toast(said(e, L('ui.personGuide.couldntAsk')))
      setAsking(false)
    }
  }
  const retry = <button type="button" className="cq-btn is-ink" autoFocus onClick={open}>{lost ? L('ui.personGuide.reopen') : L('ui.personGuide.tryAgain')}</button>
  const passing = (
    <div className="bd cq-bd">
      <PersonActions t={t} guided onGone={onBack} />
    </div>
  )

  let screen: ReactNode
  if (lost) screen = <div className="cq-guide-state" role="alert"><p>{L('ui.personGuide.pageClosed')}</p>{retry}</div>
  else if (got?.state === 'busy') screen = <div className="cq-guide-state" role="alert"><p>{L('ui.personGuide.busy', { name })}</p>{retry}{passing}</div>
  else if (got?.state === 'not_allowed') screen = <div className="cq-guide-state" role="alert"><p>{L('ui.personGuide.notAllowed')}</p>{passing}</div>
  else if ((got && !browser) || (late && !frame))
    screen = (
      <div className="cq-guide-state" role="alert">
        <p>{got?.state === 'failed' ? got.reason : L('ui.personGuide.couldntOpen')}</p>
        {retry}
        {waits && <button type="button" className="cq-btn" disabled={asking} onClick={() => void askAgain()}>{L('ui.personGuide.askToOpen', { name })}</button>}
        {passing}
      </div>
    )
  else if (!browser || !frame)
    screen = (
      <div className="cq-guide-state" role="status">
        <span className="spinner" />
        <p>{L('ui.personGuide.openingLabel', { label: g.label })}</p>
      </div>
    )
  else
    screen = (
      <>
        <UrlBar url={view?.url ?? g.url ?? ''} />
        {windowless() ? (
          <>
            <div ref={pane} className={`cq-guide-pane${wide ? ' is-wide' : ''}`}><DrivenScreen bare wide={wide} agentId={browser.agentId} whose={browser.whose} frame={frame} title={view?.title || g.label} onEscape={() => document.getElementById(FINISH_ID)?.focus()} /></div>
            {narrow && <button type="button" className="cq-btn" aria-pressed={wide} onClick={() => setWide(!wide)}>{wide ? L('ui.personGuide.shrink') : L('ui.personGuide.enlarge')}</button>}
            {matchMedia('(pointer: coarse)').matches && <TouchKeys agentId={browser.agentId} whose={browser.whose} />}
          </>
        ) : (
          <>
            <div className="screen"><img className="screen__frame" src={frame} alt={view?.title || g.label} draggable={false} /></div>
            <p className="cq-guide-hint">{L('ui.personGuide.inItsWindow')}</p>
          </>
        )}
      </>
    )

  return (
    <div className="cq-guide">
      <div className="cq-guide-side">
        <button type="button" className="cq-link" autoFocus onClick={onBack}>{L('ui.personGuide.back')}</button>
        <details className="cq-guide-fold" open>
          <summary>{L('ui.personGuide.steps', { n: g.steps.length })}</summary>
          <GuideSteps steps={g.steps} />
        </details>
      </div>
      <div className="cq-guide-screen">{screen}</div>
      <div className="cq-guide-foot">
        {/* Opened once, it can always be finished: the site may close its page after the last step. */}
        {(live || openedGuides.has(t.id)) && (
          <GuideFinish
            t={t}
            id={FINISH_ID}
            primary={live}
            onStart={() => (finishing.current = true)}
            onDone={() => ((held.current = false), forgetHeld(), onDone())}
            onFail={() => {
              finishing.current = false
              if (!mounted.current) void leave()
            }}
          />
        )}
      </div>
    </div>
  )
}
