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
const OPEN_KEY = 'tucano.board.queueOpen'
const ADMIN_ONLY = (): string => L('Só quem administra muda o ritmo', 'Only admins change the rhythm')
const SAY: Record<Rhythm, () => [string, string]> = {
  stop: () => [L('Parado.', 'Stopped.'), L('Ninguém recebe tarefa nova. Quem já começou termina.', 'No one gets a new task. Whoever started finishes.')],
  normal: () => [L('Normal.', 'Normal.'), L('Quem termina recebe a próxima tarefa 20 minutos depois.', 'Whoever finishes gets the next task 20 minutes later.')],
  fast: () => [L('Acelerado.', 'Fast.'), L('Quem termina recebe a próxima tarefa em até 1 minuto.', 'Whoever finishes gets the next task within 1 minute.')]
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

// Whether the queue is open: remembered between visits; before any choice, open (the panel explains what to do).
export function useQueueOpen(): [boolean, (v: boolean) => void] {
  const [saved, setSaved] = useState<boolean | null>(() => { try { const v = localStorage.getItem(OPEN_KEY); return v === null ? null : v === '1' } catch { return null } })
  const open = saved ?? true
  const setOpen = setSaved
  return [open, (v) => { setOpen(v); try { localStorage.setItem(OPEN_KEY, v ? '1' : '0') } catch { /* private mode: it just isn't remembered */ } }]
}

// "· 38 na fila", after the "livres" text of the strip.
export function QueuedCount({ dispatch }: { dispatch: Dispatch }): ReactNode {
  const rhythm = useStore((s) => s.settings.rhythm)
  if (!rhythm || !dispatch.state) return null
  return <span className="free">· {L(`${dispatch.state.queued} na fila`, `${dispatch.state.queued} queued`)}</span>
}

// "Ritmo" plus the three paces, and the button that opens the queue.
export function RhythmControl({ admin, open, onToggle, dispatch }: { admin: boolean; open: boolean; onToggle: () => void; dispatch: Dispatch }): ReactNode {
  const shown = dispatch.rhythm
  const pick = (next: Rhythm): void => {
    if (!admin || next === shown) return
    dispatch.setPick(() => next) // optimistic
    void call('updateSettings', { patch: { rhythm: next } }).catch(() => {
      dispatch.setPick((cur) => (cur === next ? null : cur))
      toast(L('Não consegui mudar o ritmo. Tente de novo.', "I couldn't change the rhythm. Try again."))
    })
  }
  const paces: [Rhythm, string][] = [['stop', L('Parado', 'Stopped')], ['normal', 'Normal'], ['fast', L('Acelerado', 'Fast')]]
  return (
    <>
      <span className="bd-rh" title={admin ? undefined : ADMIN_ONLY()}>
        <span className="bd-rh-lbl">{L('Ritmo', 'Rhythm')}</span>
        <span className="bd-seg" role="group" aria-label={L('Ritmo do time', "The team's rhythm")}>
          {paces.map(([id, label]) => <button key={id} type="button" className={id} aria-pressed={shown === id} disabled={!admin} onClick={() => pick(id)}>{label}</button>)}
        </span>
      </span>
      <button className="bd-now-toggle" aria-expanded={open} onClick={onToggle}>{open ? L('Esconder a fila', 'Hide the queue') : L('Ver a fila', 'See the queue')} ›</button>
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
      toast(L('Pedido refeito.', 'Asked again.'))
    } catch {
      toast(L('Não consegui pedir de novo. Tente de novo.', "I couldn't ask again. Try again."))
    }
    setBusy(false)
  }
  return (
    <div className="bd-q-act">
      {task && <button className="bd-btn soft sm" onClick={openWork}>{L('Ver a conversa', 'See the conversation')}</button>}
      <button className="bd-btn ink sm" disabled={busy} onClick={() => void retry()}>{busy ? L('Pedindo...', 'Asking...') : L('Pedir de novo', 'Ask again')}</button>
    </div>
  )
}

