import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { L } from '../../../shared/lang'
import { onHold, onTrain } from '../../../shared/board-work'
import { flowOn, saidAt, type BoardNote, type Message, type Task } from '../../../shared/types'
import { agentById, attachedTo, getState, isLeve, isMine, loadTasks, messagesIn, navigate, openCard, openThread, personName, useStore, type State } from '../store'
import { safeUrl } from '../links'
import { isAsked, isQuadro, saidText } from '../../../shared/said'
import { Face, freshReplies, threadLabel } from './RequestRows'
import { ArtifactCard } from './Panel'
import { MeAvatar, Icon, ago, time } from './ui'
import { PersonFace } from './leve/team/bits'
import { localLinkFor } from './LocalLink'

// What the Quadro sent (Message.board) and what a harness sent over MCP (Message.via) read as the same folded card a
// request between agents does (RequestRows.tsx): who sent what to whom, how it stands, the start of what was asked. Opened,
// what a person should read and a way to the thread where it is answered. Inside a thread, the Quadro's messages are
// one quiet line (BoardEvent). The agent still gets the whole text: only the screens read it shorter.

const NO_REPLIES: Message[] = []

// A top-level message the Quadro sent (in a DM or a channel), or one a person's harness sent to an agent's DM, unless it
// was the answer to a question that agent left waiting (that answer reads as a message, where the question is).
export function isBoardRow(s: State, message: Message): boolean {
  if (message.author.kind !== 'person' || message.threadId) return false
  const conv = s.conversations.find((c) => c.id === message.conversationId)
  if (!conv) return false
  if (message.board) return true
  if (!message.via || conv.kind !== 'dm') return false
  const top = messagesIn(s, conv.id).filter((m) => !m.threadId)
  // Answered in text only, the question keeps no link to the answer: it is the one right after it.
  const before = top[top.findIndex((m) => m.id === message.id) - 1]
  return !before?.run?.answeredInText && !top.some((m) => m.run?.answerMessage === message.id)
}

// Tasks are read once for the whole screen: a row that finds them missing asks, never in a loop.
let tasksAskedAt = 0
function ensureTasks(): void {
  const now = Date.now()
  if (getState().tasks !== null || now - tasksAskedAt < 60_000) return
  tasksAskedAt = now
  void loadTasks()
}

// What a person reads of a message sent before notes carried it: the agent-only instructions come off.
// A card of the new board says only which card it is: the rest of its text is for the agent.
const cardOnly = (note: BoardNote | undefined): boolean => !!note?.cardId && note.kind !== 'question' && !note.body?.trim()
const FENCE = /<<<TAREFA\n([\s\S]*?)\nTAREFA>>>/
const TASK_HEAD = /^## (A tarefa|The task)\s*$/m
export function readableBody(message: Message): string {
  if (isAsked(message)) return saidText(message)
  const note = message.board?.body?.trim()
  if (note) return note
  if (!message.board) return message.text
  if (cardOnly(message.board) && message.board.title) return message.board.title
  const fenced = FENCE.exec(message.text)?.[1]
  if (fenced) return fenced.trim()
  const at = TASK_HEAD.exec(message.text)
  return at ? message.text.slice(at.index).trim() : message.text
}

const flat = (s: string): string => s.replace(/^\s*[-*•]\s+/gm, '').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()

type Chip = { tone: string; text: string } | null
const chip = (tone: string, text: string): Chip => ({ tone, text })

// How the last reply ended, when it did not end well: what the card says instead of "answered" or "under way".
function endChip(replies: Message[]): Chip {
  const last = replies.filter((m) => m.author.kind === 'agent' && !!m.run).at(-1)?.run?.status
  if (last === 'failed' || last === 'interrupted' || last === 'limit_reached') return chip('is-warn', L('ui.boardRows.didNotFinish'))
  if (last === 'stopped') return chip('is-warn', L('ui.boardRows.stopped'))
  if (last === 'paused') return chip('', L('ui.boardRows.paused'))
  return null
}

