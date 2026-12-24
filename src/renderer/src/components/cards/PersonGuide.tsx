// A task an agent asked of the person, with the way to do it: why, one button that opens the place, the steps, done.
import { useContext, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { GuideOpened, GuideScreen, PersonGuide } from '../../../../shared/person-guide'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { initials, isLeve, navigate, openExternal, toast, useStore, type View } from '../../store'
import { PersonAvatar } from '../PersonPicture'
import { AgentAvatar } from '../ui'
import { PersonActions, useAsker } from '../PersonTask'
import { GuideHostContext, openedGuides, useAgentWaits } from './guide'
import { GuideFinish } from './GuideFinish'
import { said } from './actions'
import { CqIcon } from './ui'

function screenOf(screen: GuideScreen): { view: View; open: string } {
  if (screen === 'vault') return { view: { kind: 'vault', tab: 'keys' }, open: L('ui.personGuide.openVault') }
  if (screen === 'logins') return { view: { kind: 'vault', tab: 'logins' }, open: L('ui.personGuide.openLogins') }
  if (screen === 'connectors') return { view: { kind: 'connectors' }, open: L('ui.personGuide.openConnectors') }
  if (screen === 'routines') return { view: { kind: 'routines' }, open: L('ui.personGuide.openRoutines') }
  if (screen === 'board') return { view: { kind: 'board' }, open: L('ui.personGuide.openBoard') }
  return { view: { kind: 'settings' }, open: L('ui.personGuide.openSettings') }
}

export function GuideSteps({ steps }: { steps: PersonGuide['steps'] }): ReactNode {
  return <ol className="cq-guide-list">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
}

// What can be done with a guided task, wherever it shows. `children` join the quiet links under it.
export function GuideActions({ t, onGone, children }: { t: Task; onGone?: () => void; children?: ReactNode }): ReactNode {
  const g = t.guide!
  const host = useContext(GuideHostContext)
  const leve = useStore(isLeve)
  const { name } = useAsker(t)
  const waits = useAgentWaits(t)
  const [, setMarks] = useState(0)
  const opened = openedGuides.has(t.id) // read each time: the stage marks it too
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<GuideOpened | null>(null)
  const mark = (): void => (openedGuides.add(t.id), setMarks((n) => n + 1))
  // Leve has no board or vault screen to go to (it has only the logins).
  const screen = g.place === 'tucano' && g.screen && !(leve && (g.screen === 'board' || g.screen === 'vault')) ? screenOf(g.screen) : undefined

  const toCard = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      const r = await call('openGuide', { taskId: t.id })
      if (r.state !== 'conversation') return setProblem(r)
      mark()
      navigate({ kind: 'conversation', id: r.conversationId, ...(r.messageId ? { message: r.messageId } : {}) })
    } catch (e) {
      setProblem({ state: 'failed', reason: said(e, L('ui.personGuide.couldntOpen')) })
    } finally {
      setBusy(false)
    }
  }
  const askAgain = async (): Promise<void> => {
    setBusy(true)
    try {
      await call('askGuideAgain', { taskId: t.id })
      setProblem(null)
      toast(L('ui.personGuide.asked', { name }))
    } catch (e) {
      toast(said(e, L('ui.personGuide.couldntAsk')))
    } finally {
      setBusy(false)
    }
  }
  const open =
    g.place === 'agent_browser'
      ? { words: L('ui.personGuide.openHere', { label: g.label }), run: () => host?.openStage(t.id) }
      : g.place === 'site' && g.url
        ? { words: L('ui.personGuide.open', { label: g.label }), run: () => (openExternal(g.url!), mark()) }
        : g.place === 'conversation'
          ? { words: busy ? L('ui.personGuide.opening') : L('ui.personGuide.seeCard'), run: () => void toCard() }
          : screen
            ? { words: screen.open, run: () => (mark(), navigate(screen.view), g.screen === 'board' && host?.close?.()) }
            : undefined
  const here = g.place === 'agent_browser'

  return (
    <div className="cq-guide-acts">
      {g.why && <p className="cq-guide-why">{g.why}</p>}
      {!open && <p className="cq-guide-place">{L('ui.personGuide.where', { label: g.label })}</p>}
      {open && (
        <button type="button" className={`cq-btn cq-guide-go ${here || !opened ? 'is-ink' : ''}`} disabled={busy} aria-busy={busy} onClick={open.run}>
          <CqIcon name="page" size={18} />
          {open.words}
        </button>
      )}
      {problem && (
        <div className="cq-guide-problem" role="alert">
          <p>{problem.state === 'not_allowed' ? L('ui.personGuide.notAllowedCard') : problem.state === 'failed' ? problem.reason : L('ui.personGuide.couldntOpen')}</p>
          {problem.state !== 'not_allowed' && waits && <button type="button" className="cq-btn is-sm" disabled={busy} onClick={() => void askAgain()}>{L('ui.personGuide.askToOpen', { name })}</button>}
        </div>
      )}
      {here ? <p className="cq-guide-hint">{L('ui.personGuide.stepsStay', { n: g.steps.length })}</p> : <GuideSteps steps={g.steps} />}
      {/* The agent's browser is finished on its stage; once it was opened, from here too, in case it won't open again. */}
      {(!here || opened) && <GuideFinish t={t} primary={!here && (opened || !open)} />}
      <div className="bd cq-bd">
        <PersonActions t={t} guided {...(onGone ? { onGone } : {})}>{children}</PersonActions>
      </div>
    </div>
  )
}

// In the subtask's row: the guide is in the box at the top of the card, and only there.
export function GuideLink({ t }: { t: Task }): ReactNode {
  const host = useContext(GuideHostContext)
  return (
    <div className="cq-acts">
      <button type="button" className="cq-btn is-sm" onClick={() => host?.show?.(t.id)}>{L('ui.personGuide.seeHow')}</button>
    </div>
  )
}

// The guided task as it waits on the person: who asks, for what, and how. `children`: the way to the next one.
export function GuideBox({ t, children }: { t: Task; children?: ReactNode }): ReactNode {
  const { name } = useAsker(t)
  const agent = useStore((s) => (t.createdBy ? s.agents.find((a) => a.id === t.createdBy) : undefined))
  const heading = L('ui.personGuide.needsYou', { name })
  return (
    <section className="cq-you cq-guide-box" aria-label={heading}>
      <div className="cq-you-h">
        {agent ? <AgentAvatar agent={agent} size={28} /> : <PersonAvatar id={t.owner} initials={initials(name)} size={28} />}
        <b>{heading}</b>
        {children}
      </div>
      <p className="cq-you-t">{t.title}</p>
      <GuideActions key={t.id} t={t} />
    </section>
  )
}
