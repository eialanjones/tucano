// A card's conversation. What its owner writes is asked of an agent, as a message in their DM, in the card's own
// thread there; the answers are that thread's replies, read live from the store. Older notes were never sent to anyone.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { L } from '../../../../shared/lang'
import { whoAnswers } from '../../../../shared/card-talk'
import { MAX_CARD_NOTE, type CardNote } from '../../../../shared/cards'
import { readable } from '../../../../shared/reading'
import { saidAt, type Message, type Task } from '../../../../shared/types'
import { isQuadro, saidText } from '../../../../shared/said'
import { amAdmin, loadThread, navigate, openThread, updateSettings, useLiveText, useStore, type Agent } from '../../store'
import { ReplyText } from '../Conversation'
import { ago } from '../ui'
import { addNote, removeNote } from './actions'
import type { Board, CardView } from './model'
import { CqIcon, Face, fit } from './ui'
import type { CardsData } from './useCards'
import { MentionList, WhoAnswers, mentionAt, mentionHits } from './WhoAnswers'

type See = (threadId: string, agentId: string | undefined) => void
interface Asked {
  id: string // the message's
  at: number
  words: string
  agentId: string
  threadId: string
}
type Item = { key: string; at: number } & ({ kind: 'note'; note: CardNote } | { kind: 'mine'; words: string; by: string } | { kind: 'reply'; m: Message })
// How the last question of a thread stands.
type Stand = 'loading' | 'lost' | 'queued' | 'working' | 'retrying' | 'needs' | 'waiting' | 'failed' | 'stopped' | 'limit' | 'told' | 'answered'
interface State {
  stand: Stand
  q: Asked
  error?: string
}

// Old threads may not be in the store: each is read once while the card is open.
export function useThreads(ids: string[]): { read: Set<string>; again: (id: string) => void } {
  const asked = useRef(new Set<string>())
  const [read, setRead] = useState(new Set<string>())
  const [round, setRound] = useState(0)
  const key = ids.join(' ')
  useEffect(() => {
    for (const id of ids) {
      if (asked.current.has(id)) continue
      asked.current.add(id)
      void loadThread(id).then(() => setRead((s) => new Set(s).add(id)))
    }
  }, [key, round])
  const again = (id: string): void => {
    asked.current.delete(id)
    setRead((s) => new Set([...s].filter((x) => x !== id)))
    setRound((n) => n + 1)
  }
  return { read, again }
}

function standOf(reply: Message | undefined, you: string): Omit<State, 'q'> {
  const run = reply?.run
  if (!run) return { stand: 'queued' }
  if (run.status === 'working') return { stand: 'working' }
  if (run.status === 'waiting_input' || run.status === 'waiting_approval') return { stand: run.askedTo && run.askedTo !== you ? 'waiting' : 'needs' }
  if (run.status === 'failed' && run.retryAt && run.retryAt > Date.now()) return { stand: 'retrying' }
  if (run.status === 'failed' || run.status === 'interrupted' || run.status === 'limit_reached') return { stand: 'failed', ...(run.error ? { error: run.error } : {}) }
  if (run.status === 'stopped') return { stand: 'stopped' }
  if (run.status === 'paused') return { stand: 'limit' } // the per-reply budget
  return { stand: 'answered' }
}

