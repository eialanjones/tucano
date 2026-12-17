// A board task that belongs to a person (Task.personId): its card in the columns, its panel at the side, and the
// buttons both share with the "Comigo" lane (MyLane). The person moves it themself (A fazer, Fazendo, Feito), says why
// they can't, or passes it on; whoever owns the board may take it back, pass it to someone else or close it.
import { useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import { MAX_TASK_NOTES, MAX_TASK_TITLE, type Task, type TaskInput } from '../../../shared/types'
import { cameBack } from '../../../shared/board-work'
import { taskKind } from '../board'
import { call } from '../rpc'
import { initials, isTeam, loadTasks, personName, toast, useStore } from '../store'
import { Check, Face } from './BoardTasks'
import { PersonAvatar } from './PersonPicture'
import { ago } from './ui'

const said = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)
export const arrived = (t: Task): number => t.assignedAt ?? t.createdAt

// The notes as lines: "Por quê: …" and "Onde: …" get their label, anything else reads as plain text.
export function noteLines(notes: string | undefined): { label?: string; text: string }[] {
  return (notes ?? '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(por qu[eê]|why|onde|where|o qu[eê]|what)\s*:\s*(.+)$/i.exec(l)
      if (!m) return { text: l }
      const key = m[1]!.toLowerCase()
      const label = key.startsWith('por') || key === 'why' ? L('ui.myLane.why') : key.startsWith('onde') || key === 'where' ? L('ui.myLane.where') : L('ui.myLane.what')
      return { label, text: m[2]! }
    })
}
export const NoteLines = ({ notes }: { notes: string | undefined }): ReactNode => {
  const lines = noteLines(notes)
  return lines.length ? <div className="bd-my-notes">{lines.map((l, i) => <p key={i}>{l.label && <b>{l.label}: </b>}{l.text}</p>)}</div> : null
}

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
export function PersonActions({ t, onGone, children }: { t: Task; onGone?: () => void; children?: ReactNode }): ReactNode {
  const { busy, run } = usePersonTask(t)
  const asker = useAsker(t)
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const agents = useStore((s) => s.agents)
  const [mode, setMode] = useState<Mode>(null)
  const [text, setText] = useState('')
  const [target, setTarget] = useState('')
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
  return (
    <>
      <div className="bd-my-acts">
        {mine && kind === 'todo' && <button className="bd-btn ink" disabled={busy} onClick={() => void run(() => moveMine(t, 'doing'), L('ui.personTask.nowDoing'), L('ui.boardTasks.iCouldntStartIt'))}>{L('ui.boardTasks.start')}</button>}
        <button className={`bd-btn ${mine && kind === 'own' ? 'ink' : 'soft'}`} disabled={busy} onClick={() => done()}>{mine ? L('ui.myLane.done') : L('ui.personTask.markDone')}</button>
        {mine && kind === 'own' && <button className="bd-btn soft" disabled={busy} onClick={() => ask('note')}>{L('ui.personTask.doneWithNote')}</button>}
        {!mine && owns && <button className="bd-btn soft" disabled={busy} onClick={() => void run(() => call('takeTask', { taskId: t.id }), L('ui.personTask.takenBack'), L('ui.personTask.couldntTakeBack')).then((ok) => ok && onGone?.())}>{L('ui.personTask.takeBack')}</button>}
      </div>
      <div className="bd-my-acts bd-pt-more">
        {mine && <button className="bd-my-link" disabled={busy} onClick={() => ask('cant')}>{L('ui.myLane.iCantNow')}</button>}
        {canPass && <button className="bd-my-link" disabled={busy} onClick={() => ask('pass')}>{L('ui.personTask.passOn')}</button>}
        {children}
      </div>
    </>
  )
}

// ---------- the card in the columns ----------

// A task the person could not do came back to its owner: who gave up and why, until it is given to someone else.
const BackNote = ({ t }: { t: Task }): ReactNode => <div className="bd-back-note"><b>{L('ui.board.backToYou')}</b>{t.progress?.text}</div>

