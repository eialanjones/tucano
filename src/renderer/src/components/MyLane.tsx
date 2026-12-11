// "Comigo": what other people (or their agents) gave me to do. One thing in focus at a time, with the three ways out:
// done, can't now (with the reason) and pass it on. The rest waits below as short rows.
import { useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Task } from '../../../shared/types'
import { call } from '../rpc'
import { dropForMe, initials, loadTasks, personName, teamMode, toast, useStore } from '../store'
import { Face } from './BoardTasks'
import { PersonAvatar } from './PersonPicture'
import { ago } from './ui'

type Mode = 'cant' | 'pass' | null
const said = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)
const arrived = (t: Task): number => t.assignedAt ?? t.createdAt

// The notes as lines: "Por quê: …" and "Onde: …" get their label, anything else reads as plain text.
function noteLines(notes: string | undefined): { label?: string; text: string }[] {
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

function useAsker(t: Task): { name: string; face: ReactNode; line: string } {
  const agents = useStore((s) => s.agents)
  const people = useStore((s) => s.people)
  const former = useStore((s) => s.former)
  const me = useStore((s) => s.me)
  const you = useStore((s) => s.you)
  const agent = t.createdBy ? agents.find((a) => a.id === t.createdBy) : undefined
  if (agent) return { name: agent.name, face: <Face agent={agent} size={26} />, line: L('ui.myLane.askedByName', { name: agent.name }) }
  const name = personName({ you, people, me, former }, t.owner)
  return { name, face: <span className="bd-pav"><PersonAvatar id={t.owner} initials={initials(name)} size={26} /></span>, line: L('ui.myLane.fromName', { name }) }
}

function Focus({ t }: { t: Task }): ReactNode {
  const asker = useAsker(t)
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const others = useMemo(() => people.filter((p) => p.id !== you), [people, you])
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [reason, setReason] = useState('')
  const [target, setTarget] = useState('')
  const [mode, setMode] = useState<Mode>(null)
  const [busy, setBusy] = useState<'done' | 'cant' | 'pass' | null>(null)
  const lines = noteLines(t.notes)
  // The task leaves the lane at once; the reload after it brings the rest. Busy clears either way.
  const run = async (kind: 'done' | 'cant' | 'pass', go: () => Promise<unknown>, ok: string, fail: string): Promise<void> => {
    setBusy(kind)
    try {
      await go()
      dropForMe(t.id)
      toast(ok)
      void loadTasks()
    } catch (e) {
      toast(said(e, fail))
    } finally {
      setBusy(null)
    }
  }
  const passTo = (): void => {
    if (busy !== null || !target) return
    const who = people.find((p) => p.id === target)?.name
    void run('pass', () => call('myTaskPass', { taskId: t.id, personId: target }), L('ui.myLane.passedToThem', { who, hasWho: who != null }), L('ui.myLane.couldntPassTheTaskTryAgain'))
  }
  return (
    <div className="bd-my-focus" aria-label={L('ui.myLane.nowTitle', { title: t.title })}>
      <div className="bd-my-now">{L('ui.myLane.now')}</div>
      <div className="bd-my-who">{asker.face}<b>{asker.line}</b><span>· {ago(arrived(t))}</span></div>
      <div className="bd-my-title">{t.title}</div>
      {lines.length > 0 && (
        <div className="bd-my-notes">
          {lines.map((l, i) => <p key={i}>{l.label && <b>{l.label}: </b>}{l.text}</p>)}
        </div>
      )}
      {mode === null && (
        <>
          {showNote ? (
            <textarea className="bd-my-note" rows={2} autoFocus value={note} maxLength={1000} placeholder={L('ui.myLane.noteForNameOptionalWhatYou', { name: asker.name })} onChange={(e) => setNote(e.target.value)} />
          ) : (
            <button type="button" className="bd-my-link" onClick={() => setShowNote(true)}>{L('ui.myLane.addNote')}</button>
          )}
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null} onClick={() => void run('done', () => call('myTaskDone', { taskId: t.id, ...(showNote && note.trim() ? { note: note.trim() } : {}) }), L('ui.myLane.doneNameWasTold', { name: asker.name }), L('ui.myLane.couldntMarkItDoneTryAgain'))}>{busy === 'done' ? L('ui.myLane.sending') : L('ui.myLane.done')}</button>
            <button className="bd-btn soft" disabled={busy !== null} onClick={() => setMode('cant')}>{L('ui.myLane.iCantNow')}</button>
            {others.length > 0 && <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode('pass')}>{L('ui.myLane.passToSomeoneElse')}</button>}
          </div>
        </>
      )}
      {mode === 'cant' && (
        <div className="bd-my-ask">
          <label>{L('ui.myLane.tellNameWhatIsInTheWay', { name: asker.name })}</label>
          <textarea className="bd-my-note" rows={2} autoFocus value={reason} maxLength={1000} placeholder={L('ui.myLane.forExampleIDontHaveAccess')} onChange={(e) => setReason(e.target.value)} />
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null || !reason.trim()} onClick={() => void run('cant', () => call('myTaskCant', { taskId: t.id, reason: reason.trim() }), L('ui.myLane.reasonSentNameWasTold', { name: asker.name }), L('ui.myLane.couldntSendTheReasonTryAgain'))}>{busy === 'cant' ? L('ui.myLane.sending') : L('ui.myLane.sendReason')}</button>
            <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode(null)}>{L('ui.myLane.cancel')}</button>
          </div>
        </div>
      )}
      {mode === 'pass' && (
        <div className="bd-my-ask">
          <label>{L('ui.myLane.whoDoYouWantToPassItTo')}</label>
          <select className="bd-my-select" autoFocus value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); passTo() } }}>
            <option value="">{L('ui.myLane.pickAPerson')}</option>
            {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null || !target} onClick={passTo}>{busy === 'pass' ? L('ui.myLane.passing') : L('ui.myLane.pass')}</button>
            <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode(null)}>{L('ui.myLane.cancel')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

function Row({ t, onPick }: { t: Task; onPick: () => void }): ReactNode {
  const asker = useAsker(t)
  return (
    <button className="bd-my-row" onClick={onPick} aria-label={L('ui.myLane.openTitle', { title: t.title })}>
      {asker.face}
      <span className="t">{t.title}</span>
      <small>{L('ui.myLane.fromNameAgo', { name: asker.name, ago: ago(arrived(t)) })}</small>
    </button>
  )
}

export function MyLane(): ReactNode {
  const forMe = useStore((s) => s.forMe)
  const failed = useStore((s) => s.forMeError)
  const people = useStore((s) => s.people)
  const [picked, setPicked] = useState<string | null>(null)
  const open = useMemo(() => (forMe ?? []).filter((t) => t.state !== 'done').sort((a, b) => arrived(a) - arrived(b)), [forMe])
  // A read that failed says so calmly, with a retry; a list already on screen stays.
  const errorLine = failed ? (
    <div className="bd-my-err">
      <span>{L('ui.myLane.couldntLoadYourTasks')}</span>
      <button type="button" className="bd-my-link" onClick={() => void loadTasks()}>{L('ui.myLane.tryAgain')}</button>
    </div>
  ) : null
  if (forMe === null) return errorLine ? <section className="bd-my" aria-label={L('ui.myLane.withMe')}>{errorLine}</section> : null
  if (!open.length) {
    if (failed) return <section className="bd-my" aria-label={L('ui.myLane.withMe')}>{errorLine}</section>
    // Nothing for a single person's desktop: the lane is for a team. Empty but loaded, it says so calmly.
    if (!teamMode({ people })) return null
    return <div className="bd-my bd-my-empty"><b>{L('ui.myLane.nothingWithYouRightNow')}</b><span>{L('ui.myLane.whenSomeoneGivesYouATask')}</span></div>
  }
  const focus = open.find((t) => t.id === picked) ?? open[0]!
  const rest = open.filter((t) => t.id !== focus.id)
  return (
    <section className="bd-my" aria-label={L('ui.myLane.withMe')}>
      <div className="bd-my-h"><b>{L('ui.myLane.withMe')}</b><span>{open.length === 1 ? L('ui.myLane.n1Task') : L('ui.myLane.opencountTasks', { openCount: open.length })}</span></div>
      {errorLine}
      <Focus key={focus.id} t={focus} />
      {rest.map((t) => <Row key={t.id} t={t} onPick={() => setPicked(t.id)} />)}
    </section>
  )
}