function Picker({ team, chosen }: { team: Agent[]; chosen: string[] }): ReactNode {
  const reviewer = useStore((s) => s.settings.rhythmReviewer) ?? null
  const toggle = (id: string): void => {
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]
    updateSettings({ rhythmAgents: next })
  }
  return (
    <div className="bd-q-pick">
      <b>{L('Quem recebe tarefas do app?', 'Who gets tasks from the app?')}</b>
      <div className="bd-q-chips">
        {team.map((a) => <button key={a.id} type="button" className="bd-q-chip" aria-pressed={chosen.includes(a.id)} onClick={() => toggle(a.id)}><AgentAvatar agent={a} size={20} />{a.name}</button>)}
      </div>
      <b>{L('Quem confere as entregas?', 'Who checks the deliveries?')}</b>
      <div className="bd-q-chips">
        <button type="button" className="bd-q-chip" aria-pressed={reviewer === null || !team.some((a) => a.id === reviewer)} onClick={() => updateSettings({ rhythmReviewer: null })}>{L('Eu mesmo', 'I do')}</button>
        {team.filter((a) => !chosen.includes(a.id)).map((a) => <button key={a.id} type="button" className="bd-q-chip" aria-pressed={reviewer === a.id} onClick={() => updateSettings({ rhythmReviewer: a.id })}><AgentAvatar agent={a} size={20} />{a.name}</button>)}
      </div>
      <p className="bd-q-hint">{reviewer !== null && team.some((a) => a.id === reviewer) ? L('Quem confere aceita a entrega sozinho, inclusive as de risco alto. Só chega a você o que ele mandar.', 'The checker accepts the delivery alone, high-risk ones too. Only what it sends up reaches you.') : L('Toda entrega espera o seu ok em "Precisa de você".', 'Every delivery waits for your ok in "Needs you".')}</p>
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
    return t ? <button type="button" className="bd-q-task" title={t.title} onClick={() => onOpenTask(t.id)}>{t.title}</button> : id ? <span>{L('Uma tarefa', 'A task')}</span> : null
  }
  const fromTag = (from: string | undefined): ReactNode => (from && byId.get(from) ? <span className="bd-q-from">{L(`da fila de ${byId.get(from)!.name}`, `from ${byId.get(from)!.name}'s queue`)}</span> : null)
  const word = (a: DispatchAgent): string => (a.state === 'working' ? L('trabalhando', 'working') : a.state === 'waiting' ? L('esperando você', 'waiting for you') : a.state === 'stuck' ? L('travado', 'stuck') : L('livre', 'free'))

  let body: ReactNode
  if (!state && !error) {
    body = <div aria-busy="true" role="status" aria-label={L('Lendo a fila', 'Reading the queue')}><div className="bd-q-skel" /><div className="bd-q-skel" /><div className="bd-q-skel" /></div>
  } else if (!state) {
    body = <div className="bd-q-msg" role="alert">{L('Não consegui ler a fila.', "I couldn't read the queue.")}<button className="bd-btn soft sm" onClick={dispatch.reload}>{L('Tentar de novo', 'Try again')}</button></div>
  } else if (visible.length === 0) {
    body = admin ? <Picker team={team} chosen={chosen} /> : <div className="bd-q-msg">{L('Ninguém foi escolhido para receber tarefas ainda.', 'No one was chosen to get tasks yet.')}</div>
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
                <div className="bd-q-cell now"><i>{L('O que aconteceu', 'What happened')}</i><span><span className="bd-q-dot warn" />{L(`O app pediu mais de uma vez e ${now ? `"${now.title}"` : 'a tarefa'} não avançou. Parou de pedir até você mandar continuar.`, `The app asked more than once and ${now ? `"${now.title}"` : 'the task'} didn't move. It stopped asking until you say to go on.`)}</span></div>
                <StuckActions a={a} task={now} />
              </div>
            )
          }
          const free = a.state === 'free' && !a.nowTaskId
          return (
            <div key={a.agentId} className="bd-q-row">
              <div className="bd-q-who"><AgentAvatar agent={who} size={24} busy={a.state === 'working'} /><div>{who.name}<small>{word(a)}</small></div></div>
              <div className="bd-q-cell now">
                <i>{L('Fazendo agora', 'Doing now')}</i>
                <span>
                  {free ? (
                    <><span className="bd-q-dot" />{rhythm === 'stop' ? L('Não recebe tarefa nova', 'Gets no new task') : a.nextAt && a.nextAt > Date.now() ? L(`Livre. Recebe a próxima em ${minutes(a.nextAt)}`, `Free. Gets the next in ${minutes(a.nextAt)}`) : L('Livre', 'Free')}</>
                  ) : (
                    <><span className={`bd-q-dot${a.state === 'working' ? ' live' : ''}`} />{a.nowTaskId ? <>{taskLine(a.nowTaskId)}{fromTag(a.nowFrom)}</> : a.state === 'waiting' ? L('Esperando uma resposta sua', 'Waiting for your answer') : L('Respondendo uma conversa', 'Answering a chat')}</>
                  )}
                </span>
              </div>
              <div className="bd-q-cell"><i>{L('Depois', 'Next')}</i><span>{a.nextTaskId ? <>{taskLine(a.nextTaskId)}{fromTag(a.nextFrom)}</> : '–'}</span></div>
            </div>
          )
        })}
        {state.queued === 0 && <div className="bd-q-msg">{L('Fila vazia. Quem terminar fica livre.', 'Queue empty. Whoever finishes is free.')}</div>}
        {admin && picking && <Picker team={team} chosen={chosen} />}
        <div className="bd-q-foot">
          <span><b>{state.queued}</b> {L('na fila', 'queued')}</span>
          <span><b>{state.clocked}</b> {L('no relógio', 'on the clock')}</span>
          <span><b>{state.waiting}</b> {L('esperando resposta', 'waiting for an answer')}</span>
          {admin && <button className="bd-now-toggle" aria-expanded={picking} onClick={() => setPicking(!picking)}>{L('Escolher quem recebe tarefas', 'Choose who gets tasks')}</button>}
        </div>
      </>
    )
  }
  const say = rhythm ? SAY[rhythm]() : null
  const held = rhythm && rhythm !== 'stop' ? state?.held : undefined
  return (
    <>
      {say ? <p className="bd-rh-say"><b>{say[0]}</b> {say[1]}</p> : <p className="bd-rh-say">{L('O app ainda não passa tarefas. Escolha um ritmo para começar.', "The app isn't handing out tasks yet. Pick a rhythm to start.")}</p>}
      {held && <p className="bd-rh-say"><b>{held === 'paused' ? L('Tudo pausado.', 'Everything is paused.') : L('Horário de silêncio.', 'Quiet hours.')}</b> {held === 'paused' ? L('Ninguém recebe tarefa enquanto "Pausar tudo" estiver ligado.', 'No one gets a task while "Pause everything" is on.') : L('As tarefas voltam a sair quando o horário de silêncio acabar.', 'Tasks go out again when quiet hours end.')}</p>}
      <div className="bd-q">{body}</div>
    </>
  )
}