// How the work stands, read from the replies in the thread and, when the task is on my board, from the task itself.
function workChip(note: BoardNote, message: Message, task: Task | undefined, replies: Message[], nameOf: (id?: string) => string, dmAgent: string | undefined, now: number): Chip {
  const mine = replies.filter((m) => m.author.kind === 'agent' && !!m.run)
  const running = mine.some((m) => m.run?.status === 'working')
  const waiting = mine.some((m) => m.run?.status === 'waiting_input' || m.run?.status === 'waiting_approval')
  const answered = mine.some((m) => m.run?.status === 'done') ? chip('is-done', L('ui.boardRows.answered')) : null
  if (note.kind === 'review') {
    if (running) return chip('is-live', L('ui.requestRows.underWay'))
    if (note.outcome === 'passed') return chip('is-done', L('ui.boardRows.approved'))
    if (note.outcome === 'adjust') return chip('is-warn', L('ui.boardRows.askedForChanges'))
    if (note.outcome === 'person') return chip('', L('ui.boardRows.passedToYou'))
    if (note.outcome === 'head') return chip('', L('ui.boardRows.passedToTheBoss'))
    if (waiting) return chip('is-warn', L('ui.requestRows.waitingForAnAnswer'))
    return endChip(replies) ?? answered
  }
  if (running) return chip('is-live', L('ui.requestRows.underWay'))
  if (waiting) return chip('is-warn', L('ui.requestRows.waitingForAnAnswer'))
  if (task) {
    if (task.state === 'done') return chip('is-done', L('ui.requestRows.done'))
    if (!task.state || task.state === 'todo') return chip('', L('ui.boardRows.backToTheQueue'))
    // The work goes on from another message now: this card is one of its earlier steps.
    if (task.workMessageId && task.workMessageId !== message.id)
      return chip('', task.agentId && task.agentId !== dmAgent ? L('ui.boardRows.movedTo', { agent: nameOf(task.agentId) }) : L('ui.boardRows.movedElsewhere'))
    if (task.state === 'review') return task.reviewStage === 'agent' ? chip('is-live', L('ui.boardRows.inReview')) : chip('is-warn', L('ui.boardRows.waitingForYou'))
    if (onTrain(task)) return chip('', L('ui.boardRows.onTheTrain'))
    if (onHold(task, now)) return chip('', L('ui.boardRows.onHold'))
    if (task.reviewNote && (task.reviewRound ?? 0) > 0) return chip('is-warn', L('ui.boardRows.cameBackWithChanges'))
    return endChip(replies) ?? chip('is-live', L('ui.requestRows.underWay'))
  }
  return endChip(replies) ?? answered
}
// The board's own face: three bars, drawn.
export function BoardGlyph({ size = 20 }: { size?: number }): ReactNode {
  return (
    <span className="board-glyph" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <path d="M5 5v13M12 5v8M19 5v10" />
      </svg>
    </span>
  )
}

// The sender's face when a person pressed it (or their harness sent it); the Quadro's own otherwise.
function SenderFace({ message, size }: { message: Message; size: number }): ReactNode {
  const me = useStore((s) => s.me)
  const mine = useStore((s) => isMine(s, message.author))
  const person = message.board?.by === 'person' || isAsked(message) || (!message.board && !!message.via)
  if (!person) return <BoardGlyph size={size} />
  if (mine) return <MeAvatar initials={me.initials} size={size} />
  return message.author.kind === 'person' ? <PersonFace id={message.author.id} size={size} /> : <BoardGlyph size={size} />
}

// The words of a card's head, from who sent it and what it is.
function headWords(message: Message, agent: string, person: string, mine: boolean): string {
  const note = message.board
  if (!note) return mine ? L('ui.boardRows.youAskedAgent', { agent }) : L('ui.boardRows.personAskedAgent', { person, agent })
  if (note.kind === 'question') {
    const title = note.title ?? ''
    return mine ? L('ui.boardRows.youAskedOnCard', { title }) : L('ui.boardRows.personAskedOnCard', { person, title })
  }
  if (note.kind === 'start' && note.by === 'person') return mine ? L('ui.boardRows.youPassedATaskToAgent', { agent }) : L('ui.boardRows.personPassedATaskToAgent', { person, agent })
  if (note.cardId && note.kind === 'start') return L('ui.flow.app.passedCard', { agent })
  if (note.cardId && note.kind === 'again') return L('ui.flow.app.resumedCard', { agent })
  if (note.kind === 'start') return L('ui.boardRows.boardPassedATaskToAgent', { agent })
  if (note.kind === 'again') return L('ui.boardRows.boardResumedATaskWithAgent', { agent })
  if (note.kind === 'review') return L('ui.boardRows.boardAskedAgentForAReview', { agent })
  if (note.kind === 'passed') return L('ui.boardRows.theTaskPassedToAgent', { agent })
  return L('ui.boardRows.boardSentANoteToAgent', { agent })
}

