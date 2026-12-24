// A board task that belongs to a person (Task.personId): the buttons on it. The person moves it themself (A fazer,
// Fazendo, Feito), says why they can't, or passes it on; whoever owns the board may take it back, pass it to someone
// else or close it.
import { useMemo, useState, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import { type Task, type TaskInput } from '../../../shared/types'
import { taskKind } from '../board'
import { call } from '../rpc'
import { initials, isTeam, loadTasks, personName, toast, useStore } from '../store'
import { Face } from './BoardTasks'
import { PersonAvatar } from './PersonPicture'

const said = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)

const useName = (id: string): string => {
  const people = useStore((s) => s.people)
  const former = useStore((s) => s.former)
  const me = useStore((s) => s.me)
  const you = useStore((s) => s.you)
  return people.find((p) => p.id === id)?.name ?? personName({ you, people, me, former }, id)
}
const PersonFace = ({ id, size }: { id: string; size: number }): ReactNode => {
  const name = useName(id)
  return <span className="bd-pav"><PersonAvatar id={id} initials={initials(name)} size={size} /></span>
}

// Who asked: the agent that made the task, or the person whose board it is on.
export function useAsker(t: Task): { name: string; face: ReactNode; line: string } {
  const agent = useStore((s) => (t.createdBy ? s.agents.find((a) => a.id === t.createdBy) : undefined))
  const name = useName(t.owner)
  const you = useStore((s) => s.you)
  if (agent) return { name: agent.name, face: <Face agent={agent} size={26} />, line: L('ui.myLane.askedByName', { name: agent.name }) }
  return { name, face: <PersonFace id={t.owner} size={26} />, line: t.owner === you ? L('ui.personTask.madeByYou') : L('ui.myLane.fromName', { name }) }
}

// One call at a time, with its words; the board is read again after it either way.
export function usePersonTask(t: Task): { busy: boolean; run: (go: () => Promise<unknown>, ok: string | undefined, fail: string) => Promise<boolean> } {
  const [busy, setBusy] = useState(false)
  const run = async (go: () => Promise<unknown>, ok: string | undefined, fail: string): Promise<boolean> => {
    setBusy(true)
    try {
      await go()
      if (ok) toast(ok)
      return true
    } catch (e) {
      toast(said(e, fail))
      return false
    } finally {
      await loadTasks()
      setBusy(false)
    }
  }
  return { busy, run }
}

// Moves a task of mine between A fazer and Fazendo (from Feito too: it reopens).
export const moveMine = (t: Task, state: 'todo' | 'doing'): Promise<unknown> => call('myTaskMove', { taskId: t.id, state })

type Mode = 'note' | 'cant' | 'pass' | null

