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
      const label = key.startsWith('por') || key === 'why' ? L('Por quê', 'Why') : key.startsWith('onde') || key === 'where' ? L('Onde', 'Where') : L('O quê', 'What')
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
  if (agent) return { name: agent.name, face: <Face agent={agent} size={26} />, line: L(`Pedido do ${agent.name}`, `Asked by ${agent.name}`) }
  const name = personName({ you, people, me, former }, t.owner)
  return { name, face: <span className="bd-pav"><PersonAvatar id={t.owner} initials={initials(name)} size={26} /></span>, line: L(`De ${name}`, `From ${name}`) }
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
    void run('pass', () => call('myTaskPass', { taskId: t.id, personId: target }), L(`Passada para ${who ?? 'a pessoa'}.`, `Passed to ${who ?? 'them'}.`), L('Não consegui passar a tarefa. Tente de novo.', "Couldn't pass the task. Try again."))
  }
  return (
    <div className="bd-my-focus" aria-label={L(`Agora: ${t.title}`, `Now: ${t.title}`)}>
      <div className="bd-my-now">{L('Agora', 'Now')}</div>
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
            <textarea className="bd-my-note" rows={2} autoFocus value={note} maxLength={1000} placeholder={L(`Uma nota para ${asker.name} (opcional): o que você fez ou o que mudou`, `A note for ${asker.name} (optional): what you did or what changed`)} onChange={(e) => setNote(e.target.value)} />
          ) : (
            <button type="button" className="bd-my-link" onClick={() => setShowNote(true)}>{L('Adicionar nota', 'Add note')}</button>
          )}
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null} onClick={() => void run('done', () => call('myTaskDone', { taskId: t.id, ...(showNote && note.trim() ? { note: note.trim() } : {}) }), L(`Feito. ${asker.name} foi avisado.`, `Done. ${asker.name} was told.`), L('Não consegui marcar como feito. Tente de novo.', "Couldn't mark it done. Try again."))}>{busy === 'done' ? L('Enviando…', 'Sending…') : L('Feito', 'Done')}</button>
            <button className="bd-btn soft" disabled={busy !== null} onClick={() => setMode('cant')}>{L('Não consigo agora', "I can't now")}</button>
            {others.length > 0 && <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode('pass')}>{L('Passar para outra pessoa', 'Pass to someone else')}</button>}
          </div>
        </>
      )}
      {mode === 'cant' && (
        <div className="bd-my-ask">
          <label>{L(`Conte para ${asker.name} o que está impedindo`, `Tell ${asker.name} what is in the way`)}</label>
          <textarea className="bd-my-note" rows={2} autoFocus value={reason} maxLength={1000} placeholder={L('Por exemplo: ainda não tenho acesso', "For example: I don't have access yet")} onChange={(e) => setReason(e.target.value)} />
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null || !reason.trim()} onClick={() => void run('cant', () => call('myTaskCant', { taskId: t.id, reason: reason.trim() }), L(`Motivo enviado. ${asker.name} foi avisado.`, `Reason sent. ${asker.name} was told.`), L('Não consegui enviar o motivo. Tente de novo.', "Couldn't send the reason. Try again."))}>{busy === 'cant' ? L('Enviando…', 'Sending…') : L('Enviar motivo', 'Send reason')}</button>
            <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode(null)}>{L('Cancelar', 'Cancel')}</button>
          </div>
        </div>
      )}
      {mode === 'pass' && (
        <div className="bd-my-ask">
          <label>{L('Para quem você quer passar?', 'Who do you want to pass it to?')}</label>
          <select className="bd-my-select" autoFocus value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); passTo() } }}>
            <option value="">{L('Escolha uma pessoa', 'Pick a person')}</option>
            {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div className="bd-my-acts">
            <button className="bd-btn ink" disabled={busy !== null || !target} onClick={passTo}>{busy === 'pass' ? L('Passando…', 'Passing…') : L('Passar', 'Pass')}</button>
            <button className="bd-btn quiet" disabled={busy !== null} onClick={() => setMode(null)}>{L('Cancelar', 'Cancel')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

function Row({ t, onPick }: { t: Task; onPick: () => void }): ReactNode {
  const asker = useAsker(t)
  return (
    <button className="bd-my-row" onClick={onPick} aria-label={L(`Ver “${t.title}”`, `Open “${t.title}”`)}>
      {asker.face}
      <span className="t">{t.title}</span>
      <small>{L(`de ${asker.name} · ${ago(arrived(t))}`, `from ${asker.name} · ${ago(arrived(t))}`)}</small>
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
      <span>{L('Não consegui carregar suas tarefas.', "Couldn't load your tasks.")}</span>
      <button type="button" className="bd-my-link" onClick={() => void loadTasks()}>{L('Tentar de novo', 'Try again')}</button>
    </div>
  ) : null
  if (forMe === null) return errorLine ? <section className="bd-my" aria-label={L('Comigo', 'With me')}>{errorLine}</section> : null
  if (!open.length) {
    if (failed) return <section className="bd-my" aria-label={L('Comigo', 'With me')}>{errorLine}</section>
    // Nothing for a single person's desktop: the lane is for a team. Empty but loaded, it says so calmly.
    if (!teamMode({ people })) return null
    return <div className="bd-my bd-my-empty"><b>{L('Nada com você agora.', 'Nothing with you right now.')}</b><span>{L('Quando alguém te passar uma tarefa, ela aparece aqui.', 'When someone gives you a task, it shows up here.')}</span></div>
  }
  const focus = open.find((t) => t.id === picked) ?? open[0]!
  const rest = open.filter((t) => t.id !== focus.id)
  return (
    <section className="bd-my" aria-label={L('Comigo', 'With me')}>
      <div className="bd-my-h"><b>{L('Comigo', 'With me')}</b><span>{open.length === 1 ? L('1 tarefa', '1 task') : L(`${open.length} tarefas`, `${open.length} tasks`)}</span></div>
      {errorLine}
      <Focus key={focus.id} t={focus} />
      {rest.map((t) => <Row key={t.id} t={t} onPick={() => setPicked(t.id)} />)}
    </section>
  )
}
