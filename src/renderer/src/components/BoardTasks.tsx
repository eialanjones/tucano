// The board's own tasks, apart from the agents' work: what an agent suggested, what I do myself, what a
// routine works on until it's done, and what's done. Board.tsx places them in the columns and moves them;
// the cards, the suggestion strip and the task panel live here.
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import { MAX_TASK_NOTES, MAX_TASK_TITLE, type Routine, type Schedule, type Task, type TaskInput } from '../../../shared/types'
import { liveStep, taskKind, type BoardTask, type TaskKind } from '../board'
import { call } from '../rpc'
import { loadTasks, navigate, openThread, toast, useStore, type Agent, type Conversation } from '../store'
import { firstLine, nextOf, nextWords, routineWords } from './routines-view'
import { ago, AgentAvatar, MeAvatar } from './ui'
import { EpicFields } from './epics/EpicFields'
import { ClockLine, WorkActions, WorkStatus } from './epics/WorkStatus'
import { onClock, stuckWait } from '../../../shared/board-work'

type Save = (t: TaskInput) => Promise<Task | undefined>

// A call to the core that disables its button while it runs and says why when it fails.
function usePending(): [boolean, (job: () => Promise<unknown>, failed: string) => Promise<boolean>] {
  const [busy, setBusy] = useState(false)
  const go = async (job: () => Promise<unknown>, failed: string): Promise<boolean> => {
    setBusy(true)
    try {
      await job()
      return true
    } catch (e) {
      toast(e instanceof Error ? e.message : failed)
      // The call may fail because the task is already gone on the server: reload, so the board stops showing it.
      void loadTasks()
      return false
    } finally {
      setBusy(false)
    }
  }
  return [busy, go]
}

export const Face = ({ agent, size = 22, busy }: { agent: Agent | undefined; size?: number; busy?: boolean }): ReactNode => (agent ? <span className="bd-av"><AgentAvatar agent={agent} size={size} busy={busy} /></span> : <span className={`bd-none ${size > 24 ? 'md' : ''}`} />)
const MeFace = ({ size = 22 }: { size?: number }): ReactNode => {
  const initials = useStore((s) => s.me.initials)
  return <span className="bd-av"><MeAvatar initials={initials} size={size} /></span>
}
export const Check = (): ReactNode => <svg className="bd-ck" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" /><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
const Repeat = (): ReactNode => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7V6a2 2 0 0 1 2-2h7m0 0L10 2m2 2l-2 2M13 9v1a2 2 0 0 1-2 2H4m0 0l2 2m-2-2l2-2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
const clock = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })

// Enter or Space on the card itself opens it (the cards are focusable, not buttons, so a button inside keeps its own).
const openOnKey = (onOpen: () => void) => (e: ReactKeyboardEvent): void => {
  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault()
    onOpen()
  }
}
const stop = (e: ReactMouseEvent): void => e.stopPropagation()

const repeatTask = async (id: string, schedule: Schedule | null): Promise<void> => void (await call('repeatTask', { id, schedule }))

// ---------- what agents suggest ----------

function Suggestion({ t, agent }: { t: Task; agent: Agent | undefined }): ReactNode {
  const [busy, go] = usePending()
  const name = agent?.name ?? L('ui.boardTasks.agent')
  return (
    <div className="bd-sug">
      <div className="t">
        <span className="tag">{L('ui.boardTasks.suggestedByName', { name })}</span>
        <div className="ti">{t.title}</div>
        {t.fromRoutine && <small>{L('ui.boardTasks.cameFromTheRoutineFromroutine', { fromRoutine: t.fromRoutine })}</small>}
      </div>
      <button className="bd-btn ink sm" disabled={busy} aria-label={L('ui.boardTasks.acceptTitle', { title: t.title })} onClick={() => void go(async () => { await call('acceptTask', { id: t.id }); toast(L('ui.boardTasks.addedToToDo')) }, L('ui.boardTasks.iCouldntAcceptTheSuggestion'))}>{L('ui.boardTasks.accept')}</button>
      <button className="bd-btn quiet sm" disabled={busy} aria-label={L('ui.boardTasks.dismissTitle', { title: t.title })} onClick={() => void go(() => call('removeTask', { id: t.id }), L('ui.boardTasks.iCouldntDismissTheSuggestion'))}>{L('ui.boardTasks.dismiss')}</button>
    </div>
  )
}