// What can be done with it, one main button at a time: start, then done. `onGone`: it left this person's hands.
// `guided`: the guide has the main buttons (cards/PersonGuide.tsx), so only the ways out show.
export function PersonActions({ t, onGone, guided, children }: { t: Task; onGone?: () => void; guided?: boolean; children?: ReactNode }): ReactNode {
  const { busy, run } = usePersonTask(t)
  const asker = useAsker(t)
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const agents = useStore((s) => s.agents)
  const [mode, setMode] = useState<Mode>(null)
  const [text, setText] = useState('')
  const [target, setTarget] = useState('')
  const waits = useStore((s) => !!t.blockedBy && !!s.tasks?.some((x) => x.id === t.blockedBy && x.state !== 'done'))
  const kind = taskKind(t)
  const mine = t.personId === you
  const owns = t.owner === you
  const others = useMemo(() => people.filter((p) => p.id !== you && p.id !== t.personId && (mine ? p.id !== t.owner : true)), [people, you, t.personId, t.owner, mine])
  const team = useMemo(() => (owns ? agents.filter(isTeam).sort((a, b) => a.name.localeCompare(b.name, locale())) : []), [agents, owns])
  const ask = (m: Mode): void => (setText(''), setTarget(''), setMode(m))
  const save = (task: Partial<TaskInput>): Promise<unknown> => call('saveTask', { task: { id: t.id, title: t.title, ...task } })
  const done = (note?: string): void => void run(() => (mine ? call('myTaskDone', { taskId: t.id, ...(note ? { note } : {}) }) : save({ state: 'done' })), L('ui.personTask.markedDone'), L('ui.myLane.couldntMarkItDoneTryAgain'))
  const pass = (): void => {
    if (busy || !target) return
    const agent = team.find((a) => `a:${a.id}` === target)
    const who = agent?.name ?? people.find((p) => p.id === target)?.name
    const go = (): Promise<unknown> => (agent ? save({ agentId: agent.id, state: 'todo' }) : mine ? call('myTaskPass', { taskId: t.id, personId: target }) : save({ personId: target, state: 'todo' }))
    void run(go, L('ui.myLane.passedToThem', { who, hasWho: who != null }), L('ui.myLane.couldntPassTheTaskTryAgain')).then((ok) => ok && onGone?.())
  }
  // My step that waits for another is not mine to act on yet.
  if (mine && waits) return <>{children}</>
  if (mode === 'pass') {
    return (
      <div className="bd-my-ask">
        <label>{L('ui.myLane.whoDoYouWantToPassItTo')}</label>
        <select className="bd-my-select" autoFocus value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{L('ui.personTask.choose')}</option>
          {others.length > 0 && <optgroup label={L('ui.personTask.people')}>{others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
          {team.length > 0 && <optgroup label={L('ui.personTask.agents')}>{team.map((a) => <option key={a.id} value={`a:${a.id}`}>{a.name}</option>)}</optgroup>}
        </select>
        <div className="bd-my-acts">
          <button className="bd-btn ink" disabled={busy || !target} onClick={pass}>{busy ? L('ui.myLane.passing') : L('ui.myLane.pass')}</button>
          <button className="bd-btn quiet" disabled={busy} onClick={() => ask(null)}>{L('ui.myLane.cancel')}</button>
        </div>
      </div>
    )
  }
  if (mode) {
    const cant = mode === 'cant'
    const send = (): void => {
      if (!cant) return done(text.trim())
      void run(() => call('myTaskCant', { taskId: t.id, reason: text.trim() }), L('ui.myLane.reasonSentNameWasTold', { name: asker.name }), L('ui.myLane.couldntSendTheReasonTryAgain')).then((ok) => ok && onGone?.())
    }
    return (
      <div className="bd-my-ask">
        <label>{cant ? L('ui.myLane.tellNameWhatIsInTheWay', { name: asker.name }) : L('ui.personTask.noteForName', { name: asker.name })}</label>
        <textarea className="bd-my-note" rows={2} autoFocus value={text} maxLength={1000} placeholder={cant ? L('ui.myLane.forExampleIDontHaveAccess') : L('ui.personTask.whatYouDid')} onChange={(e) => setText(e.target.value)} />
        <div className="bd-my-acts">
          <button className="bd-btn ink" disabled={busy || (cant && !text.trim())} onClick={send}>{busy ? L('ui.myLane.sending') : cant ? L('ui.myLane.sendReason') : L('ui.myLane.done')}</button>
          <button className="bd-btn quiet" disabled={busy} onClick={() => ask(null)}>{L('ui.myLane.cancel')}</button>
        </div>
      </div>
    )
  }
  const canPass = others.length > 0 || team.length > 0
  if (kind === 'done') {
    const reopen = (): void => void run(() => (mine ? moveMine(t, 'todo') : save({ state: 'todo' })), L('ui.personTask.reopened'), L('ui.boardTasks.iCouldntReopenIt'))
    return <div className="bd-my-acts"><button className="bd-btn soft" disabled={busy} onClick={reopen}>{L('ui.boardTasks.reopen')}</button>{children}</div>
  }
  const links = (
    <div className="bd-my-acts bd-pt-more">
      {mine && <button className="bd-my-link" disabled={busy} onClick={() => ask('cant')}>{L('ui.myLane.iCantNow')}</button>}
      {canPass && <button className="bd-my-link" disabled={busy} onClick={() => ask('pass')}>{L('ui.personTask.passOn')}</button>}
      {children}
    </div>
  )
  if (guided) return links
  return (
    <>
      <div className="bd-my-acts">
        {mine && kind === 'todo' && <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => moveMine(t, 'doing'), L('ui.personTask.nowDoing'), L('ui.boardTasks.iCouldntStartIt'))}>{L('ui.boardTasks.start')}</button>}
        <button className={`bd-btn ${mine && kind === 'own' ? 'ink' : 'soft'}`} disabled={busy} onClick={() => done()}>{mine ? L('ui.myLane.done') : L('ui.personTask.markDone')}</button>
        {mine && kind === 'own' && <button className="bd-btn soft" disabled={busy} onClick={() => ask('note')}>{L('ui.personTask.doneWithNote')}</button>}
        {!mine && owns && <button className="bd-btn soft" disabled={busy} onClick={() => void run(() => call('takeTask', { taskId: t.id }), L('ui.personTask.takenBack'), L('ui.personTask.couldntTakeBack')).then((ok) => ok && onGone?.())}>{L('ui.personTask.takeBack')}</button>}
      </div>
      {links}
    </>
  )
}
