// The board's rhythm: the pace control in the team strip and the queue under it (who works on what, what each gets
// next). The core's dispatcher (src/core/dispatch.ts) does the handing out; this only shows it and sets the pace.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { DispatchAgent, DispatchState, Rhythm, Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { toast, updateSettings, useStore, type Agent } from '../../store'
import { useOpenWork } from './WorkStatus'
import { AgentAvatar } from '../ui'

const NO_TASKS: Task[] = []
const ADMIN_ONLY = (): string => L('ui.epics.boardRhythm.onlyAdminsChangeTheRhythm')
const SAY: Record<Rhythm, () => [string, string]> = {
  stop: () => [L('ui.epics.boardRhythm.stopped'), L('ui.epics.boardRhythm.noOneGetsANewTaskWhoever')],
  normal: () => [L('ui.epics.boardRhythm.normal'), L('ui.epics.boardRhythm.whoeverFinishesGetsTheNext')],
  fast: () => [L('ui.epics.boardRhythm.fast'), L('ui.epics.boardRhythm.whoeverFinishesGetsTheNext2')]
}

export interface Dispatch {
  state: DispatchState | null
  error: boolean
  loaded: boolean
  reload: () => void
  rhythm: Rhythm | null | undefined // the pace shown: the pick still saving, else the saved one
  setPick: (update: (cur: Rhythm | null) => Rhythm | null) => void
}

// The dispatcher's state: read on mount, when tasks or settings change (debounced) and every 30 s. The last good
// value stays while a refresh is under way. Off (enabled false) on an epic's page or with no team: nothing is read.
// The pace pick is held here too, so the buttons and the sentence under them show the same value.
export function useDispatch(enabled: boolean): Dispatch {
  const tasks = useStore((s) => s.tasks)
  const settings = useStore((s) => s.settings)
  const saved = useStore((s) => s.settings.rhythm)
  const [state, setState] = useState<DispatchState | null>(null)
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [pick, setPick] = useState<Rhythm | null>(null) // optimistic, until the settings catch up
  const alive = useRef(true)
  const seq = useRef(0) // an older response must not overwrite a newer one
  const reload = useCallback((): void => {
    if (!enabled) return
    const n = ++seq.current
    call('dispatchState').then((s) => { if (alive.current && n === seq.current) { setState(s); setError(false); setLoaded(true) } }, () => { if (alive.current && n === seq.current) { setError(true); setLoaded(true) } })
  }, [enabled])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { setPick(null) }, [saved])
  useEffect(() => {
    if (!enabled) return
    const t = setTimeout(reload, 400)
    return () => clearTimeout(t)
  }, [tasks, settings, reload, enabled])
  useEffect(() => {
    if (!enabled) return
    const i = setInterval(reload, 30_000)
    return () => clearInterval(i)
  }, [reload, enabled])
  return { state, error, loaded, reload, rhythm: pick ?? saved, setPick: (update) => setPick(update) }
}

// "· 38 na fila", after the "livres" text of the strip.
export function QueuedCount({ dispatch }: { dispatch: Dispatch }): ReactNode {
  const rhythm = useStore((s) => s.settings.rhythm)
  if (!rhythm || !dispatch.state) return null
  return <span className="free">· {L('ui.epics.boardRhythm.queuedQueued', { queued: dispatch.state.queued })}</span>
}

// "Ritmo" plus the three paces, and the button that opens the queue.
export function RhythmControl({ admin, open, onToggle, dispatch }: { admin: boolean; open: boolean; onToggle: () => void; dispatch: Dispatch }): ReactNode {
  const shown = dispatch.rhythm
  const pick = (next: Rhythm): void => {
    if (!admin || next === shown) return
    dispatch.setPick(() => next) // optimistic
    void call('updateSettings', { patch: { rhythm: next } }).catch(() => {
      dispatch.setPick((cur) => (cur === next ? null : cur))
      toast(L('ui.epics.boardRhythm.iCouldntChangeTheRhythmTry'))
    })
  }
  const paces: [Rhythm, string][] = [['stop', L('ui.epics.boardRhythm.stopped2')], ['normal', 'Normal'], ['fast', L('ui.epics.boardRhythm.fast2')]]
  return (
    <>
      <span className="bd-rh" title={admin ? undefined : ADMIN_ONLY()}>
        <span className="bd-rh-lbl">{L('ui.epics.boardRhythm.rhythm')}</span>
        <span className="bd-seg" role="group" aria-label={L('ui.epics.boardRhythm.teamsRhythm')}>
          {paces.map(([id, label]) => <button key={id} type="button" className={id} aria-pressed={shown === id} disabled={!admin} onClick={() => pick(id)}>{label}</button>)}
        </span>
      </span>
      <button className="bd-now-toggle" aria-expanded={open} onClick={onToggle}>{open ? L('ui.epics.boardRhythm.hideTheQueue') : L('ui.epics.boardRhythm.seeTheQueue')} ›</button>
    </>
  )
}