// The list by time, and how each thread's last question stands, shown under the last thing that answers it.
function useTalk(b: Board, v: CardView): { items: Item[]; states: Map<string, State>; latest: State | undefined; again: (id: string) => void } {
  const messages = useStore((s) => s.messages)
  const asked = v.notes.filter((n) => n.agentId && n.messageId)
  const threadIds = v.foreign ? [] : [...new Set(asked.map((n) => n.threadId ?? n.messageId!))]
  const { read, again } = useThreads(threadIds)

  const threads = new Map<string, Message[]>(threadIds.map((id) => [id, []]))
  const byId = new Map<string, Message>()
  if (threads.size)
    for (const list of Object.values(messages))
      for (const m of list) {
        const thread = threads.get(m.threadId ?? m.id)
        if (thread) (thread.push(m), byId.set(m.id, m))
      }

  const noted = new Set(asked.map((n) => n.messageId!))
  const items: Item[] = v.notes.map((n) => ({ key: n.messageId ?? n.id, at: (n.messageId && byId.get(n.messageId)?.at) || n.at, kind: 'note', note: n }))
  const states = new Map<string, State>()
  let latest: State | undefined
  for (const [threadId, list] of threads) {
    const notes = asked.filter((n) => (n.threadId ?? n.messageId) === threadId)
    const agentId = notes[0]!.agentId!
    const questions: Asked[] = notes.map((n) => ({ id: n.messageId!, at: byId.get(n.messageId!)?.at ?? n.at, words: n.text, agentId, threadId }))
    const replies: Message[] = []
    for (const m of list) {
      if (m.author.kind === 'agent' && !m.run?.contextTurn) {
        replies.push(m)
        items.push({ key: m.id, at: m.at, kind: 'reply', m })
      } else if (m.author.kind === 'person' && !isQuadro(m) && !noted.has(m.id)) {
        // Written straight in the DM's thread.
        const words = saidText(m)
        questions.push({ id: m.id, at: m.at, words, agentId, threadId })
        items.push({ key: m.id, at: m.at, kind: 'mine', words, by: m.author.id })
      }
    }
    const q = questions.sort((x, y) => x.at - y.at).at(-1)!
    // Sent while its agent was still replying there, a question is steered into that reply, which began before it:
    // any reply at work counts, and so does one that ended after the question (saidAt).
    const answering = replies.sort((x, y) => x.at - y.at).filter((m) => m.run?.status === 'working' || m.run?.replyTo === q.id || saidAt(m) >= q.at)
    const reply = answering.findLast((m) => m.run?.status === 'working') ?? answering.at(-1)
    // The app's own line in the thread (the agent is studying, or could not run) stands in for a reply.
    const line = !reply && list.filter((m) => m.author.kind === 'system' && m.at >= q.at).at(-1)
    const state: State = !byId.has(threadId) ? { q, stand: read.has(threadId) ? 'lost' : 'loading' } : line ? { q, stand: 'told', error: line.text } : { q, ...standOf(reply, b.you) }
    // Under whichever is last of the two: a reply the question was steered into sits above it.
    states.set(reply && reply.at >= q.at ? reply.id : q.id, state)
    // Something they asked back stays open, whatever was asked since: it keeps its line and its button.
    for (const m of replies) if (m !== reply && (m.run?.status === 'waiting_input' || m.run?.status === 'waiting_approval')) states.set(m.id, { q, ...standOf(m, b.you) })
    if (!latest || q.at > latest.q.at) latest = state
  }
  items.sort((x, y) => x.at - y.at)
  return { items, states, latest, again }
}

function Line({ id, name, at, data, mine, onDelete, children }: { id: string; name: string; at: number; data: CardsData; mine?: boolean; onDelete?: () => void; children: ReactNode }): ReactNode {
  return (
    <div className={`cq-note ${mine ? 'is-mine' : ''}`}>
      <Face id={id} data={data} size={24} />
      <div>
        <b>{name}</b>
        <small>{ago(at)}</small>
        {onDelete && <button type="button" className="cq-link cq-del" onClick={onDelete}>{L('ui.cards.delete')}</button>}
        {children}
      </div>
    </div>
  )
}

// `last`: the newest answer is read whole, never cut in the middle of its steps.
function Reply({ m, data, last, onSee, onExpand }: { m: Message; data: CardsData; last: boolean; onSee: () => void; onExpand: () => void }): ReactNode {
  const live = m.run?.status === 'working'
  const said = useLiveText(m, live ? 150 : 0)
  const [open, setOpen] = useState(live) // one that was read as it came stays open
  const text = readable(said).trim() || (m.run?.question ?? '')
  const files = !!m.run?.artifactIds?.length
  if (!text && m.run?.status !== 'done') return null
  const long = !live && !last && (text.length > 420 || text.split('\n').length > 8)
  return (
    <Line id={m.author.kind === 'agent' ? m.author.id : ''} name={m.author.kind === 'agent' ? data.name(m.author.id) : ''} at={m.at} data={data}>
      {text && (
        <div className={`md cq-reply ${long && !open ? 'is-cut' : ''}`}>
          <ReplyText text={text} />
        </div>
      )}
      {long && <button type="button" className="cq-link" aria-expanded={open} onClick={() => (onExpand(), setOpen(!open))}>{open ? L('ui.cards.showLess') : L('ui.cards.readAll')}</button>}
      {(files || !text) && <button type="button" className="cq-link" onClick={onSee}>{L('ui.cards.seeAnswerInTalk')}</button>}
    </Line>
  )
}