export function Suggestions({ list, agents }: { list: Task[]; agents: Map<string, Agent> }): ReactNode {
  const [all, setAll] = useState(false)
  if (!list.length) return null
  const rest = list.length - 3
  return (
    <section className="bd-sugs" aria-label={L('ui.boardTasks.suggestionsFromYourAgents')}>
      {(all ? list : list.slice(0, 3)).map((t) => <Suggestion key={t.id} t={t} agent={t.suggestedBy ? agents.get(t.suggestedBy) : undefined} />)}
      {rest > 0 && <button className="bd-btn quiet sm bd-sugs-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? L('ui.boardTasks.showFewer') : L('ui.boardTasks.restMore', { rest })}</button>}
    </section>
  )
}

// ---------- the cards ----------

interface CardProps {
  t: Task
  focus: boolean
  onOpen: () => void
}

// Something I do myself, in "Fazendo": one button to say it's done, and it can be dragged to "Feito".
export function OwnCard({ t, focus, onOpen, onDown, save }: CardProps & { onDown: (e: ReactPointerEvent) => void; save: Save }): ReactNode {
  const [busy, go] = usePending()
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card task ${focus ? 'focus' : ''}`} onPointerDown={onDown} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L('ui.boardTasks.titleYoureDoingIt', { title: t.title })}>
      <div className="bd-c-top"><MeFace /><span className="nm">{L('ui.boardTasks.you')}</span><span className="time">{ago(t.createdAt)}</span></div>
      <div className="bd-c-title">{t.title}</div>
      {t.dueAt && <div className="bd-c-foot"><span>{L('ui.boardTasks.by')} {new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</span></div>}
      <div className="bd-acts" onClick={stop}>
        <button className="bd-btn soft sm" disabled={busy} aria-label={L('ui.boardTasks.markTitleDone', { title: t.title })} onClick={() => void go(async () => void (await save({ id: t.id, title: t.title, state: 'done' })), L('ui.boardTasks.iCouldntFinishIt'))}>{L('ui.boardTasks.markDone')}</button>
      </div>
    </div>
  )
}

// What a routine said last time it worked on a task, in a few words.
function lastRun(run: BoardTask | undefined, routine: Routine | undefined): { text: string; tone: '' | 'bad' | 'live' | 'wait' } {
  // The routine is not in the store (hidden or gone): its runs can't be told apart from another routine's.
  if (!routine) return { text: L('ui.boardTasks.routineUnavailable'), tone: '' }
  if (!run) return { text: routine.lastAt ? L('ui.boardTasks.ranAgo', { ago: ago(routine.lastAt) }) : L('ui.boardTasks.itHasntRunYet'), tone: '' }
  if (run.column === 'doing') return { text: liveStep(run) ?? L('ui.boardTasks.working'), tone: 'live' }
  if (run.column === 'you') return { text: L('ui.boardTasks.waitingForYou'), tone: 'wait' }
  if (run.column === 'stuck') return { text: L('ui.boardTasks.lastTimeItFailed'), tone: 'bad' }
  // A finished run says how long ago it was, then what it said.
  const ran = run.endedAt ? L('ui.boardTasks.ranAgo', { ago: ago(run.endedAt) }) : L('ui.boardTasks.ranAndFinished')
  const said = firstLine(run.last?.text ?? '')
  return { text: said ? `${ran} · ${said}` : ran, tone: '' }
}
const RunLine = ({ run, routine }: { run: BoardTask | undefined; routine: Routine | undefined }): ReactNode => {
  const { text, tone } = lastRun(run, routine)
  return <div className={`bd-st ${tone}`}>{tone === 'live' && <span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>}<span>{text}</span></div>
}

// A task a routine works on until it's done: it stays in "Fazendo" between runs.
export function StandingCard({ t, routine, run, agent, now, focus, onOpen }: CardProps & { routine: Routine | undefined; run: BoardTask | undefined; agent: Agent | undefined; now: number }): ReactNode {
  const live = run?.column === 'doing'
  const next = routine ? nextOf(routine, now) : undefined
  const when = routine ? routineWords(routine) : L('ui.boardTasks.routineUnavailable2')
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card standing ${live ? 'live' : ''} ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L('ui.boardTasks.titleAgentWhen', { title: t.title, name: agent?.name, hasName: agent?.name != null, when })}>
      <div className="bd-c-top"><Face agent={agent} busy={live} /><span className="nm">{agent?.name ?? L('ui.boardTasks.agent2')}</span></div>
      <div className="bd-c-title">{t.title}</div>
      <RunLine run={run} routine={routine} />
      {routine && <div className="bd-rt"><Repeat /><span className="when">{when}</span><span className="next">{next ? nextWords(next, now) : L('ui.boardTasks.routinePaused')}</span></div>}
    </div>
  )
}

// Done today: small, with what the agent said when it finished, if it said anything.
export function DoneTaskCard({ t, focus, onOpen }: CardProps): ReactNode {
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card done ${focus ? 'focus' : ''}`} onClick={onOpen} onKeyDown={openOnKey(onOpen)} aria-label={L('ui.boardTasks.titleDone', { title: t.title })}>
      <div className="bd-done-row"><Check /><div className="bd-c-title">{t.title}</div>{!!t.doneAt && <span className="time">{clock(t.doneAt)}</span>}</div>
      {t.result && <div className="bd-res"><span>{t.result}</span></div>}
    </div>
  )
}

