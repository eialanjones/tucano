// Who is putting the card together with the person: what was said, one question with its answers ready, a field to ask,
// and how an agent's answer is going (live, waiting on the person, or failed).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TEXT, type CardDraftState } from '../../../../shared/cards'
import { runStep } from '../../board'
import { getState, navigate, openThread, useStore } from '../../store'
import { useThreads } from './CardTalk'
import { CqIcon, fit } from './ui'

export interface Helper {
  id: string // '': the app
  name: string
  face: (size: number, busy?: boolean) => ReactNode
}

// The reply it is working on, to stop it.
export const liveReply = (draft: CardDraftState | null): string | undefined =>
  draft?.threadId ? Object.values(getState().messages).flat().findLast((x) => x.threadId === draft.threadId && x.author.kind === 'agent' && x.run?.status === 'working')?.id : undefined
// What the agent is doing right now, read off its reply in the draft's thread.
export function useLive(draft: CardDraftState | null): string | undefined {
  const messages = useStore((s) => s.messages)
  const id = draft?.stand === 'working' ? draft.threadId : undefined
  useThreads(id ? [id] : [])
  if (!id) return undefined
  for (const list of Object.values(messages)) {
    const m = list.findLast((x) => (x.threadId ?? x.id) === id && x.author.kind === 'agent' && x.run?.status === 'working')
    if (m) return runStep(m.run)
  }
  return undefined
}

export function seeConversation(draft: CardDraftState): void {
  if (!draft.conversationId) return
  navigate({ kind: 'conversation', id: draft.conversationId, ...(draft.threadId ? { message: draft.threadId } : {}) })
  if (draft.threadId) openThread(draft.threadId)
}

// The first answer of an agent takes longer: it reads what it knows first.
export const isFirst = (draft: CardDraftState | null): boolean => !!draft?.helper && !draft.said.some((s) => s.by === 'helper' && s.agentId === draft.helper)

export function Talk({ draft, helper, asking, onAsk, onRetry, onHelper, onSee, onStop }: { draft: CardDraftState; helper: Helper; asking: { words?: string } | null; onAsk: (text: string) => Promise<boolean>; onRetry: () => void; onHelper: (el: Element) => void; onSee: () => void; onStop: () => void }): ReactNode {
  const [text, setText] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const live = useLive(draft)
  const working = !!asking || draft.stand === 'working'
  const said = draft.said
  const lastMine = said.findLast((s) => s.by === 'me')
  const pending = asking?.words && lastMine?.text !== asking.words ? asking.words : ''
  const last = said.at(-1)
  const options = !working && !pending && last?.by === 'helper' ? (last.options ?? []) : []
  useEffect(() => fit(field.current), [text])
  useEffect(() => {
    const el = end.current
    if (el) el.scrollTop = el.scrollHeight
  }, [said.length, working, draft.stand])
  const send = (): void => {
    const was = text
    if (working || !was.trim()) return
    setText('')
    // Back in the field only when it didn't even get into the talk.
    void onAsk(was.trim()).then((ok) => !ok && setText((now) => now || was))
  }
  return (
    <aside className="cq-nc-talk">
      <button type="button" className="cq-nc-with" aria-haspopup="menu" disabled={working} onClick={(e) => onHelper(e.currentTarget)}>{helper.face(26, working)}<b>{L('ui.newCard.withName', { name: helper.name })}</b><CqIcon name="chev" size={13} /></button>
      <div className="cq-nc-says" ref={end} aria-live="polite">
        {said.map((t, i) => <div key={i} className={`is-${t.by}`}><p>{t.text}</p>{t.question && <p className="is-ask">{t.question}</p>}</div>)}
        {pending && <div className="is-me"><p>{pending}</p></div>}
        {working && (
          <div className="cq-nc-live">
            <p className="is-wait">{L('ui.newCard.changing', { name: helper.name })}</p>
            {live && <small>{live}</small>}
            {isFirst(draft) && <small>{L('ui.newCard.firstTakesLonger', { name: helper.name })}</small>}
            {draft.helper && !asking && <button type="button" className="cq-link" onClick={onStop}>{L('ui.newCard.stop')}</button>}
          </div>
        )}
        {options.length > 0 && <div className="cq-nc-opts">{options.map((o) => <button key={o} type="button" className="cq-chip" onClick={() => void onAsk(o)}>{o}</button>)}</div>}
      </div>
      {draft.stand === 'needs' && !asking && (
        <div className="cq-nc-state" role="status">
          <span>{L('ui.newCard.needsYou', { name: helper.name })}</span>
          <button type="button" className="cq-btn is-sm is-ink" onClick={onSee}>{L('ui.cards.openConversation')}</button>
        </div>
      )}
      {draft.stand === 'failed' && !working && (
        <div className="cq-nc-state is-bad" role="alert">
          <span>{draft.error || L('ui.newCard.couldntChange')}</span>
          <button type="button" className="cq-btn is-sm" onClick={onRetry}>{L('ui.cards.tryAgain')}</button>
          <button type="button" className="cq-link" aria-haspopup="menu" onClick={(e) => onHelper(e.currentTarget)}>{L('ui.newCard.otherHelper')}</button>
        </div>
      )}
      <form className="cq-compose" onSubmit={(e) => (e.preventDefault(), send())}>
        <textarea ref={field} rows={1} value={text} maxLength={MAX_CARD_TEXT} placeholder={L('ui.newCard.askChange')} aria-label={L('ui.newCard.askChange')} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
          // With Ctrl or ⌘ too: here it sends the message, never creates the card.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), e.stopPropagation(), send())
        }} />
        <button className="cq-send" aria-label={L('ui.newCard.send')} disabled={working || !text.trim()}><CqIcon name="send" /></button>
      </form>
    </aside>
  )
}