function Standing({ s, data, held, onSee, onAsk, onLoad }: { s: State; data: CardsData; held: boolean; onSee: () => void; onAsk: () => void; onLoad: () => void }): ReactNode {
  if (s.stand === 'answered') return null
  if (s.stand === 'told') return <p className="cq-stand is-told">{s.error}</p>
  const bad = s.stand === 'failed' || s.stand === 'lost'
  return (
    <div className={`cq-stand is-${s.stand} ${bad ? 'is-bad' : ''}`}>
      {(s.stand === 'working' || s.stand === 'loading') && <i aria-hidden="true" />}
      <span>{standWords(s, data)}</span>
      {s.error && <small>{s.error}</small>}
      {s.stand === 'failed' && !s.error && <small>{L('ui.cards.somethingWentWrong')}</small>}
      {(s.stand === 'needs' || s.stand === 'waiting' || s.stand === 'limit' || s.stand === 'retrying') && (
        <button type="button" className={`cq-btn is-sm ${s.stand === 'needs' ? 'is-ink' : ''}`} onClick={onSee}>{L('ui.cards.openConversation')}</button>
      )}
      {(s.stand === 'failed' || s.stand === 'stopped') && <button type="button" className="cq-btn is-sm" disabled={held} onClick={onAsk}>{L('ui.cards.askAgain')}</button>}
      {s.stand === 'lost' && <button type="button" className="cq-btn is-sm" onClick={onLoad}>{L('ui.cards.tryAgain')}</button>}
    </div>
  )
}

function standWords(s: State, data: CardsData): string {
  const name = data.first(s.q.agentId)
  if (s.stand === 'told') return s.error ?? ''
  if (s.stand === 'working') return L('ui.cards.isAnswering', { name })
  if (s.stand === 'queued') return L('ui.cards.answersWhenCan', { name })
  if (s.stand === 'retrying') return L('ui.cards.retryingSoon', { name })
  if (s.stand === 'needs') return L('ui.cards.nameNeedsYou', { name })
  if (s.stand === 'waiting') return L('ui.cards.waitsForAnswer', { name })
  if (s.stand === 'failed') return L('ui.cards.couldntAnswer', { name })
  if (s.stand === 'stopped') return L('ui.cards.answerStopped')
  if (s.stand === 'limit') return L('ui.cards.hitLimit', { name })
  if (s.stand === 'loading') return L('ui.cards.loadingAnswer')
  if (s.stand === 'lost') return L('ui.cards.couldntLoadAnswer')
  return L('ui.cards.nameAnswered', { name })
}

// Keeps the end in view, unless the person scrolled up to read.
function useStickToEnd(): { list: RefObject<HTMLDivElement | null>; inner: RefObject<HTMLDivElement | null>; stick: RefObject<boolean>; onScroll: () => void } {
  const list = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useEffect(() => {
    const el = list.current!
    const end = (): void => {
      if (stick.current) el.scrollTop = el.scrollHeight
    }
    // Both: the words grow as they come, and on a narrow screen the pane has no size until it is chosen.
    const watch = new ResizeObserver(end)
    watch.observe(el)
    watch.observe(inner.current!)
    return () => watch.disconnect()
  }, [])
  // Only going up lets go of the end: the words may have grown since the scroll this event tells of.
  const top = useRef(0)
  const onScroll = (): void => {
    const el = list.current!
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) stick.current = true
    else if (el.scrollTop < top.current) stick.current = false
    top.current = el.scrollTop
  }
  return { list, inner, stick, onScroll }
}

