// The board's queue under the team strip: who works on what and what each gets next. The core's dispatcher
// (src/core/dispatch.ts) does the handing out; the pace and the hours are set in the board's header (cards/pace).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { boardNow } from '../../../../shared/board-now'
import { L } from '../../../../shared/lang'
import type { DispatchAgent, DispatchState, Rhythm, Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { toast, useStore, type Agent } from '../../store'
import { useOpenWork } from './WorkStatus'
import { AgentAvatar } from '../ui'

const NO_TASKS: Task[] = []
const SAY: Record<Rhythm, () => [string, string]> = {
  stop: () => [L('ui.epics.boardRhythm.stopped'), L('ui.epics.boardRhythm.noOneGetsANewTaskWhoever')],
  normal: () => [L('ui.epics.boardRhythm.normal'), L('ui.epics.boardRhythm.whoeverFinishesGetsTheNext')],
  fast: () => [L('ui.epics.boardRhythm.fast'), L('ui.epics.boardRhythm.whoeverFinishesGetsTheNext2')]
}
// Why nothing goes out although the pace isn't "stopped".
const HELD: Record<'paused' | 'quiet' | 'off', () => [string, string]> = {
  paused: () => [L('ui.epics.boardRhythm.everythingIsPaused'), L('ui.epics.boardRhythm.noOneGetsATaskWhilePause')],
  quiet: () => [L('ui.epics.boardRhythm.quietHours'), L('ui.epics.boardRhythm.tasksGoOutAgainWhenQuiet')],
  off: () => [L('ui.cards.pace.off'), L('ui.cards.pace.offNote')]
}

export interface Dispatch {
  state: DispatchState | null
  error: boolean
  loaded: boolean
  reload: () => void
}

// The dispatcher's state: read on mount, when tasks or settings change (debounced) and every 30 s. The last good
// value stays while a refresh is under way. Off (enabled false): nothing is read.
export function useDispatch(enabled: boolean): Dispatch {
  const tasks = useStore((s) => s.tasks)
  const settings = useStore((s) => s.settings)
  const [state, setState] = useState<DispatchState | null>(null)
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const alive = useRef(true)
  const seq = useRef(0) // an older response must not overwrite a newer one
  const reload = useCallback((): void => {
    if (!enabled) return
    const n = ++seq.current
    call('dispatchState').then((s) => { if (alive.current && n === seq.current) { setState(s); setError(false); setLoaded(true) } }, () => { if (alive.current && n === seq.current) { setError(true); setLoaded(true) } })
  }, [enabled])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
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
  return { state, error, loaded, reload }
}

// "· 38 na fila", after the "livres" text of the strip.
export function QueuedCount({ dispatch }: { dispatch: Dispatch }): ReactNode {
  const rhythm = useStore((s) => s.settings.rhythm)
  if (!rhythm || !dispatch.state) return null
  return <span className="free">· {L('ui.epics.boardRhythm.queuedQueued', { queued: dispatch.state.queued })}</span>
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

export function RhythmPanel({ dispatch, team, admin, open, onOpenTask, onChoose }: { dispatch: Dispatch; team: Agent[]; admin: boolean; open: boolean; onOpenTask: (taskId: string) => void; onChoose: () => void }): ReactNode {
  const settings = useStore((s) => s.settings)
  const tasks = useStore((s) => s.tasks) ?? NO_TASKS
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

  const rhythm = settings.rhythm
  const { doing } = boardNow(settings, Date.now())
  const held = !rhythm || doing === 'stop' ? undefined : doing === 'off' ? 'off' : state?.held
  const running = !held && (doing === 'normal' || doing === 'fast')
  let body: ReactNode
  if (!state && !error) {
    body = <div aria-busy="true" role="status" aria-label={L('ui.epics.boardRhythm.readingTheQueue')}><div className="bd-q-skel" /><div className="bd-q-skel" /><div className="bd-q-skel" /></div>
  } else if (!state) {
    body = <div className="bd-q-msg" role="alert">{L('ui.epics.boardRhythm.iCouldntReadTheQueue')}<button className="bd-btn soft sm" onClick={dispatch.reload}>{L('ui.epics.boardRhythm.tryAgain')}</button></div>
  } else if (visible.length === 0) {
    body = <div className="bd-q-msg">{L('ui.epics.boardRhythm.noOneWasChosenToGetTasks')}{admin && <button className="bd-btn soft sm" onClick={onChoose}>{L('ui.epics.boardRhythm.chooseWhoGetsTasks')}</button>}</div>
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
                    <><span className="bd-q-dot" />{!running ? L('ui.epics.boardRhythm.getsNoNewTask') : a.nextAt && a.nextAt > Date.now() ? L('ui.epics.boardRhythm.freeGetsTheNextInMinutes', { minutes: minutes(a.nextAt) }) : L('ui.epics.boardRhythm.free2')}</>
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
        <div className="bd-q-foot">
          <span><b>{state.queued}</b> {L('ui.epics.boardRhythm.queued')}</span>
          <span><b>{state.clocked}</b> {L('ui.epics.boardRhythm.onTheClock')}</span>
          <span><b>{state.waiting}</b> {L('ui.epics.boardRhythm.waitingForAnAnswer')}</span>
          {admin && <button className="bd-now-toggle" onClick={onChoose}>{L('ui.epics.boardRhythm.chooseWhoGetsTasks')}</button>}
        </div>
      </>
    )
  }
  const say = doing === 'normal' || doing === 'fast' || doing === 'stop' ? SAY[doing]() : null
  const why = held ? HELD[held]() : null
  return (
    <>
      {!rhythm ? <p className="bd-rh-say">{L('ui.epics.boardRhythm.appIsntHandingOutTasksYet')}</p> : say && <p className="bd-rh-say"><b>{say[0]}</b> {say[1]}</p>}
      {why && <p className="bd-rh-say"><b>{why[0]}</b> {why[1]}</p>}
      <div className="bd-q">{body}</div>
    </>
  )
}
