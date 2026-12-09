// What a question is about, on its card, for whoever answers it: they may not see the conversation (someone
// else's DM, "Pra você", Leve). The agent wrote the context for them; if it falls short, "Falta contexto?"
// asks the agent to explain more (the card updates in place) and "Não é comigo" hands the question to someone else.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { INTERNAL_BROWSER_LINK, linkHost, linkRisk, MAX_CLARIFICATIONS, type AskContext, type AskLink } from '../../../shared/questions'
import { askForContext, getState, navigate, openExternal, openPanel, redirectQuestion, useStore } from '../store'
import { Icon } from './ui'

// The core's errors come wrapped by the IPC layer: the person reads only the sentence.
const plain = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

// The agent's browser, beside the conversation it works in: go there first if the card is shown somewhere else.
function openBrowser(agentId: string, conversationId: string): void {
  const view = getState().view
  if (!(view?.kind === 'conversation' && view.id === conversationId)) navigate({ kind: 'conversation', id: conversationId })
  openPanel({ kind: 'browser', agentId })
}

function LinkButton({ link, agentName, agentId, conversationId }: { link: AskLink; agentName: string; agentId?: string | undefined; conversationId?: string | undefined }): ReactNode {
  const [opened, setOpened] = useState(false)
  if (link.url === INTERNAL_BROWSER_LINK) {
    // Only where the conversation is known: elsewhere there is no panel to open.
    if (!conversationId || !agentId) return null
    return (
      <button type="button" className={`ctx-link ${opened ? 'is-opened' : ''}`} onClick={() => (openBrowser(agentId, conversationId), setOpened(true))}>
        {opened ? <Icon name="check" size={13} /> : <Icon name="link" size={13} />}
        <span>{opened ? L(`Aberto · abrir de novo`, 'Opened · open again') : L(`Assumir o navegador de ${agentName}`, `Take over ${agentName}'s browser`)}</span>
        <small>{L('dentro do Tucano', 'inside Tucano')}</small>
      </button>
    )
  }
  const host = linkHost(link.url)
  // Only http(s) opens: anything else the agent wrote is not a link a person should follow.
  if (!host || !/^https?:\/\//i.test(link.url)) return null
  const risk = linkRisk(link.label, link.url)
  return (
    <span className="ctx-link-wrap">
      <button type="button" className={`ctx-link ${risk ? 'is-risk' : ''} ${opened ? 'is-opened' : ''}`} title={link.url} onClick={() => (openExternal(link.url), setOpened(true))}>
        {opened ? <Icon name="check" size={13} /> : risk ? <span aria-hidden>⚠</span> : null}
        <span>{opened ? L('Aberto · abrir de novo', 'Opened · open again') : link.label}</span>
        <small>{host} ↗</small>
      </button>
      {risk && <span className="ctx-risk">{risk}</span>}
    </span>
  )
}

export function ContextBlock({ context, agentName, agentId, conversationId }: { context: AskContext | undefined; agentName: string; agentId?: string | undefined; conversationId?: string | undefined }): ReactNode {
  if (!context) return null
  const links = (context.links ?? []).map((l, i) => <LinkButton key={`${l.url}:${i}`} link={l} agentName={agentName} agentId={agentId} conversationId={conversationId} />)
  const hasLinks = links.some((l) => l !== null) // an internal link nobody here can open is nothing
  // "Unexplained" with nothing else still shows the quiet note: the person is told the agent could not explain.
  if (!context.text && !hasLinks && !context.pending && !context.unexplained) return null
  const fresh = !!context.updatedAt && !!context.asked
  return (
    <div className={`ctx ${fresh ? 'ctx--fresh' : ''} ${context.pending ? 'ctx--pending' : ''}`} role="note">
      <div className="ctx__label">
        {context.fallback ? L(`O que ${agentName} disse por último`, `What ${agentName} said last`) : L('O que está acontecendo', "What's going on")}
        {fresh && <span className="ctx__fresh">{L(`${agentName} explicou agora`, `${agentName} just explained`)}</span>}
      </div>
      {fresh && <p className="ctx__asked">{L(`Você pediu: “${context.asked}”`, `You asked: “${context.asked}”`)}</p>}
      {context.text && <p className="ctx__text">{context.text}</p>}
      {context.pending && (
        <p className="ctx__pending" aria-live="polite">
          <span className="ctx__dot" aria-hidden /> {L(`Pedido enviado. ${agentName} está explicando…`, `Request sent. ${agentName} is explaining…`)}
        </p>
      )}
      {hasLinks && <div className="ctx__links">{links}</div>}
      {context.unexplained && !context.pending && <p className="ctx__quiet">{L(`${agentName} não conseguiu explicar. Se faltar algo, use “Falta contexto?”`, `${agentName} couldn't explain. If something is missing, use “Missing context?”`)}</p>}
    </div>
  )
}

const CHIPS = (): string[] => [L('Não sei do que se trata', "I don't know what this is about"), L('Cadê o link?', 'Where is the link?'), L('Por que eu?', 'Why me?'), L('O que acontece se eu não responder?', "What happens if I don't answer?")]

type Panel = 'context' | 'redirect' | null

export function ContextActions({ id, context, agentName }: { id: string; context: AskContext | undefined; agentName: string }): ReactNode {
  const [panel, setPanel] = useState<Panel>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [gaveUp, setGaveUp] = useState(false)
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const [to, setTo] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const exhausted = (context?.clarifications ?? 0) >= MAX_CLARIFICATIONS
  const pending = !!context?.pending
  const others = people.filter((p) => p.id !== you)
  const shown = others.slice(0, 4)
  const rest = others.slice(4)

  // One panel at a time; Esc closes it (and only then: the card's own keys stay as they were).
  useEffect(() => {
    if (!panel) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setPanel(null)
    }
    const el = root.current
    el?.addEventListener('keydown', onKey)
    return () => el?.removeEventListener('keydown', onKey)
  }, [panel])

  // The request is done when the agent's turn ends (pending goes false), with or without a new explanation.
  // Without one, the agent gave up: say so instead of leaving "sent" up, until the person opens a panel again.
  const prevPending = useRef(pending)
  const prevUpdatedAt = useRef(context?.updatedAt)
  useEffect(() => {
    const arrived = context?.updatedAt !== prevUpdatedAt.current
    const ended = prevPending.current && !pending
    prevUpdatedAt.current = context?.updatedAt
    prevPending.current = pending
    if (arrived) setGaveUp(false)
    if (arrived || ended) setSent(false)
    if (ended && !arrived) setGaveUp(true)
  }, [pending, context?.updatedAt])

  const open = (next: Exclude<Panel, null>): void => {
    setError('')
    setSent(false)
    setGaveUp(false)
    setPanel(panel === next ? null : next)
  }
  const request = [...chosen, text.trim()].filter(Boolean).join('; ')
  const ask = (): void => {
    if (!request || busy) return
    setBusy(true)
    setError('')
    askForContext(id, request).then(
      () => (setBusy(false), setPanel(null), setChosen([]), setText(''), setSent(true)),
      (e: unknown) => (setError(plain(e) || L('Não consegui pedir agora. Tente de novo.', "I couldn't ask right now. Try again.")), setBusy(false))
    )
  }
  const pass = (person?: string): void => {
    if (busy) return
    setBusy(true)
    setError('')
    // On success the question leaves this person's list: the card goes away by itself.
    redirectQuestion(id, person).then(
      () => setBusy(false),
      (e: unknown) => (setError(plain(e) || L('Não consegui passar a pergunta. Tente de novo.', "I couldn't pass the question on. Try again.")), setBusy(false))
    )
  }
  const toggle = (c: string): void => setChosen((all) => (all.includes(c) ? all.filter((x) => x !== c) : [...all, c]))
  const target = others.find((p) => p.id === to)

  return (
    <div className="ctx-actions" ref={root}>
      <div className="ctx-actions__row">
        {!exhausted && (
          <button type="button" className="btn btn--ghost btn--sm" disabled={pending} aria-expanded={panel === 'context'} onClick={() => open('context')}>
            {L('Falta contexto?', 'Missing context?')}
          </button>
        )}
        {/* Alone in this Tucano there is no one to pass it to. */}
        {others.length > 0 && (
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={panel === 'redirect'} onClick={() => open('redirect')}>
            {L('Não é comigo', "It's not me")}
          </button>
        )}
      </div>
      {exhausted && <p className="hint">{L(`Já pediu mais contexto ${MAX_CLARIFICATIONS} vezes. Responda em “Outra coisa…”.`, `You already asked for more context ${MAX_CLARIFICATIONS} times. Answer in “Something else…”.`)}</p>}
      {sent && !panel && !pending && <p className="ctx-actions__sent">{L(`✓ Pedido enviado. ${agentName} explica aqui mesmo.`, `✓ Request sent. ${agentName} explains right here.`)}</p>}
      {gaveUp && !panel && !pending && <p className="hint">{L(`${agentName} não conseguiu explicar agora. Tente de novo.`, `${agentName} couldn't explain right now. Try again.`)}</p>}
      {panel === 'context' && (
        <div className="ctx-panel">
          <p className="hint">{L(`O que faltou pra você decidir? ${agentName} responde aqui mesmo.`, `What was missing for you to decide? ${agentName} answers right here.`)}</p>
          <div className="ctx-chips">
            {CHIPS().map((c) => (
              <button key={c} type="button" className={`ctx-chip ${chosen.includes(c) ? 'is-on' : ''}`} aria-pressed={chosen.includes(c)} onClick={() => toggle(c)}>
                {c}
              </button>
            ))}
          </div>
          <textarea className="ctx-panel__text" rows={2} value={text} placeholder={L('Ou escreva com suas palavras…', 'Or write it in your own words…')} onChange={(e) => (setText(e.target.value), setError(''))} />
          {error && <p className="note note--error">{error}</p>}
          <div className="ctx-panel__foot">
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPanel(null)}>
              {L('Voltar', 'Back')}
            </button>
            <button type="button" className="btn btn--primary btn--sm" disabled={!request || busy} onClick={ask}>
              {busy ? L('Enviando…', 'Sending…') : L('Pedir pra explicar', 'Ask to explain')}
            </button>
          </div>
        </div>
      )}
      {panel === 'redirect' && (
        <div className="ctx-panel">
          <p className="hint">{L('Quem pode responder?', 'Who can answer?')}</p>
          <div className="ctx-chips">
            {shown.map((p) => (
              <button key={p.id} type="button" className={`ctx-chip ${to === p.id ? 'is-on' : ''}`} aria-pressed={to === p.id} onClick={() => setTo(to === p.id ? '' : p.id)}>
                {p.name}
              </button>
            ))}
            {rest.length > 0 && (
              <select className="ctx-select" value={rest.some((p) => p.id === to) ? to : ''} aria-label={L('Outra pessoa', 'Someone else')} onChange={(e) => setTo(e.target.value)}>
                <option value="">{L('Outra pessoa…', 'Someone else…')}</option>
                {rest.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="ctx-chip" disabled={busy} onClick={() => pass()}>
              {L('Não sei quem', "I don't know who")}
            </button>
          </div>
          {error && <p className="note note--error">{error}</p>}
          <div className="ctx-panel__foot">
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPanel(null)}>
              {L('Voltar', 'Back')}
            </button>
            <button type="button" className="btn btn--primary btn--sm" disabled={!target || busy} onClick={() => pass(target?.id)}>
              {busy ? L('Passando…', 'Passing on…') : target ? L(`Passar pra ${target.name}`, `Pass to ${target.name}`) : L('Passar a pergunta', 'Pass the question on')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

const ago = (ms: number): string => {
  const hours = Math.max(1, Math.round(ms / 3_600_000))
  if (hours < 24) return L(`${hours} ${hours === 1 ? 'hora' : 'horas'}`, `${hours} ${hours === 1 ? 'hour' : 'hours'}`)
  const days = Math.round(hours / 24)
  return L(`${days} ${days === 1 ? 'dia' : 'dias'}`, `${days} ${days === 1 ? 'day' : 'days'}`)
}

// Past the deadline an answer may rest on a link that expired or a change since: the agent is asked to check.
export function StaleBanner({ id, deadlineAt, createdAt, agentName }: { id: string; deadlineAt: number; createdAt: number; agentName: string }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState(false)
  const [error, setError] = useState('')
  if (Date.now() <= deadlineAt) return null
  const check = (): void => {
    if (busy || asked) return
    setBusy(true)
    setError('')
    askForContext(id, L('Confira se isso ainda vale e atualize o contexto e os links. Se não precisa mais, encerre a pergunta.', 'Check whether this still holds and update the context and links. If it is no longer needed, close the question.')).then(
      () => (setBusy(false), setAsked(true)),
      (e: unknown) => (setError(plain(e) || L('Não consegui pedir agora. Tente de novo.', "I couldn't ask right now. Try again.")), setBusy(false))
    )
  }
  return (
    <div className="ctx-stale" role="status">
      <span>⏳ {L(`Perguntado há ${ago(Date.now() - createdAt)}. Pode estar desatualizado.`, `Asked ${ago(Date.now() - createdAt)} ago. It may be out of date.`)}</span>
      {asked ? (
        <span className="ctx-stale__ok">{L(`✓ ${agentName} vai conferir.`, `✓ ${agentName} will check.`)}</span>
      ) : (
        <button type="button" className="btn btn--sm" disabled={busy} onClick={check}>
          {busy ? L('Enviando…', 'Sending…') : L(`Pedir pro ${agentName} conferir`, `Ask ${agentName} to check`)}
        </button>
      )}
      {error && <span className="note note--error">{error}</span>}
    </div>
  )
}