// One chip per agent working on the card, on the work they are doing now.
function TalkWith({ v, data }: { v: CardView; data: CardsData }): ReactNode {
  const conversations = useStore((s) => s.conversations)
  const now = (t: Task): number => (t.state === 'doing' || t.state === 'review' ? 0 : 1)
  const of = new Map<string, Task>()
  for (const t of [...v.tasks].sort((x, y) => now(x) - now(y))) if (t.agentId && t.workMessageId && t.state !== 'done' && !of.has(t.agentId)) of.set(t.agentId, t)
  const see = (t: Task): void => {
    const card = data.talk.find((c) => c.requestId === t.workMessageId || c.threadId === t.workMessageId || c.id === t.workMessageId)
    const conversationId = card?.conversationId ?? t.conversationId ?? conversations.find((c) => c.kind === 'dm' && c.members.includes(t.agentId ?? ''))?.id
    if (!conversationId) return
    navigate({ kind: 'conversation', id: conversationId, message: card?.threadId ?? t.workMessageId })
    if (card?.threadId) openThread(card.threadId)
  }
  if (!of.size) return null
  return (
    <div className="cq-talk-with">
      {[...of].map(([agentId, t]) => (
        <button key={agentId} type="button" className="cq-chip" onClick={() => see(t)}>
          <Face id={agentId} data={data} size={18} />
          <span>{L('ui.cards.seeConversationWithName', { name: data.first(agentId) })}</span>
        </button>
      ))}
    </div>
  )
}

function Compose({ v, data, onSent }: { v: CardView; data: CardsData; onSent: () => void }): ReactNode {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [picked, setPicked] = useState<string | undefined>()
  const [shut, setShut] = useState<number | null>(null) // the "@" whose list was closed with Esc
  const [sel, setSel] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const paused = useStore((s) => !!s.settings.paused)
  const admin = useStore(amAdmin)
  useEffect(() => fit(area.current), [text])

  const answerer = whoAnswers({ text, ...(picked ? { picked } : {}), notes: v.notes, tasks: v.tasks, agents: data.team })
  const at = mentionAt(text, caret)
  const hits = at && at.start !== shut ? mentionHits(data.team, at.query) : []
  const active = Math.min(sel, hits.length - 1)
  const write = (next: string, pos: number): void => {
    setText(next)
    setCaret(pos)
    setError('')
    requestAnimationFrame(() => area.current?.setSelectionRange(pos, pos))
  }
  const pickInText = (a: Agent): void => {
    if (!at) return
    const head = `${text.slice(0, at.start)}@${a.handle} `
    setPicked(a.id)
    write(head + text.slice(caret), head.length)
    area.current?.focus()
  }
  // Chosen on the button: a handle already written would still win, so it is changed too.
  const pick = (a: Agent): void => {
    setPicked(a.id)
    const named = answerer?.why === 'mention' ? data.agents.get(answerer.agentId)?.handle : undefined
    if (!named || named === a.handle) return
    const next = text.replace(new RegExp(`(^|[^\\w@])@${named}\\b`, 'i'), `$1@${a.handle}`)
    write(next, next.length)
  }
  const send = async (): Promise<void> => {
    const words = text.trim()
    if (!words || sending || paused || !answerer) return
    setSending(true)
    setError('')
    onSent()
    const failed = await addNote(v, words, answerer.agentId)
    setSending(false)
    if (failed) return setError(failed)
    setText((t) => (t.trim() === words ? '' : t))
    setPicked(undefined)
  }
  return (
    <div className="cq-ask">
      {paused && (
        <div className="cq-paused" role="status">
          <span>{L('ui.cards.agentsPausedNothingSent')}</span>
          {admin ? <button type="button" className="cq-btn is-sm" onClick={() => void updateSettings({ paused: false })}>{L('ui.cards.resumeAgents')}</button> : <small>{L('ui.cards.adminCanResume')}</small>}
        </div>
      )}
      <WhoAnswers agentId={answerer?.agentId} data={data} onPick={pick} />
      <div className="cq-ask-field">
        {hits.length > 0 && <MentionList id="cq-at" hits={hits} sel={active} data={data} onPick={pickInText} />}
        <form className="cq-compose" onSubmit={(e) => (e.preventDefault(), void send())}>
          <textarea
            ref={area}
            rows={1}
            value={text}
            maxLength={MAX_CARD_NOTE}
            placeholder={L('ui.cards.askAboutThisCard')}
            aria-label={L('ui.cards.askAboutThisCard')}
            aria-autocomplete="list"
            aria-controls={hits.length ? 'cq-at' : undefined}
            aria-activedescendant={hits.length ? `cq-at-${active}` : undefined}
            {...(hits.length ? { 'data-own-esc': true } : {})}
            onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart), setSel(0), setShut(null), setError(''))}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onBlur={() => at && setShut(at.start)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (hits.length) {
                if (e.key === 'ArrowDown') return void (e.preventDefault(), setSel((active + 1) % hits.length))
                if (e.key === 'ArrowUp') return void (e.preventDefault(), setSel((active + hits.length - 1) % hits.length))
                if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) return void (e.preventDefault(), pickInText(hits[active]!))
                if (e.key === 'Escape') return void (e.preventDefault(), e.stopPropagation(), setShut(at!.start))
              }
              if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void send())
            }}
          />
          <button className="cq-send" aria-label={L('ui.cards.send')} disabled={sending || paused || !answerer || !text.trim()}><CqIcon name="send" /></button>
        </form>
      </div>
      {sending && <p className="cq-ask-note" role="status">{L('ui.cards.sendingQuestion')}</p>}
      {error && <p className="cq-ask-note is-bad" role="alert">{error}</p>}
      {!answerer && !!data.team.length && !!text.trim() && <p className="cq-ask-note" role="status">{L('ui.cards.chooseWhoToSend')}</p>}
    </div>
  )
}