// The card: folded to one line; opened, what was asked and the way to its thread. `plain`: as a thread's own heading,
// always open, with no buttons. `replies`: the thread's messages.
export const BoardRow = memo(function BoardRow({ message, replies = NO_REPLIES, plain = false }: { message: Message; replies?: Message[]; plain?: boolean }): ReactNode {
  const note = message.board
  const agents = useStore((s) => s.agents)
  const task = useStore((s) => (note?.taskId ? s.tasks?.find((t) => t.id === note.taskId) : undefined))
  const addressee = useStore((s) => {
    const conv = s.conversations.find((c) => c.id === message.conversationId)
    const replied = replies.find((m) => m.author.kind === 'agent')?.author
    const id = conv?.kind === 'dm' ? conv.members[0] : replied?.kind === 'agent' ? replied.id : task?.agentId
    return id ? agentById(s, id) : undefined
  })
  const mine = useStore((s) => isMine(s, message.author))
  const person = useStore((s) => (message.author.kind === 'person' ? personName(s, message.author.id).split(' ')[0] ?? '' : ''))
  const you = useStore((s) => s.you)
  const leve = useStore(isLeve)
  const flow = useStore((s) => flowOn(s.settings))
  const threadOpen = useStore((s) => s.panel?.kind === 'thread' && s.panel.id === message.id)
  const seen = useStore((s) => s.threadSeen[message.id] ?? 0)
  const attached = useStore((s) => attachedTo(s, message.id))
  const conversationMessages = useStore((s) => messagesIn(s, message.conversationId))
  const [open, setOpen] = useState(false)
  const links = useMemo(() => ({ a: localLinkFor(message.id) }), [message.id])
  useEffect(() => {
    if (note?.taskId) ensureTasks()
  }, [note?.taskId])

  // What the chips read: the thread's replies, and the agent's top-level answers to this message (older ones answered loose).
  const answers = useMemo(
    () => [...replies, ...conversationMessages.filter((m) => m.author.kind === 'agent' && !m.threadId && m.run?.replyTo === message.id)],
    [replies, conversationMessages, message.id]
  )
  const isReply = (m: Message): boolean => m.author.kind !== 'system' && !isQuadro(m) && m.run?.status !== 'working'
  const done = replies.filter(isReply)
  // Only what is in the thread can be new: an older answer is already read, right below the card.
  const fresh = threadOpen ? 0 : freshReplies(done, you, seen)
  const agentName = addressee?.name ?? L('ui.requestRows.agent')
  const nameOf = (id?: string): string => agents.find((a) => a.id === id)?.name ?? L('ui.requestRows.agent')
  const state = note ? workChip(note, message, task, answers, nameOf, addressee?.id, Date.now()) : replyChip(answers)
  const body = useMemo(() => readableBody(message), [message])
  const title = note?.title ?? task?.title
  const sum = note?.kind === 'review' && title ? (note.from ? L('ui.boardRows.reviewSummary', { title, from: nameOf(note.from) }) : title) : note?.kind === 'question' ? flat(body) : title ?? flat(body) // a question's head already names the card
  const head = headWords(message, agentName, person, mine)
  // The button opens the thread: its label counts the thread's replies only.
  const label = threadLabel(done.length)
  const attachments = attached.length > 0 && (
    <div className="artifacts artifacts--mine">
      {attached.map((a) => (
        <ArtifactCard key={a.id} id={a.id} />
      ))}
    </div>
  )
  const files = attached.length === 0 ? '' : attached.length === 1 ? L('ui.boardRows.oneAttachment') : L('ui.boardRows.manyAttachments', { count: attached.length })
  const ref = flow ? undefined : note?.taskId?.replace(/-/g, '').slice(0, 8).toLowerCase()

  if (plain)
    return (
      <div className="board-lead" data-id={message.id}>
        <span className="request-row__faces" aria-hidden="true">
          <SenderFace message={message} size={20} />
          <span className="request-row__arrow">
            <Icon name="chevron" size={11} />
          </span>
          <Face agent={addressee} size={20} />
        </span>
        <div className="board-lead__main">
          <span className="request-row__who">
            <b>{head}</b>
            {!note && message.via && <span className="board-via">{L('ui.boardRows.byVia', { via: message.via })}</span>}
            <span className="msg__time">{time(saidAt(message))}</span>
            {state && (
              <span className={`request-note__state ${state.tone}`}>
                <i />
                {state.text}
              </span>
            )}
          </span>
          {sum && sum !== body && <p className="board-lead__sum">{sum}</p>}
          <div className="request-row__text md">
            <Markdown urlTransform={safeUrl} remarkPlugins={[remarkGfm]} components={links}>
              {body}
            </Markdown>
          </div>
          {attachments}
        </div>
      </div>
    )

  return (
    <div className={`request-row board-row ${open ? 'is-open' : ''}`} data-id={message.id}>
      <button className="request-row__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="request-row__faces" aria-hidden="true">
          <SenderFace message={message} size={20} />
          <span className="request-row__arrow">
            <Icon name="chevron" size={11} />
          </span>
          <Face agent={addressee} size={20} />
        </span>
        <span className="request-row__main">
          <span className="request-row__who">
            <b>{head}</b>
            {!note && message.via && <span className="board-via">{L('ui.boardRows.byVia', { via: message.via })}</span>}
            <span className="msg__time">{time(saidAt(message))}</span>
            {state && (
              <span className={`request-note__state ${state.tone}`}>
                <i />
                {state.text}
              </span>
            )}
          </span>
          {/* Open, the same words are right below, whole. */}
          {!(open && (flow || cardOnly(note)) && sum === body) && <span className="request-row__sum">{files ? `${sum} ${files}` : sum}</span>}
        </span>
        <span className="request-row__side">
          {fresh > 0 && <span className="request-row__new">{fresh === 1 ? L('ui.requestRows.n1New') : L('ui.requestRows.freshNew', { fresh })}</span>}
          <span className="request-row__when">{ago(message.at)}</span>
          <span className="request-row__chev" aria-hidden="true">
            <Icon name="chevron" size={14} />
          </span>
        </span>
      </button>
      {open && (
        <div className="request-row__body">
          <div className="request-row__text md">
            <Markdown urlTransform={safeUrl} remarkPlugins={[remarkGfm]} components={links}>
              {body}
            </Markdown>
          </div>
          {attachments}
          <div className="request-row__acts">
            <button className="btn btn--primary btn--sm" onClick={() => openThread(message.id)}>
              {label}
            </button>
            {task && (
              <button className="btn btn--sm" onClick={() => navigate({ kind: 'board', task: task.id })}>
                {L('ui.boardRows.seeOnTheBoard')}
              </button>
            )}
            {/* Leve has no board to open it on. */}
            {note?.kind === 'question' && note.cardId && mine && !leve && !flow && (
              <button className="btn btn--sm" onClick={() => navigate({ kind: 'board', card: note.cardId! })}>
                {L('ui.cards.openTheCard')}
              </button>
            )}
            {/* On the new board any card opens, and a task of the old one leads to the card it became. */}
            {flow && !leve && (note?.cardId || note?.taskId) && (
              <button className="btn btn--sm" onClick={() => (note.cardId ? openCard(note.cardId) : navigate({ kind: 'board', task: note.taskId }))}>
                {L('ui.cards.openTheCard')}
              </button>
            )}
            <span className="request-row__hint">{!note && message.via ? L('ui.boardRows.sentThroughVia', { via: message.via }) : ref ? L('ui.boardRows.taskRef', { ref }) : ''}</span>
          </div>
        </div>
      )}
    </div>
  )
})

