// What each agent is doing on a card, in the words of its subtask, and that work's conversation read right there: going to
// another page to see it would lose the card.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { isQuadro, saidText } from '../../../../shared/said'
import type { Message, Task } from '../../../../shared/types'
import { loadThread, navigate, openThread, useStore } from '../../store'
import { ago } from '../ui'
import { addNote } from './actions'
import { Line, Reply } from './CardTalk'
import { standing, whyText, type Board, type CardView } from './model'
import { CqIcon, Face, fit } from './ui'
import type { CardsData } from './useCards'

const SHOWN = 3
const LAST = 12 // messages shown of a long conversation, before "see the earlier ones"

// One per conversation: a batch an agent took is one. What moves now comes first.
export function worksOf(b: Board, v: CardView): Task[] {
  const rank = { you: 0, doing: 1, check: 2, wait: 3, later: 4, todo: 5, done: 6 }
  const seen = new Set<string>()
  return v.tasks
    .filter((t) => t.agentId && t.workMessageId && t.state !== 'done')
    .sort((x, y) => rank[standing(b, x)] - rank[standing(b, y)] || (y.progress?.at ?? 0) - (x.progress?.at ?? 0))
    .filter((t) => !seen.has(t.workMessageId!) && !!seen.add(t.workMessageId!))
}

export function WorkList({ b, v, data, onOpen }: { b: Board; v: CardView; data: CardsData; onOpen: (taskId: string) => void }): ReactNode {
  const [all, setAll] = useState(false)
  const [chose, setChose] = useState<boolean | null>(null)
  const works = worksOf(b, v)
  const open = chose ?? !v.notes.length // once there is a talk, it gets the room
  if (!works.length) return null
  return (
    <section className="cq-works" aria-label={L('ui.cards.worksTitle')}>
      <h4>
        <button type="button" aria-expanded={open} onClick={() => setChose(!open)}><CqIcon name="chev" size={13} />{L('ui.cards.worksTitle')}<span>{works.length}</span></button>
      </h4>
      {open && <ul>
        {(all ? works : works.slice(0, SHOWN)).map((t) => {
          const why = whyText(b, t, data.first)
          const at = standing(b, t)
          const busy = at === 'doing'
          return (
            <li key={t.id}>
              <button type="button" onClick={() => onOpen(t.id)}>
                <Face id={t.agentId} data={data} size={26} busy={busy} />
                <span>
                  <b>{t.title}</b>
                  <small className={why?.warn || at === 'you' ? 'is-warn' : ''}>{[data.first(t.agentId!), why?.text ?? (busy ? L('ui.cards.workingOnIt') : at === 'you' ? L('ui.cards.waitsYou') : ''), t.progress?.at ? ago(t.progress.at) : ''].filter(Boolean).join(' · ')}</small>
                </span>
                <CqIcon name="chev" size={15} />
              </button>
            </li>
          )
        })}
      </ul>}
      {open && works.length > SHOWN && <button type="button" className="cq-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? L('ui.cards.showLess') : L('ui.cards.seeOthers', { n: works.length - SHOWN })}</button>}
    </section>
  )
}

export function WorkTalk({ b, v, t, data, onBack }: { b: Board; v: CardView; t: Task; data: CardsData; onBack: () => void }): ReactNode {
  const messages = useStore((s) => s.messages)
  const paused = useStore((s) => !!s.settings.paused)
  const [read, setRead] = useState<string | null>(null) // the thread that was read
  const [all, setAll] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const id = t.workMessageId!
  const every = Object.values(messages).flat()
  const start = every.find((m) => m.id === id)
  // Work begun in the middle of a thread is told in that thread: its first message is asked for once this one is here.
  const root = start?.threadId ?? id
  useEffect(() => {
    let alive = true
    void loadThread(root).then(() => alive && setRead(root))
    return () => {
      alive = false
    }
  }, [root])
  const said = every
    .filter((m) => (m.id === root || m.threadId === root) && (m.author.kind === 'agent' ? !m.run?.contextTurn : m.author.kind === 'person' && !isQuadro(m)))
    .sort((x, y) => x.at - y.at)
  const loading = !said.length && read !== root
  const shown = all ? said : said.slice(-LAST)
  const newest = said.findLast((m) => m.author.kind === 'agent')
  const working = newest?.run?.status === 'working'
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [loading, newest?.id])
  useEffect(() => fit(area.current), [text])
  const name = data.first(t.agentId!)
  const whole = (): void => {
    const conversationId = (start ?? newest)?.conversationId ?? t.conversationId
    if (!conversationId) return
    navigate({ kind: 'conversation', id: conversationId, message: root })
    openThread(root)
  }
  // Asked in the card's own conversation, about this subtask: there the agent answers without its work being touched.
  const ask = async (): Promise<void> => {
    const words = text.trim()
    if (!words || sending || paused) return
    setSending(true)
    setError('')
    const failed = await addNote(v, L('ui.cards.aboutWork', { title: t.title, words }), t.agentId!)
    setSending(false)
    if (failed) setError(failed)
    else onBack()
  }
  const line = (m: Message): ReactNode => {
    const by = 'id' in m.author ? m.author.id : ''
    return m.author.kind === 'agent' ? (
      <Reply key={m.id} m={m} data={data} last={m === newest} onSee={whole} onExpand={() => {}} />
    ) : (
      <Line key={m.id} id={by} name={by === b.you ? L('ui.cards.you') : data.name(by)} at={m.at} data={data} mine={by === b.you}>
        <p className="cq-said">{saidText(m)}</p>
      </Line>
    )
  }
  return (
    <aside className="cq-talk cq-work">
      <header>
        <button type="button" className="cq-btn is-ghost is-sm cq-work-back" autoFocus onClick={onBack}><CqIcon name="chev" size={15} />{L('ui.cards.backToTalk')}</button>
        <div>
          <Face id={t.agentId} data={data} size={26} busy={working} />
          <b>{t.title}</b>
        </div>
      </header>
      <div className="cq-talk-list" ref={list}>
        {loading ? <div className="cq-skel-list" aria-busy="true" aria-label={L('ui.cards.loading')}><i /><i /><i /></div> : !said.length ? <p className="cq-empty">{L('ui.cards.workSaidNothing', { name })}</p> : null}
        {said.length > shown.length && <button type="button" className="cq-link cq-work-more" onClick={() => setAll(true)}>{L('ui.cards.seeEarlier', { n: said.length - shown.length })}</button>}
        {shown.map(line)}
        {working && <div className="cq-stand is-working"><i aria-hidden="true" /><span>{L('ui.cards.nameIsWorking', { name })}</span></div>}
        {said.length > 0 && <button type="button" className="cq-link" onClick={whole}>{L('ui.cards.openWhole')}</button>}
      </div>
      <div className="cq-ask">
        <form className="cq-compose" onSubmit={(e) => (e.preventDefault(), void ask())}>
          <textarea ref={area} rows={1} value={text} maxLength={1500} placeholder={L('ui.cards.askNameAboutThis', { name })} aria-label={L('ui.cards.askNameAboutThis', { name })} onChange={(e) => (setText(e.target.value), setError(''))} onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), void ask())
          }} />
          <button className="cq-send" aria-label={L('ui.cards.send')} disabled={sending || paused || !text.trim()}><CqIcon name="send" /></button>
        </form>
        {(error || paused) && <p className={`cq-ask-note ${error ? 'is-bad' : ''}`} role={error ? 'alert' : 'status'}>{error || L('ui.cards.agentsPausedNothingSent')}</p>}
      </div>
    </aside>
  )
}