export function CardTalk({ b, v, data }: { b: Board; v: CardView; data: CardsData }): ReactNode {
  const { items, states, latest, again } = useTalk(b, v)
  const conversations = useStore((s) => s.conversations)
  const messages = useStore((s) => s.messages)
  const paused = useStore((s) => !!s.settings.paused)
  const { list, inner, stick, onScroll } = useStickToEnd()
  const [asking, setAsking] = useState(false)
  const first = useMemo(() => whoAnswers({ notes: v.notes, tasks: v.tasks, agents: data.team }), [v.notes, v.tasks, data.team])
  const see: See = (threadId, agentId) => {
    const root = Object.values(messages).flat().find((m) => m.id === threadId)
    const conversationId = root?.conversationId ?? conversations.find((c) => c.kind === 'dm' && c.members.includes(agentId ?? ''))?.id
    if (!conversationId) return
    navigate({ kind: 'conversation', id: conversationId, message: threadId })
    openThread(threadId)
  }
  const askAgain = async (q: Asked): Promise<void> => {
    if (asking) return
    setAsking(true)
    stick.current = true
    await addNote(v, q.words, q.agentId, true)
    setAsking(false)
  }
  const newest = items.findLast((it) => it.kind === 'reply')
  const under = (id: string): ReactNode => {
    const s = states.get(id)
    return s && <Standing s={s} data={data} held={asking || paused} onSee={() => see(s.q.threadId, s.q.agentId)} onAsk={() => void askAgain(s.q)} onLoad={() => again(s.q.threadId)} />
  }
  return (
    <aside className="cq-talk">
      <h3>{L('ui.cards.conversation')}</h3>
      <TalkWith v={v} data={data} />
      <div className="cq-talk-list" ref={list} onScroll={onScroll}>
        <div ref={inner}>
          {!items.length && <p className="cq-empty">{v.foreign ? L('ui.cards.notesStayWithOwner') : first ? L('ui.cards.talkEmpty', { name: data.first(first.agentId) }) : L('ui.cards.talkEmptyChoose')}</p>}
          {items.map((it) => (
            <div key={it.key}>
              {it.kind === 'reply' ? (
                <Reply m={it.m} data={data} last={it === newest} onSee={() => see(it.m.threadId ?? it.m.id, it.m.author.kind === 'agent' ? it.m.author.id : undefined)} onExpand={() => (stick.current = false)} />
              ) : (
                <Line
                  id={it.kind === 'note' ? it.note.by : it.by}
                  name={(it.kind === 'note' ? it.note.by : it.by) === b.you ? L('ui.cards.you') : data.name(it.kind === 'note' ? it.note.by : it.by)}
                  at={it.at}
                  data={data}
                  mine={(it.kind === 'note' ? it.note.by : it.by) === b.you}
                  // Only a plain note can go: a question already sent can't be taken back from its agent.
                  {...(it.kind === 'note' && !it.note.messageId && it.note.by === b.you ? { onDelete: () => removeNote(it.note.id) } : {})}
                >
                  <p className="cq-said">{it.kind === 'note' ? it.note.text : it.words}</p>
                </Line>
              )}
              {under(it.key)}
            </div>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">{latest && latest.stand !== 'loading' ? standWords(latest, data) : ''}</p>
      {!v.foreign && <Compose v={v} data={data} onSent={() => (stick.current = true)} />}
    </aside>
  )
}