// ---------- repeat until it's done ----------

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const WEEKDAYS = [1, 2, 3, 4, 5]
const sameDays = (a: number[], b: number[]): boolean => a.length === b.length && b.every((d) => a.includes(d))

// When the agent works on it: every day or Monday to Friday, at one time. A schedule that was made elsewhere
// (other days) shows no choice picked and keeps its days until one is chosen.
// A schedule made in Rotinas with more than days and one time (several times, once, a date, a day of the
// month) would come back flattened to days and one time, so it is only shown there, in words.
function WhenBox({ from, action, busy, onSubmit }: { from?: Schedule; action: string; busy: boolean; onSubmit: (s: Schedule) => void }): ReactNode {
  const [days, setDays] = useState(from?.days ?? WEEKDAYS)
  const [time, setTime] = useState(from?.time ?? '09:00')
  if (from && (from.times || from.once || from.date || from.monthDay)) {
    return (
      <>
        <span>{routineWords({ schedule: from })}</span>
        <small className="bd-rep-hint">{L('ui.boardTasks.thisScheduleWasMadeInRoutines')}</small>
      </>
    )
  }
  return (
    <div className="bd-rep">
      <span className="bd-pick" role="group" aria-label={L('ui.boardTasks.onWhichDays')}>
        <button type="button" aria-pressed={sameDays(days, EVERY_DAY)} onClick={() => setDays(EVERY_DAY)}>{L('ui.boardTasks.everyDay')}</button>
        <button type="button" aria-pressed={sameDays(days, WEEKDAYS)} onClick={() => setDays(WEEKDAYS)}>{L('ui.boardTasks.monToFri')}</button>
      </span>
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={L('ui.boardTasks.time')} />
      <button type="button" className="bd-btn soft sm" disabled={busy || !time} onClick={() => onSubmit({ days, time })}>{action}</button>
    </div>
  )
}

// ---------- a task, open at the side ----------

const PILL: Record<TaskKind, () => [string, string]> = {
  suggestion: () => ['todo', L('ui.boardTasks.suggested')],
  todo: () => ['todo', L('ui.boardTasks.toDo')],
  own: () => ['doing', L('ui.boardTasks.doing')],
  repeated: () => ['doing', L('ui.boardTasks.doing')],
  done: () => ['done', L('ui.boardTasks.done')],
  working: () => ['doing', L('ui.boardTasks.doing')],
  review: () => ['doing', L('ui.boardTasks.inReview')]
}

interface PanelProps {
  t: Task
  team: Agent[]
  conversations: Conversation[]
  routine: Routine | undefined
  run: BoardTask | undefined
  now: number
  onClose: () => void
  save: Save
  onStart: (t: Task) => Promise<void>
  onRemove: (t: Task) => void
  onDecide?: () => void // a quiet way to decide a delivery before the reviewing agent answers
  // The open tasks that wait for this one, and the open task this one waits for.
  waiting: Task[]
  blocker?: Task
}

