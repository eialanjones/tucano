// The open subtask: who, due date, priority, where it stands, and every action the task has. What is used less
// sits under "Mais opções".
import { useContext, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { onClock, onTrain, returnedWork, stuckWait } from '../../../../shared/board-work'
import { taskPriority } from '../../../../shared/cards'
import { MAX_TASK_NOTES, MAX_TASK_TITLE, type Task, type TaskInput } from '../../../../shared/types'
import { taskKind } from '../../board'
import { ownClick } from '../../repeat-click'
import { call } from '../../rpc'
import { useThread } from '../../opening-rest'
import { navigate, openThread, stopRun, toast, useStore } from '../../store'
import { WhenBox } from '../BoardTasks'
import { EpicFields } from '../epics/EpicFields'
import { ClockLine, useOpenWork, WorkActions, WorkStatus } from '../epics/WorkStatus'
import { PersonActions } from '../PersonTask'
import { GuideHostContext, isGuided } from './guide'
import { GuideLink } from './PersonGuide'
import { ago } from '../ui'
import { acceptSuggestion, dismissSuggestion, removeTask, run, said, saveTask, setDue, setTaskPriority, setWho, splitOut, start, type CardDocTarget } from './actions'
import { blockerIn, dueWords, reviewWithPerson, standing, type Board, type CardView } from './model'
import { DocChips } from './CardDocs'
import { CqIcon, Face, PriorityMenu } from './ui'
import type { CardsData } from './useCards'

const dateValue = (at: number | undefined): string => {
  if (!at) return ''
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Long text starts short.
export function Clamp({ text, className = '' }: { text: string; className?: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const long = text.length > 170 || text.split('\n').length > 3
  return (
    <>
      <p className={`cq-msg ${long && !open ? 'is-cut' : ''} ${className}`}>{text}</p>
      {long && <button type="button" className="cq-link" onClick={() => setOpen(!open)}>{open ? L('ui.cards.showLess') : L('ui.cards.readAll')}</button>}
    </>
  )
}

export function SubtaskMore({ b, v, t, data, onAddDoc, onOpenDoc, onDecide }: { b: Board; v: CardView; t: Task; data: CardsData; onAddDoc: (to: CardDocTarget) => void; onOpenDoc: (id: string) => void; onDecide: (t: Task) => void }): ReactNode {
  const [title, setTitle] = useState(t.title)
  const [notes, setNotes] = useState(t.notes ?? '')
  const [asking, setAsking] = useState(false)
  const conversations = useStore((s) => s.conversations)
  const routine = useStore((s) => (t.routineId ? s.routines.find((r) => r.id === t.routineId) : undefined))
  const people = useStore((s) => s.people)
  const messages = useStore((s) => s.messages)
  const openWork = useOpenWork(t)
  const host = useContext(GuideHostContext)
  useThread(t.workMessageId)
  // Its agent's reply, while it is running.
  const talking = data.talk.find((c) => !!t.workMessageId && (c.requestId === t.workMessageId || c.id === `m:${t.workMessageId}` || c.replies.some((r) => r.id === t.workMessageId)))
  const running = t.state !== 'done' && talking?.column === 'doing' && talking.state === 'working' ? talking.last : undefined
  const kind = taskKind(t)
  const mine = !v.foreign
  const person = !!t.personId
  const a = t.agentId ? data.agents.get(t.agentId) : undefined
  const blocker = blockerIn(b, t)
  const waiting = t.state === 'done' ? [] : b.all.filter((x) => x.blockedBy === t.id && x.state !== 'done')
  const places = conversations.filter((c) => c.kind === 'channel' && (!t.agentId || c.members.includes(t.agentId)))
  const whoEditable = mine && (kind === 'todo' || kind === 'own' || person)
  const who = t.personId ? `p:${t.personId}` : (t.agentId ?? '')
  const made = t.createdBy ?? t.acceptedFrom
  const madeBy = made ? data.agents.get(made)?.name : undefined
  const deliveryHere = t.state === 'review' && !reviewWithPerson(b, t) ? (t.delivery?.text ?? t.result) : undefined

  // Saves what was typed; nothing to do when it is the same.
  const words = (): void => {
    const next = title.trim()
    if (!next || (next === t.title && notes === (t.notes ?? ''))) return void (next || setTitle(t.title))
    void run(() => saveTask(t, { title: next, notes }), { say: L('ui.cards.saved'), undo: () => saveTask(t, { title: t.title, notes: t.notes ?? '' }) })
  }
  // The fields below save through the same call the old panel used.
  const save = async (task: TaskInput): Promise<Task | undefined> => {
    let out: Task | undefined
    await run(async () => void (out = await call('saveTask', { task })), { fail: L('ui.cards.couldntSave') })
    return out
  }
  const give = (value: string): void => {
    const conversation = t.conversationId && !value.startsWith('p:') && !conversations.find((c) => c.id === t.conversationId)?.members.includes(value)
    setWho(t, value, value.startsWith('p:') ? data.name(value.slice(2)) : value ? data.name(value) : '', conversation ? { conversationId: '' } : {})
  }
  const repeat = (schedule: Parameters<typeof WhenBox>[0]['from'] | null, say: string): void => void run(() => call('repeatTask', { id: t.id, schedule: schedule ?? null }), { say })
  // Where its routine or its work talks about it.
  const talk = (): void => {
    if (!routine) return
    const work = data.talk.find((c) => c.by.kind === 'routine' && c.by.id === routine.id)
    navigate({ kind: 'conversation', id: routine.conversationId, message: work?.threadId ?? work?.requestId ?? work?.last?.id })
    if (work?.threadId) openThread(work.threadId)
  }
  const hasThread = !!t.workMessageId && Object.values(messages).some((l) => l.some((m) => m.id === t.workMessageId))

  return (
    <div className="cq-more-box">
      <div className="cq-props">
        {mine && (
          <label className={`cq-prop ${whoEditable ? '' : 'is-fixed'}`}>
            <Face id={t.personId ?? t.agentId} data={data} size={20} />
            <span>{t.personId === b.you ? L('ui.cards.you') : who ? data.first(t.personId ?? t.agentId!) : kind === 'own' ? L('ui.cards.you') : L('ui.cards.noOwner')}</span>
            {whoEditable && (
              <>
                <CqIcon name="chev" size={13} />
                <select value={who} aria-label={L('ui.cards.whoDoesIt')} onChange={(e) => give(e.target.value)}>
                  <option value="">{L('ui.cards.noOwner')}</option>
                  <optgroup label={L('ui.cards.agents')}>{data.team.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                  <optgroup label={L('ui.cards.people')}>
                    {!!b.you && <option value={`p:${b.you}`}>{L('ui.cards.you')}</option>}
                    {people.filter((p) => p.id !== b.you).map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}
                  </optgroup>
                </select>
              </>
            )}
          </label>
        )}
        {mine && t.state !== 'done' && (
          <label className="cq-prop">
            <CqIcon name="clock" />
            <span>{t.dueAt ? dueWords(t.dueAt, b.now) : L('ui.cards.setDue')}</span>
            <input
              type="date"
              value={dateValue(t.dueAt)}
              aria-label={L('ui.cards.due')}
              onClick={(e) => e.currentTarget.showPicker?.()}
              onChange={(e) => {
                const [y, m, d] = e.target.value.split('-').map(Number)
                setDue(t, y && m && d ? new Date(y, m - 1, d, 12).getTime() : 0)
              }}
            />
          </label>
        )}
        {mine && <PriorityMenu className="is-full" value={taskPriority(t)} title={L('ui.cards.subtaskPriority')} onPick={(p) => setTaskPriority(v, t, p)} />}
      </div>

      {(made || t.fromRoutine) && (
        <p className="cq-fact">
          {t.createdBy ? L('ui.cards.createdByName', { name: madeBy ?? L('ui.cards.anAgent') }) : made ? L('ui.cards.suggestedByName', { name: madeBy ?? L('ui.cards.anAgent') }) : ''}
          {t.fromRoutine ? ` ${L('ui.cards.fromRoutine', { name: t.fromRoutine })}` : ''}
        </p>
      )}
      {returnedWork(t) && t.progress?.text && (
        <div className="cq-last"><b>{L('ui.cards.stoppedHere')}</b><Clamp text={t.progress.text} /></div>
      )}
      {/* A delivery the agent reviews (or is queued for) is read here; the person's own one is in YouBox. */}
      {deliveryHere && <div className="cq-last"><b>{L('ui.cards.delivery')}</b><Clamp text={deliveryHere} /></div>}
      {t.result && t.result !== deliveryHere && <div className="cq-last"><b>{L('ui.cards.result')}</b><Clamp text={t.result} /></div>}

      {/* Where the work stands, with the ways to push it along. */}
      {mine && kind === 'working' && !person && (
        <div className="bd cq-bd">
          {(t.startedBy || stuckWait(t)) && <WorkStatus t={t} agents={data.agents} now={b.now} />}
          {!stuckWait(t) && <WorkActions t={t} agents={data.agents} epic={!!t.epicId} />}
        </div>
      )}
      {mine && kind === 'todo' && onClock(t, b.now) && <div className="bd cq-bd"><ClockLine t={t} now={b.now} todo /></div>}

      {person && t.state !== 'review' && (
        // Waiting for another task: only the ways out (guided), no start or done yet.
        isGuided(t, b.you) && !blocker ? <GuideLink t={t} /> : <div className="bd cq-bd"><PersonActions key={`${t.id}:${kind}`} t={t} guided={!!blocker} /></div>
      )}

      {mine && (
        <div className="cq-fields">
          <label>
            {L('ui.cards.title')}
            <input value={title} maxLength={MAX_TASK_TITLE} onChange={(e) => setTitle(e.target.value)} onBlur={words} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          </label>
          <label>
            {a ? L('ui.cards.detailsForAgent') : L('ui.cards.notes')}
            <textarea rows={2} value={notes} maxLength={MAX_TASK_NOTES} placeholder={a ? L('ui.cards.detailsForAgentHint') : L('ui.cards.notesHint')} onChange={(e) => setNotes(e.target.value)} onBlur={words} />
          </label>
        </div>
      )}
      {v.foreign && t.notes && <Clamp text={t.notes} />}

      {mine && blocker && (
        <div className="cq-lock">
          <CqIcon name="lock" />
          <span>{L('ui.cards.waitsForTitle', { title: blocker.title })}</span>
          <button className="cq-btn is-sm" onClick={() => void run(() => saveTask(t, { blockedBy: null }), { say: L('ui.cards.noLongerWaits'), undo: () => saveTask(t, { blockedBy: blocker.id }) })}>{L('ui.cards.stopWaiting')}</button>
        </div>
      )}

      {mine && <DocChips v={v} t={t} onAdd={() => onAddDoc({ view: v, taskId: t.id })} onOpen={onOpenDoc} />}

      {mine && (kind === 'todo' || kind === 'repeated' || !!t.epicId) && !person && (
        <details className="cq-details">
          <summary>{L('ui.cards.moreOptions')}</summary>
          <div className="cq-fields">
            {kind === 'todo' && (
              <label>
                {L('ui.cards.where')}
                <select value={t.conversationId ?? ''} onChange={(e) => void save({ id: t.id, title: t.title, conversationId: e.target.value })}>
                  <option value="">{a ? L('ui.cards.dmWithName', { name: a.name }) : L('ui.cards.privateConversation')}</option>
                  {places.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                </select>
              </label>
            )}
            <div className="bd cq-bd bd-form">{kind === 'todo' && <EpicFields t={t} name={t.title} save={save} noProject />}</div>
            {kind === 'todo' && a && (
              <div className="bd cq-bd">
                <div className="bd-rep-box">
                  <span className="bd-rep-h">{L('ui.cards.repeatUntilDone')}</span>
                  <WhenBox action={L('ui.cards.turnOnRoutine')} busy={false} onSubmit={(s) => repeat(s, L('ui.cards.routineOn'))} />
                  <small className="bd-rep-hint">{L('ui.cards.nameWorksOnItThen', { name: a.name })}</small>
                </div>
              </div>
            )}
            {kind === 'repeated' && routine && (
              <div className="bd cq-bd">
                <div className="bd-rep-box">
                  <span className="bd-rep-h">{L('ui.cards.repeatUntilDone')}</span>
                  <WhenBox from={routine.schedule} action={L('ui.cards.saveTime')} busy={false} onSubmit={(s) => repeat(s, L('ui.cards.timeSaved'))} />
                </div>
              </div>
            )}
            {kind === 'repeated' && (
              <div className="cq-acts">
                <button className="cq-btn is-sm" onClick={() => repeat(null, L('ui.cards.stoppedRepeating'))}>{L('ui.cards.stopRepeating')}</button>
                {routine && <button className="cq-btn is-sm" onClick={talk}>{L('ui.cards.openConversation')}</button>}
              </div>
            )}
          </div>
        </details>
      )}

      {asking && waiting.length > 0 ? (
        <div className="cq-acts" role="alert">
          <span className="cq-fact">{L('ui.cards.othersWaitForThis', { n: waiting.length, title: waiting[0]!.title })}</span>
          <button className="cq-btn is-sm is-ink" autoFocus onClick={() => setAsking(false)}>{L('ui.cards.keep')}</button>
          <button className="cq-btn is-sm is-danger" onClick={() => void removeTask(b, t)}>{L('ui.cards.deleteAnyway')}</button>
        </div>
      ) : (
        <div className="cq-acts">
          {t.suggestedBy && mine && (
            <>
              <button className="cq-btn is-ink is-sm" onClick={() => acceptSuggestion(t)}>{L('ui.cards.accept')}</button>
              <button className="cq-btn is-sm" onClick={() => dismissSuggestion(t)}>{L('ui.cards.dismiss')}</button>
            </>
          )}
          {mine && !person && !t.suggestedBy && kind === 'todo' && !blocker && (
            <button className="cq-btn is-ink is-sm" onClick={ownClick(() => void start(b, v, t, a?.name ?? '').then((r) => r === 'pick' && toast(L('ui.cards.pickWhoFirst'))))}>
              {returnedWork(t) ? L('ui.cards.continue') : L('ui.cards.startNow')}
            </button>
          )}
          {mine && !person && kind === 'todo' && !t.agentId && !t.suggestedBy && !blocker && (
            <button className="cq-btn is-sm" onClick={() => void run(() => saveTask(t, { state: 'doing' }), { say: L('ui.cards.youStarted'), undo: () => saveTask(t, { state: 'todo' }) })}>{L('ui.cards.illDoIt')}</button>
          )}
          {mine && t.state === 'review' && !reviewWithPerson(b, t) && <button className="cq-btn is-sm" onClick={() => onDecide(t)}>{L('ui.cards.decideMyself')}</button>}
          {mine && onTrain(t) && <button className="cq-btn is-sm" onClick={() => void run(() => call('setTrainWait', { taskId: t.id, on: false }), { say: L('ui.cards.backInDoing'), undo: () => call('setTrainWait', { taskId: t.id, on: true }) })}>{L('ui.cards.stopWaitingTrain')}</button>}
          {mine && !person && standing(b, t) === 'doing' && !!t.workMessageId && !onTrain(t) && (
            <button className="cq-btn is-sm" onClick={() => void call('setTrainWait', { taskId: t.id, on: true }).then(() => toast(L('ui.cards.nowWaitingTrain')), (e: unknown) => toast(said(e, L('ui.cards.couldntDoThat'))))}>{L('ui.cards.waitForTrain')}</button>
          )}
          {mine && t.workMessageId && (hasThread || t.conversationId) && <button className="cq-btn is-sm" onClick={() => (host?.showWork && t.agentId ? host.showWork(t.id) : openWork())}>{L('ui.cards.seeConversation')}</button>}
          {mine && running && <button className="cq-btn is-sm is-danger" onClick={() => stopRun(running.id)}>{L('ui.cards.stop')}</button>}
          <span className="cq-gap" />
          <small className="cq-fact">{t.state === 'done' && t.doneAt ? L('ui.cards.doneAgo', { ago: ago(t.doneAt) }) : L('ui.cards.createdOn', { date: new Date(t.createdAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) })}</small>
          {mine && v.tasks.length > 1 && <button className="cq-btn is-ghost is-sm" onClick={() => void splitOut(v, t)}>{L('ui.cards.makeCard')}</button>}
          {mine && !t.suggestedBy && <button className="cq-btn is-ghost is-sm" onClick={() => setAsking(true)}>{L('ui.cards.delete')}</button>}
        </div>
      )}
      {asking && !waiting.length && (
        <div className="cq-acts" role="alert">
          <span className="cq-fact">{L('ui.cards.deleteAsk')}</span>
          <button className="cq-btn is-sm is-ink" autoFocus onClick={() => setAsking(false)}>{L('ui.cards.keep')}</button>
          <button className="cq-btn is-sm is-danger" onClick={() => void removeTask(b, t)}>{L('ui.cards.delete')}</button>
        </div>
      )}
    </div>
  )
}