// A message from a harness has no task to read: only what its replies say.
function replyChip(replies: Message[]): Chip {
  const mine = replies.filter((m) => m.author.kind === 'agent' && !!m.run)
  const end = endChip(replies)
  if (end) return end
  if (mine.some((m) => m.run?.status === 'working')) return chip('is-live', L('ui.requestRows.underWay'))
  if (mine.some((m) => m.run?.status === 'waiting_input' || m.run?.status === 'waiting_approval')) return chip('is-warn', L('ui.requestRows.waitingForAnAnswer'))
  return mine.some((m) => m.run?.status === 'done') ? chip('is-done', L('ui.boardRows.answered')) : null
}

// Inside a thread: what the Quadro (or a click on it) said, as one quiet line. Opens to what a person should read.
export const BoardEvent = memo(function BoardEvent({ message }: { message: Message }): ReactNode {
  const note = message.board!
  const [open, setOpen] = useState(false)
  const mine = useStore((s) => isMine(s, message.author))
  const person = useStore((s) => (message.author.kind === 'person' ? personName(s, message.author.id).split(' ')[0] ?? '' : ''))
  const from = useStore((s) => (note.from ? agentById(s, note.from)?.name : undefined))
  // The agent the task went to, or whose review was asked: the task's own, for a note that names none.
  const toName = useStore((s) => {
    const task = note.taskId ? s.tasks?.find((t) => t.id === note.taskId) : undefined
    const dm = flowOn(s.settings) ? s.conversations.find((c) => c.id === message.conversationId && c.kind === 'dm')?.members[0] : undefined // the new board keeps no task here: whose conversation it is
    const id = (note.kind === 'review' ? task?.reviewerAgentId : task?.agentId) ?? dm
    return id ? agentById(s, id)?.name : undefined
  })
  const links = useMemo(() => ({ a: localLinkFor(message.id) }), [message.id])
  const warn = note.kind === 'adjust'
  const words =
    note.cardId && (note.kind === 'start' || note.kind === 'again')
      ? L(note.kind === 'start' ? 'ui.flow.app.eventPassed' : 'ui.flow.app.eventResumed', { agent: toName ?? L('ui.requestRows.agent') })
      : note.kind === 'start' || note.kind === 'again' || note.kind === 'passed'
      ? L('ui.boardRows.theBoardPassedTheTaskTo', { agent: toName ?? L('ui.requestRows.agent') })
      : note.kind === 'review'
        ? L('ui.boardRows.theBoardAskedAReviewOf', { agent: toName ?? L('ui.requestRows.agent') })
        : note.kind === 'clock'
      ? L('ui.boardRows.theClockRang')
      : note.kind === 'train'
        ? L('ui.boardRows.theTrainLeft')
        : note.kind === 'adjust'
          ? note.by === 'person'
            ? mine
              ? L('ui.boardRows.youAskedForChanges')
              : L('ui.boardRows.personAskedForChanges', { person })
            : from
              ? L('ui.boardRows.agentAskedForChanges', { agent: from })
              : L('ui.boardRows.theReviewAskedForChanges')
          : note.kind === 'nudge'
            ? L('ui.boardRows.theBoardAskedToGoOn')
            : note.kind === 'free'
              ? L('ui.boardRows.theMissingTaskIsReady')
              : note.kind === 'ask'
                ? mine
                  ? L('ui.boardRows.youAskedForTheDelivery')
                  : L('ui.boardRows.personAskedForTheDelivery', { person })
                : L('ui.boardRows.noteFromTheBoard')
  const body = note.body?.trim()
  const line = (
    <>
      <BoardGlyph size={18} />
      <b>{words}</b>
      <span className="msg__time">{time(message.at)}</span>
      {body && (
        <span className={`board-ev__chev ${open ? 'is-open' : ''}`} aria-hidden="true">
          <Icon name="chevron" size={12} />
        </span>
      )}
    </>
  )
  return (
    <div className={`board-ev ${warn ? 'is-warn' : ''}`} data-id={message.id}>
      {body ? (
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {line}
        </button>
      ) : (
        <div className="board-ev__line">{line}</div>
      )}
      {open && body && (
        <div className="board-ev__body md">
          <Markdown urlTransform={safeUrl} remarkPlugins={[remarkGfm]} components={links}>
            {body}
          </Markdown>
        </div>
      )}
    </div>
  )
})