export function TaskPanel({ t, team, conversations, routine, run, now, onClose, save, onStart, onRemove, onDecide, waiting, blocker }: PanelProps): ReactNode {
  const [title, setTitle] = useState(t.title)
  const [notes, setNotes] = useState(t.notes ?? '')
  const [busy, go] = usePending()
  const [asking, setAsking] = useState(false)
  // Deleting a task others wait for asks once, inline in the foot; Esc on the question means "keep", and must not also close the panel.
  const askFirst = waiting.length > 0 && t.state !== 'done'
  let askText: string
  if (waiting.length === 1) {
    const waiter = waiting[0]!.title
    if (blocker) askText = L('ui.boardTasks.waiterWaitsForThisTaskIf', { waiter, title: blocker.title })
    else askText = L('ui.boardTasks.waiterWaitsForThisTaskIf2', { waiter })
  } else {
    if (blocker) askText = L('ui.boardTasks.waitingcountTasksWaitFor', { waitingCount: waiting.length, title: blocker.title })
    else askText = L('ui.boardTasks.waitingcountTasksWaitFor2', { waitingCount: waiting.length })
  }
  useEffect(() => {
    if (!asking) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setAsking(false)
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [asking])
  const kind = taskKind(t)
  const clocked = onClock(t, now)
  const [pill, pillText] = clocked ? (['todo', L('ui.boardTasks.onTheClock')] as [string, string]) : PILL[kind]()
  const a = t.agentId ? team.find((x) => x.id === t.agentId) : undefined
  const mine = kind === 'own' || kind === 'done' || (kind === 'todo' && !a)
  // An epic's task that an agent works on or reviews says where it stands, in plain words, under the title.
  const reviewer = t.reviewerAgentId ? team.find((x) => x.id === t.reviewerAgentId) : undefined
  const agentsById = new Map(team.map((x) => [x.id, x]))
  const epicLine = kind === 'working' ? L('ui.boardTasks.inProgressWithTheAgent', { name: a?.name, hasName: a?.name != null })
    : !t.epicId ? undefined
    : kind === 'review' ? (t.reviewStage === 'person' ? L('ui.boardTasks.waitingForYourOk') : L('ui.boardTasks.reviewerIsReviewingTheDelivery', { name: reviewer?.name, hasName: reviewer?.name != null }))
    : undefined
  const places = conversations.filter((c) => c.kind === 'channel' && (!t.agentId || c.members.includes(t.agentId)))
  const due = t.dueAt ? new Date(t.dueAt) : undefined
  const dueValue = due ? `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}` : ''
  const name = title.trim() || t.title
  const words = async (): Promise<Task | undefined> => {
    const tt = title.trim()
    if (!tt) return t
    if (tt === t.title && notes === (t.notes ?? '')) return t
    return save({ id: t.id, title: tt, notes })
  }
  // Pending edits go with the action, so nothing typed is lost when the panel changes with it.
  const withEdits = (job: () => Promise<unknown>, failed: string): void => void go(async () => (await words()) && (await job()), failed)
  const turnOn = (s: Schedule): void => withEdits(async () => { await repeatTask(t.id, s); toast(L('ui.boardTasks.routineOnTheAgentWorksOn')) }, L('ui.boardTasks.iCouldntTurnTheRoutineOn'))
  const resave = (s: Schedule): void => void go(async () => { await repeatTask(t.id, s); toast(L('ui.boardTasks.timeSaved')) }, L('ui.boardTasks.iCouldntSaveTheTime'))
  const stopRepeat = (): void => void go(async () => { await repeatTask(t.id, null); toast(L('ui.boardTasks.stoppedRepeatingTheTaskIs')) }, L('ui.boardTasks.iCouldntStopRepeating'))
  const finish = (): void => void go(async () => {
    if (!(await save({ id: t.id, title: name, notes, state: 'done' }))) return
    // Finishing a repeated task ends its routine (the server does it), so say so.
    if (kind === 'repeated') toast(L('ui.boardTasks.taskDoneItsRoutineWasEnded'))
    onClose()
  }, L('ui.boardTasks.iCouldntFinishIt'))
  const reopen = (): void => void go(async () => void (await save({ id: t.id, title: name, notes, state: 'todo' })), L('ui.boardTasks.iCouldntReopenIt'))
  const talk = (): void => {
    if (!routine) return
    navigate({ kind: 'conversation', id: routine.conversationId, message: run?.threadId ?? run?.requestId ?? run?.last?.id })
    if (run?.threadId) openThread(run.threadId)
  }
  return (
    <aside className="bd-side" role="dialog" aria-label={t.title}>
      <div className="bd-side-body">
        <div className="bd-side-top">
          {kind === 'own' || (kind === 'done' && !a) ? <MeFace size={44} /> : <Face agent={a} size={44} />}
          <div><b>{kind === 'own' || (kind === 'done' && !a) ? L('ui.boardTasks.you') : (a?.name ?? L('ui.boardTasks.noAgent'))}</b><small>{kind === 'own' ? L('ui.boardTasks.youreDoingIt') : (a?.role ?? (kind === 'todo' ? L('ui.boardTasks.pickWhoDoesIt') : ''))}</small></div>
          <span className="bd-grow" />
          <span className={`bd-pill ${pill}`}>{pillText}</span>
          <button className="bd-icon-btn" onClick={() => void words().then(onClose)} aria-label={L('ui.boardTasks.close')}>✕</button>
        </div>
        <div className="bd-form">
          <input className="title-in" value={title} maxLength={MAX_TASK_TITLE} onChange={(e) => setTitle(e.target.value)} onBlur={() => void words()} aria-label={L('ui.boardTasks.title')} />
          {epicLine && <div className="ep-status">{epicLine}</div>}
          {kind === 'working' && (t.startedBy || stuckWait(t)) && (
            <>
              <WorkStatus t={t} agents={agentsById} now={now} />
              {!stuckWait(t) && <WorkActions t={t} agents={agentsById} epic={!!t.epicId} />}
            </>
          )}
          {kind === 'todo' && clocked && <ClockLine t={t} now={now} todo />}
          {kind === 'repeated' && <RunLine run={run} routine={routine} />}
          {(t.createdBy || t.acceptedFrom) && <div className="bd-made">{t.createdBy ? L('ui.boardTasks.createdByAnAgent', { name: team.find((x) => x.id === t.createdBy)?.name, hasName: team.find((x) => x.id === t.createdBy)?.name != null }) : L('ui.boardTasks.suggestedByAnAgent', { name: team.find((x) => x.id === t.acceptedFrom)?.name, hasName: team.find((x) => x.id === t.acceptedFrom)?.name != null })}{t.fromRoutine ? L('ui.boardTasks.routineFromroutine', { fromRoutine: t.fromRoutine }) : ''}</div>}
          <label>
            {mine ? L('ui.boardTasks.notes') : L('ui.boardTasks.detailsForTheAgent')}
            <textarea value={notes} maxLength={MAX_TASK_NOTES} onChange={(e) => setNotes(e.target.value)} onBlur={() => void words()} placeholder={mine ? L('ui.boardTasks.whatYouWantToRememberAbout') : L('ui.boardTasks.whatItNeedsToKnowContext')} />
          </label>
          {(kind === 'todo' || kind === 'own') && (
            <>
              <label>
                {L('ui.boardTasks.whoDoesIt')}
                <span className="bd-pick">
                  {/* an agent for a task of my own hands it back to the list, ready to start */}
                  {team.map((x) => (
                    <button key={x.id} type="button" aria-pressed={t.agentId === x.id} onClick={() => void save({ id: t.id, title: name, agentId: x.id, ...(kind === 'own' ? { state: 'todo' as const } : {}), ...(t.conversationId && !conversations.find((c) => c.id === t.conversationId)?.members.includes(x.id) ? { conversationId: '' } : {}) })}>
                      <AgentAvatar agent={x} size={22} />{x.name}
                    </button>
                  ))}
                </span>
              </label>
              <div className="bd-row2">
                <label>
                  {L('ui.boardTasks.where')}
                  <select value={t.conversationId ?? ''} onChange={(e) => void save({ id: t.id, title: name, conversationId: e.target.value })}>
                    <option value="">{a ? L('ui.boardTasks.dmWithName', { name: a.name }) : 'DM'}</option>
                    {places.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                  </select>
                </label>
                <label>
                  {L('ui.boardTasks.due')}
                  <input type="date" value={dueValue} onChange={(e) => {
                    const [y, m, d] = e.target.value.split('-').map(Number)
                    void save({ id: t.id, title: name, dueAt: y && m && d ? new Date(y, m - 1, d, 12).getTime() : 0 })
                  }} />
                </label>
              </div>
            </>
          )}
          {kind === 'todo' && <EpicFields t={t} name={name} save={save} />}
          {/* A task already in "doing" whose blocker was reopened can't be finished: say why, and let the person drop the wait. */}
          {kind === 'own' && blocker && (
            <div className="ep-lock">
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
              <span>{L('ui.boardTasks.waitsForTitleToBeAccepted', { title: blocker.title })}</span>
              <button className="bd-btn quiet sm" disabled={busy} onClick={() => void go(async () => void (await save({ id: t.id, title: name, blockedBy: null })), L('ui.boardTasks.iCouldntFreeIt'))}>{L('ui.boardTasks.stopWaiting')}</button>
            </div>
          )}
          {kind === 'todo' && a && (
            <div className="bd-rep-box">
              <span className="bd-rep-h">{L('ui.boardTasks.repeatUntilItsDone')}</span>
              <WhenBox action={L('ui.boardTasks.turnOnRoutine')} busy={busy} onSubmit={turnOn} />
              <small className="bd-rep-hint">{L('ui.boardTasks.nameWorksOnItAtThatTimeUntil', { name: a.name })}</small>
            </div>
          )}
          {kind === 'repeated' && routine && (
            <div className="bd-rep-box">
              <span className="bd-rep-h">{L('ui.boardTasks.repeatUntilItsDone')}</span>
              <WhenBox from={routine.schedule} action={L('ui.boardTasks.saveTime')} busy={busy} onSubmit={resave} />
              <small className="bd-rep-hint">{L('ui.boardTasks.failuresAndEveryTimeItRan')}</small>
            </div>
          )}
        </div>
        {kind === 'done' && t.result && (
          <>
            <div className="bd-sec">{L('ui.boardTasks.result')}</div>
            <div className="bd-reply"><p>{t.result}</p></div>
          </>
        )}
      </div>
      <div className="bd-side-foot">
        {asking && askFirst ? (
          <>
            <span className="rv-foot-note" role="alert">{askText}</span>
            <button className="bd-btn ink" autoFocus disabled={busy} onClick={() => setAsking(false)}>{L('ui.boardTasks.keep')}</button>
            <button className="bd-btn quiet danger" disabled={busy} onClick={() => onRemove(t)}>{L('ui.boardTasks.deleteAnyway')}</button>
          </>
        ) : (
          <>
            <span className="cost">{kind === 'done' && t.doneAt ? L('ui.boardTasks.doneAgo', { ago: ago(t.doneAt) }) : L('ui.boardTasks.createdAgo', { ago: ago(t.createdAt) })}</span>
            <button className="bd-btn quiet danger" disabled={busy} onClick={() => (askFirst ? setAsking(true) : onRemove(t))}>{L('ui.boardTasks.delete')}</button>
            {kind === 'review' && t.reviewStage === 'agent' && onDecide && <button className="bd-btn quiet" onClick={onDecide}>{L('ui.boardTasks.decideItMyself')}</button>}
            {kind === 'repeated' && <button className="bd-btn quiet" disabled={busy} onClick={stopRepeat}>{L('ui.boardTasks.stopRepeating')}</button>}
            {kind === 'repeated' && routine && <button className="bd-btn soft" onClick={talk}>{L('ui.boardTasks.openTheConversation')}</button>}
            {(kind === 'own' || kind === 'repeated') && <button className="bd-btn ink" disabled={busy} onClick={finish}>{L('ui.boardTasks.markDone')}</button>}
            {kind === 'done' && <button className="bd-btn ink" disabled={busy} onClick={reopen}>{L('ui.boardTasks.reopen')}</button>}
            {kind === 'todo' && <button className="bd-btn ink" disabled={busy} onClick={() => void go(async () => { const x = await words(); if (x) await onStart(x) }, L('ui.boardTasks.iCouldntStartIt'))}>{L('ui.boardTasks.start')}</button>}
          </>
        )}
      </div>
    </aside>
  )
}