export const minutes = (at: number): string => {
  const m = Math.max(1, Math.ceil((at - Date.now()) / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}

function StuckActions({ a, task }: { a: DispatchAgent; task: Task | undefined }): ReactNode {
  const [busy, setBusy] = useState(false)
  const openWork = useOpenWork(task ?? ({ id: '' } as Task))
  const retry = async (): Promise<void> => {
    setBusy(true)
    try {
      await call('retryDispatch', { agentId: a.agentId })
      toast(L('ui.epics.boardRhythm.askedAgain'))
    } catch {
      toast(L('ui.epics.boardRhythm.iCouldntAskAgainTryAgain'))
    }
    setBusy(false)
  }
  return (
    <div className="bd-q-act">
      {task && <button className="bd-btn soft sm" onClick={openWork}>{L('ui.epics.boardRhythm.seeTheConversation')}</button>}
      <button className="bd-btn ink sm" disabled={busy} onClick={() => void retry()}>{busy ? L('ui.epics.boardRhythm.asking') : L('ui.epics.boardRhythm.askAgain')}</button>
    </div>
  )
}

function Picker({ team, chosen }: { team: Agent[]; chosen: string[] }): ReactNode {
  const reviewer = useStore((s) => s.settings.rhythmReviewer) ?? null
  const siteId = useStore((s) => s.settings.rhythmSiteReviewer) ?? null
  const checks = team.some((a) => a.id === reviewer)
  const siteOptions = team.filter((a) => (a.id === siteId || !chosen.includes(a.id)) && a.id !== reviewer)
  const site = team.find((a) => a.id === siteId && a.id !== reviewer)
  const toggle = (id: string): void => {
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]
    updateSettings({ rhythmAgents: next })
  }
  return (
    <div className="bd-q-pick">
      <b>{L('ui.epics.boardRhythm.whoGetsTasksFromTheApp')}</b>
      <div className="bd-q-chips">
        {team.map((a) => <button key={a.id} type="button" className="bd-q-chip" aria-pressed={chosen.includes(a.id)} onClick={() => toggle(a.id)}><AgentAvatar agent={a} size={20} />{a.name}</button>)}
      </div>
      <b>{L('ui.epics.boardRhythm.whoChecksTheDeliveries')}</b>
      <div className="bd-q-chips">
        <button type="button" className="bd-q-chip" aria-pressed={reviewer === null || !team.some((a) => a.id === reviewer)} onClick={() => updateSettings({ rhythmReviewer: null })}>{L('ui.epics.boardRhythm.iDo')}</button>
        {team.filter((a) => !chosen.includes(a.id)).map((a) => <button key={a.id} type="button" className="bd-q-chip" aria-pressed={reviewer === a.id} onClick={() => updateSettings({ rhythmReviewer: a.id, ...(a.id === siteId ? { rhythmSiteReviewer: null } : {}) })}><AgentAvatar agent={a} size={20} />{a.name}</button>)}
      </div>
      <p className="bd-q-hint">{reviewer !== null && team.some((a) => a.id === reviewer) ? L('ui.epics.boardRhythm.checkerAcceptsTheDelivery') : L('ui.epics.boardRhythm.everyDeliveryWaitsForYour')}</p>
      {checks && (
        <>
          <b>{L('ui.epics.boardRhythm.whoSharesTheChecking')}</b>
          <div className="bd-q-chips">
            <button type="button" className="bd-q-chip" aria-pressed={!site} onClick={() => updateSettings({ rhythmSiteReviewer: null })}>{L('ui.epics.boardRhythm.noOne')}</button>
            {siteOptions.map((a) => <button key={a.id} type="button" className="bd-q-chip" aria-pressed={site?.id === a.id} onClick={() => updateSettings({ rhythmSiteReviewer: a.id })}><AgentAvatar agent={a} size={20} />{a.name}</button>)}
          </div>
          {site && <p className="bd-q-hint">{L('ui.epics.boardRhythm.siteDeliveriesGoTo', { name: site.name })}</p>}
        </>
      )}
    </div>
  )
}

export function RhythmPanel({ dispatch, team, admin, open, onOpenTask }: { dispatch: Dispatch; team: Agent[]; admin: boolean; open: boolean; onOpenTask: (taskId: string) => void }): ReactNode {
  const { rhythm } = dispatch
  const chosen = useStore((s) => s.settings.rhythmAgents) ?? []
  const tasks = useStore((s) => s.tasks) ?? NO_TASKS
  const [picking, setPicking] = useState(false)
  if (!open) return null
  const { state, error, loaded } = dispatch
  const task = (id: string | undefined): Task | undefined => (id ? tasks.find((t) => t.id === id) : undefined)
  const byId = new Map(team.map((a) => [a.id, a]))
  const visible = state ? state.agents.filter((a) => byId.has(a.agentId)) : []
  const taskLine = (id: string | undefined): ReactNode => {
    const t = task(id)
    return t ? <button type="button" className="bd-q-task" title={t.title} onClick={() => onOpenTask(t.id)}>{t.title}</button> : id ? <span>{L('ui.epics.boardRhythm.task')}</span> : null
  }
  const fromTag = (from: string | undefined): ReactNode => (from && byId.get(from) ? <span className="bd-q-from">{L('ui.epics.boardRhythm.fromNameSQueue', { name: byId.get(from)!.name })}</span> : null)
  const word = (a: DispatchAgent): string => (a.state === 'working' ? L('ui.epics.boardRhythm.working') : a.state === 'waiting' ? L('ui.epics.boardRhythm.waitingForYou') : a.state === 'stuck' ? L('ui.epics.boardRhythm.stuck') : L('ui.epics.boardRhythm.free'))

  let body: ReactNode
  if (!state && !error) {
    body = <div aria-busy="true" role="status" aria-label={L('ui.epics.boardRhythm.readingTheQueue')}><div className="bd-q-skel" /><div className="bd-q-skel" /><div className="bd-q-skel" /></div>
  } else if (!state) {
    body = <div className="bd-q-msg" role="alert">{L('ui.epics.boardRhythm.iCouldntReadTheQueue')}<button className="bd-btn soft sm" onClick={dispatch.reload}>{L('ui.epics.boardRhythm.tryAgain')}</button></div>
  } else if (visible.length === 0) {
    body = admin ? <Picker team={team} chosen={chosen} /> : <div className="bd-q-msg">{L('ui.epics.boardRhythm.noOneWasChosenToGetTasks')}</div>
  } else {
    body = (
      <>
        {visible.map((a) => {
          const who = byId.get(a.agentId)!
          const now = task(a.nowTaskId)
          if (a.state === 'stuck') {
            return (
              <div key={a.agentId} className="bd-q-row stuck">
                <div className="bd-q-who"><AgentAvatar agent={who} size={24} /><div>{who.name}<small>{word(a)}</small></div></div>
                <div className="bd-q-cell now"><i>{L('ui.epics.boardRhythm.whatHappened')}</i><span><span className="bd-q-dot warn" />{L('ui.epics.boardRhythm.appAskedMoreThanOnceAndThe', { hasNow: !!now, title: now ? now.title : undefined })}</span></div>
                <StuckActions a={a} task={now} />
              </div>
            )
          }
          const free = a.state === 'free' && !a.nowTaskId
          return (
            <div key={a.agentId} className="bd-q-row">
              <div className="bd-q-who"><AgentAvatar agent={who} size={24} busy={a.state === 'working'} /><div>{who.name}<small>{word(a)}</small></div></div>
              <div className="bd-q-cell now">
                <i>{L('ui.epics.boardRhythm.doingNow')}</i>
                <span>
                  {free ? (
                    <><span className="bd-q-dot" />{rhythm === 'stop' ? L('ui.epics.boardRhythm.getsNoNewTask') : a.nextAt && a.nextAt > Date.now() ? L('ui.epics.boardRhythm.freeGetsTheNextInMinutes', { minutes: minutes(a.nextAt) }) : L('ui.epics.boardRhythm.free2')}</>
                  ) : (
                    <><span className={`bd-q-dot${a.state === 'working' ? ' live' : ''}`} />{a.nowTaskId ? <>{taskLine(a.nowTaskId)}{fromTag(a.nowFrom)}</> : a.state === 'waiting' ? L('ui.epics.boardRhythm.waitingForYourAnswer') : L('ui.epics.boardRhythm.answeringAChat')}</>
                  )}
                </span>
              </div>
              <div className="bd-q-cell"><i>{L('ui.epics.boardRhythm.next')}</i><span>{a.nextTaskId ? <>{taskLine(a.nextTaskId)}{fromTag(a.nextFrom)}</> : '–'}</span></div>
            </div>
          )
        })}
        {state.queued === 0 && <div className="bd-q-msg">{L('ui.epics.boardRhythm.queueEmptyWhoeverFinishes')}</div>}
        {admin && picking && <Picker team={team} chosen={chosen} />}
        <div className="bd-q-foot">
          <span><b>{state.queued}</b> {L('ui.epics.boardRhythm.queued')}</span>
          <span><b>{state.clocked}</b> {L('ui.epics.boardRhythm.onTheClock')}</span>
          <span><b>{state.waiting}</b> {L('ui.epics.boardRhythm.waitingForAnAnswer')}</span>
          {admin && <button className="bd-now-toggle" aria-expanded={picking} onClick={() => setPicking(!picking)}>{L('ui.epics.boardRhythm.chooseWhoGetsTasks')}</button>}
        </div>
      </>
    )
  }
  const say = rhythm ? SAY[rhythm]() : null
  const held = rhythm && rhythm !== 'stop' ? state?.held : undefined
  return (
    <>
      {say ? <p className="bd-rh-say"><b>{say[0]}</b> {say[1]}</p> : <p className="bd-rh-say">{L('ui.epics.boardRhythm.appIsntHandingOutTasksYet')}</p>}
      {held && <p className="bd-rh-say"><b>{held === 'paused' ? L('ui.epics.boardRhythm.everythingIsPaused') : L('ui.epics.boardRhythm.quietHours')}</b> {held === 'paused' ? L('ui.epics.boardRhythm.noOneGetsATaskWhilePause') : L('ui.epics.boardRhythm.tasksGoOutAgainWhenQuiet')}</p>}
      <div className="bd-q">{body}</div>
    </>
  )
}