export function PersonCard({ t, focus, onOpen, onDown }: { t: Task; focus: boolean; onOpen: () => void; onDown: (e: ReactPointerEvent) => void }): ReactNode {
  const you = useStore((s) => s.you)
  const name = useName(t.personId!)
  const asker = useAsker(t)
  const { busy, run } = usePersonTask(t)
  const mine = t.personId === you
  const kind = taskKind(t)
  const who = mine ? L('ui.personTask.withYou') : L('ui.personTask.withName', { name: name.split(' ')[0] })
  if (kind === 'done') {
    return (
      <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card done ${focus ? 'focus' : ''}`} onClick={onOpen} aria-label={L('ui.boardTasks.titleDone', { title: t.title })}>
        <div className="bd-done-row"><Check /><div className="bd-c-title">{t.title}</div>{!!t.doneAt && <span className="time">{new Date(t.doneAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>}</div>
        <div className="bd-made">{mine ? L('ui.personTask.doneByYou') : L('ui.personTask.doneByName', { name: name.split(' ')[0] })}</div>
      </div>
    )
  }
  const main = kind === 'todo' ? (): Promise<boolean> => run(() => moveMine(t, 'doing'), L('ui.personTask.nowDoing'), L('ui.boardTasks.iCouldntStartIt')) : (): Promise<boolean> => run(() => call('myTaskDone', { taskId: t.id }), L('ui.personTask.markedDone'), L('ui.myLane.couldntMarkItDoneTryAgain'))
  return (
    <div data-card={`t:${t.id}`} tabIndex={0} className={`bd-card task bd-pt ${mine ? 'mine' : ''} ${focus ? 'focus' : ''}`} onPointerDown={onDown} onClick={onOpen} aria-label={`${t.title}, ${who}`}>
      <div className="bd-c-top"><PersonFace id={t.personId!} size={22} /><span className="nm">{who}</span><span className="time">{ago(arrived(t))}</span></div>
      <div className="bd-c-title">{t.title}</div>
      {cameBack(t) && <BackNote t={t} />}
      <div className="bd-made">{asker.line}{t.dueAt ? ` · ${L('ui.board.by')} ${new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}` : ''}</div>
      {mine && <div className="bd-acts" onClick={(e) => e.stopPropagation()}><button className="bd-btn soft sm" disabled={busy} onClick={() => void main()}>{kind === 'todo' ? L('ui.boardTasks.start') : L('ui.myLane.done')}</button></div>}
    </div>
  )
}

// ---------- the panel at the side ----------

const STEPS: { id: 'todo' | 'own' | 'done'; name: () => string }[] = [
  { id: 'todo', name: () => L('ui.board.toDo') },
  { id: 'own', name: () => L('ui.board.doing') },
  { id: 'done', name: () => L('ui.board.done') }
]

export function PersonPanel({ t, waiting, onClose, onRemove }: { t: Task; waiting: Task[]; onClose: () => void; onRemove: (t: Task) => void }): ReactNode {
  const you = useStore((s) => s.you)
  const agents = useStore((s) => s.agents)
  const name = useName(t.personId!)
  const asker = useAsker(t)
  const { busy, run } = usePersonTask(t)
  const [edit, setEdit] = useState<{ title: string; notes: string } | null>(null)
  const [asking, setAsking] = useState(false)
  const mine = t.personId === you
  const owns = t.owner === you
  const kind = taskKind(t)
  const at = STEPS.findIndex((s) => s.id === kind)
  const step = STEPS.find((s) => s.id === kind)
  const go =(id: 'todo' | 'own' | 'done'): void => {
    if (id === kind) return
    if (id === 'done') return void run(() => call('myTaskDone', { taskId: t.id }), L('ui.personTask.markedDone'), L('ui.myLane.couldntMarkItDoneTryAgain'))
    void run(() => moveMine(t, id === 'own' ? 'doing' : 'todo'), undefined, L('ui.personTask.couldntMove'))
  }
  const waiter = waiting[0]?.agentId ? agents.find((a) => a.id === waiting[0]!.agentId)?.name : undefined
  return (
    <aside className="bd-side" role="dialog" aria-label={t.title}>
      <div className="bd-side-body">
        <div className="bd-side-top">
          <PersonFace id={t.personId!} size={44} />
          <div><b>{mine ? L('ui.personTask.withYou') : L('ui.personTask.withName', { name })}</b><small>{asker.line} · {ago(arrived(t))}</small></div>
          <span className="bd-grow" />
          <button className="bd-icon-btn" onClick={onClose} aria-label={L('ui.boardTasks.close')}>✕</button>
        </div>
        {mine ? (
          <div className="bd-pt-steps" role="group" aria-label={L('ui.personTask.status')}>
            {STEPS.map((s, i) => <button key={s.id} aria-pressed={s.id === kind} className={i < at ? 'past' : ''} disabled={busy} onClick={() => go(s.id)}>{s.name()}</button>)}
          </div>
        ) : (
          step && <div className="bd-made">{L('ui.personTask.situation', { step: step.name() })}</div>
        )}
        {edit ? (
          <div className="bd-form">
            <input className="title-in" value={edit.title} maxLength={MAX_TASK_TITLE} onChange={(e) => setEdit({ ...edit, title: e.target.value })} aria-label={L('ui.boardTasks.title')} />
            <label>{L('ui.boardTasks.notes')}<textarea rows={8} value={edit.notes} maxLength={MAX_TASK_NOTES} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
            <div className="bd-my-acts">
              <button className="bd-btn ink" disabled={busy || !edit.title.trim()} onClick={() => void run(() => call('saveTask', { task: { id: t.id, title: edit.title.trim(), notes: edit.notes } }), undefined, L('ui.board.couldntSaveTheTask')).then((ok) => ok && setEdit(null))}>{L('ui.personTask.save')}</button>
              <button className="bd-btn quiet" disabled={busy} onClick={() => setEdit(null)}>{L('ui.myLane.cancel')}</button>
            </div>
          </div>
        ) : (
          <div className="bd-pt-read">
            <h3>{t.title}</h3>
            {waiting.length > 0 && kind !== 'done' && <div className="bd-pt-wait">{waiter ? L('ui.personTask.agentWaits', { name: waiter }) : L('ui.personTask.workWaits')}</div>}
            {cameBack(t) ? <BackNote t={t} /> : t.progress?.text && <div className="bd-made">{t.progress.text}</div>}
            <NoteLines notes={t.notes} />
            {t.dueAt && <div className="bd-made">{L('ui.boardTasks.due')}: {new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' })}</div>}
            {owns && kind !== 'done' && <button className="bd-my-link" onClick={() => setEdit({ title: t.title, notes: t.notes ?? '' })}>{L('ui.personTask.editText')}</button>}
            {t.result && <><div className="bd-sec">{L('ui.boardTasks.result')}</div><div className="bd-reply"><p>{t.result}</p></div></>}
          </div>
        )}
      </div>
      {!edit && (
        <div className="bd-side-foot bd-pt-foot">
          {asking ? (
            <div className="bd-my-ask">
              <label role="alert">{waiting.length && kind !== 'done' ? L('ui.personTask.deleteAskWaiting') : L('ui.personTask.deleteAsk')}</label>
              <div className="bd-my-acts"><button className="bd-btn ink" autoFocus onClick={() => setAsking(false)}>{L('ui.boardTasks.keep')}</button><button className="bd-btn quiet danger" onClick={() => onRemove(t)}>{L('ui.boardTasks.delete')}</button></div>
            </div>
          ) : (
            <PersonActions key={`${t.id}:${kind}`} t={t} onGone={onClose}>{owns && <button className="bd-my-link danger" onClick={() => setAsking(true)}>{L('ui.boardTasks.delete')}</button>}</PersonActions>
          )}
        </div>
      )}
    </aside>
  )
}

// ---------- who to show ----------

// The board's filter by who does the work: everything, mine, the agents', no one's, or one person's.
export type WhoFilter = 'all' | 'me' | 'agents' | 'none' | `p:${string}`
// The one chip an open task belongs to, so the chips add up to "Todos". Mine: given to me, or something I'm doing myself
// with no one else on it; no one's: nobody (person or agent) holds it and it is not started.
export const whoOf = (t: Task, you: string): Exclude<WhoFilter, 'all'> => (t.personId ? (t.personId === you ? 'me' : `p:${t.personId}`) : t.agentId ? 'agents' : taskKind(t) === 'own' ? 'me' : 'none')
export const passesWho = (t: Task, w: WhoFilter, you: string): boolean => w === 'all' || whoOf(t, you) === w

// `open`: the open tasks (Board's isOpen), so the chips add up to "Todos".
export function WhoFilterBar({ value, onPick, open, counts }: { value: WhoFilter; onPick: (w: WhoFilter) => void; open: Task[]; counts: { all: number; agents: number } }): ReactNode {
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const me = useStore((s) => s.me)
  const former = useStore((s) => s.former)
  const mine = open.filter((t) => whoOf(t, you) === 'me').length
  const none = open.filter((t) => whoOf(t, you) === 'none').length
  // The people the open tasks are with (one who left too, so no task loses its chip), plus the person the filter is on.
  const ids = new Set(open.flatMap((t) => (t.personId && t.personId !== you ? [t.personId] : [])))
  if (value.startsWith('p:')) ids.add(value.slice(2))
  const others = [...ids].map((id) => ({ id, name: personName({ you, people, me, former }, id), n: open.filter((t) => t.personId === id).length })).sort((a, b) => b.n - a.n)
  if (!mine && !none && !others.length && value === 'all') return null
  const chip = (w: WhoFilter, label: string, n: number, face?: ReactNode): ReactNode => (
    <button key={w} aria-pressed={value === w} onClick={() => onPick(value === w ? 'all' : w)}>{face}{label}<span>{n}</span></button>
  )
  return (
    <div className="bd-who" role="group" aria-label={L('ui.personTask.whoseTasks')}>
      {chip('all', L('ui.personTask.everyone'), counts.all)}
      {chip('me', L('ui.myLane.withMe'), mine, <PersonFace id={you} size={20} />)}
      {others.map(({ id, name, n }) => chip(`p:${id}`, name.split(' ')[0]!, n, <PersonFace id={id} size={20} />))}
      {chip('agents', L('ui.personTask.agents'), counts.agents)}
      {(none > 0 || value === 'none') && chip('none', L('ui.personTask.noOwner'), none)}
    </div>
  )
}
