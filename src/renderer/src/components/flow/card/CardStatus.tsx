// How the work stands: who is on it, their last word, why it isn't moving, and the one thing that can be done about it.
// What the box above already says isn't said again.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowRun } from '../../../../../shared/flow/view'
import { navigate } from '../../../store'
import { card as act, isStopped } from '../cardActions'
import { Face } from '../Face'
import { FlIcon } from '../symbols'
import { Btn, Linked } from '../ui'
import { agoWords } from '../when'
import { runWords, whyWords } from '../words'
import { Clamp } from './bits'
import type { Loaded } from './cx'

export function CardStatus({ x }: { x: Loaded }): ReactNode {
  const { view, card, t, who, now } = x
  if (card.away) return null
  const isMe = (id: string | undefined): boolean => !!id && who(id).me
  const told = (r: FlowRun): boolean => (r.state === 'asked' && isMe(r.to)) || (r.state === 'held' && !!t.mine && (r.why?.why === 'person' || r.why?.why === 'with_person'))
  const runs = (t.runs ?? []).filter((r) => !told(r))
  const last = card.works.find((w) => w.said)

  if (x.settled)
    return (
      <section className="fl-cx-work" aria-label={L('ui.flow.card.progress')}>
        <div className="fl-cx-run">
          <span className="fl-cx-okmark"><FlIcon name="check" size={16} /></span>
          <div>
            <p><b>{t.doneAt ? L('ui.flow.card.finishedWhen', { when: agoWords(t.doneAt, now) }) : L('ui.flow.why.done')}</b></p>
            {last?.said && <Word text={last.said.text} />}
          </div>
        </div>
      </section>
    )
  // A stop holds everyone on the card: with several it is said once, over them.
  const once = runs.length > 1 && runs.every((r) => r.stuck === 'stopped')
  if (runs.length)
    return (
      <section className="fl-cx-work" aria-label={L('ui.flow.card.progress')}>
        {once && <p className="fl-hint">{L('ui.flow.why.stuckStopped')}</p>}
        {runs.map((r) => <Run key={r.agentId} r={r} x={x} bare={once} />)}
      </section>
    )
  const why = t.why
  // "It's with you" and "it's a suggestion" have their own box, with what to do.
  const said = why && !(why.why === 'suggested' || ((why.why === 'with_person' || why.why === 'person') && (t.mine || isMe(why.who)))) ? whyWords(why, { view, tile: t, who }) : undefined
  const start = card.can.start && !t.mine && !t.you && !t.suggestedBy // while a person is waited for, there is nothing to start
  if (!said && !start) return null
  return (
    <section className="fl-cx-work" aria-label={L('ui.flow.card.progress')}>
      <div className="fl-cx-run">
        <span className="fl-cx-waitmark"><FlIcon name="hourglass" size={15} /></span>
        <div><p>{said ?? L('ui.flow.card.notStarted')}</p></div>
        {start && <Btn small run={() => act.start(view, t)}>{isStopped(t) ? L('ui.flow.card.carryOn') : L('ui.flow.card.start')}</Btn>}
      </div>
    </section>
  )
}

const Word = ({ text }: { text: string }): ReactNode => (
  <div className="fl-cx-word">
    <Clamp max={66}><p className="fl-text-ro"><Linked text={text} /></p></Clamp>
  </div>
)

function Run({ r, x, bare }: { r: FlowRun; x: Loaded; bare: boolean }): ReactNode {
  const { view, card, t, who, now } = x
  const agent = who(r.agentId)
  const work = card.works.find((w) => w.agentId === r.agentId)
  const ask = card.asks.find((a) => a.agentId === r.agentId && !a.mine)
  const open = work?.open
  const said = ask ? undefined : work?.said
  const word = ask?.text ?? said?.text
  const button =
    r.state === 'working' || (r.state === 'waiting' && card.can.stop)
      ? card.can.stop && <Btn small run={() => act.stop(view, t)}>{L('ui.flow.card.halt')}</Btn>
      : x.edits && r.state === 'stuck'
        ? <Btn small run={() => act.start(view, t, r.agentId)}>{r.stuck === 'stopped' ? L('ui.flow.card.carryOn') : L('ui.flow.card.goOn')}</Btn>
        : card.can.start && (r.state === 'next' || r.state === 'held' || r.state === 'resting')
          ? <Btn small run={() => act.start(view, t, r.agentId)}>{L('ui.flow.card.start')}</Btn>
          : null
  return (
    <div className={`fl-cx-run is-${r.state}`}>
      <Face who={agent} size={36} busy={r.state === 'working'} />
      <div>
        <p><b>{agent.name}</b>{!bare && <> <span className="fl-cx-state">{runWords(r, { who, now, view, tile: t })}</span></>}</p>
        {word && <Word text={word} />}
        {(said || open) && <p className="fl-cx-run-f">{said && <small>{agoWords(said.at, now)}</small>}{open && <button type="button" className="fl-link" onClick={() => navigate({ kind: 'conversation', id: open.conversationId, message: open.messageId })}>{L('ui.flow.card.openTalk')}</button>}</p>}
      </div>
      {button}
    </div>
  )
}
