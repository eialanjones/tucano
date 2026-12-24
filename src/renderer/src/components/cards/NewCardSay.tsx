// The first moment of a new card: the person says it their own way, with whatever they have; then the wait for the card
// (working, waiting on them in the conversation, or failed).
import { useEffect, useRef, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TEXT, type CardDraftState } from '../../../../shared/cards'
import { useDictation, VoiceButton } from '../Conversation'
import { Attached } from './NewCardGiven'
import type { Given } from './newCardFiles'
import { type Helper, isFirst, useLive } from './NewCardTalk'
import { CqIcon, fit } from './ui'

export interface SayProps {
  text: string
  files: Given[]
  helper: Helper
  error: string
  onText: (change: (was: string) => string) => void
  onError: (e: string) => void
  onAttach: (el: Element) => void
  onHelper: (el: Element) => void
  onMake: () => void
  onByHand: () => void
  onCard?: () => void // there is a card already: back to it
  working: boolean
  status?: string // an answer is on its way, or waits on the person
  onSee: () => void
}

export function Say({ text, files, helper, error, onText, onError, onAttach, onHelper, onMake, onByHand, onCard, working, status, onSee }: SayProps): ReactNode {
  const words = useRef<HTMLTextAreaElement>(null)
  const [voice, controls] = useDictation((t) => (onText((was) => (was.trim() ? `${was.trimEnd()} ${t}` : t)), words.current?.focus()), onError, 'new-card')
  useEffect(() => fit(words.current), [text])
  useEffect(() => words.current?.focus(), [])
  const nothing = !text.trim() && !files.length
  return (
    <>
      <h2>{L('ui.cards.whatNeedsDoing')}</h2>
      <p className="cq-nc-sub">{L('ui.newCard.yourWay')}</p>
      {status && (
        <div className="cq-nc-state" role="status">
          <span>{status}</span>
          <button type="button" className="cq-btn is-sm" onClick={onSee}>{L('ui.newCard.watch')}</button>
        </div>
      )}
      <div className="cq-nc-say">
        <textarea ref={words} rows={5} value={text} maxLength={MAX_CARD_TEXT} data-field="text" aria-label={L('ui.cards.whatNeedsDoing')} placeholder={L('ui.newCard.example')} onChange={(e) => onText(() => e.target.value)} />
        <Attached list={files} />
        <div className="cq-nc-tools">
          <button type="button" className="cq-chip" aria-haspopup="menu" onClick={(e) => onAttach(e.currentTarget)}><CqIcon name="plus" size={14} /><span>{L('ui.newCard.attach')}</span></button>
          <button type="button" className="cq-chip" aria-haspopup="menu" disabled={working} onClick={(e) => onHelper(e.currentTarget)}>
            {helper.face(20)}
            <span>{L('ui.newCard.helpFrom', { name: helper.name })}</span>
            <CqIcon name="chev" size={13} />
          </button>
          <span className="cq-gap" />
          <VoiceButton controls={controls} state={voice} />
        </div>
      </div>
      {error && <p className="cq-err" role="alert">{error}</p>}
      <footer>
        {onCard ? <button type="button" className="cq-link" onClick={onCard}>{L('ui.newCard.backToCard')}</button> : <button type="button" className="cq-link" onClick={onByHand}>{L('ui.newCard.byHand')}</button>}
        <span className="cq-gap" />
        <button type="button" className="cq-btn is-ink is-big" disabled={nothing || working} onClick={onMake}>{L('ui.newCard.make')}</button>
      </footer>
    </>
  )
}

export function Waiting({ draft, asking, text, files, helper, sending, error, onBack, onRetry, onHelper, onByHand, onSee, onStop }: { draft: CardDraftState | null; asking: boolean; text: string; files: number; helper: Helper; sending: boolean; error: string; onBack: () => void; onRetry: () => void; onHelper: (el: Element) => void; onByHand: () => void; onSee: () => void; onStop: () => void }): ReactNode {
  const live = useLive(draft)
  const stand = asking ? 'working' : draft?.stand
  const failed = stand === 'failed'
  const working = stand === 'working'
  return (
    <>
      <h2 role="status" className="cq-nc-who">
        {helper.face(34, working)}
        {L(failed ? 'ui.newCard.failedName' : stand === 'needs' ? 'ui.newCard.needsYou' : 'ui.newCard.makingName', { name: helper.name })}
      </h2>
      {working ? (
        <>
          <p className="cq-nc-quote">{files ? L('ui.newCard.reading', { n: files }) : text.trim()}</p>
          <p className="cq-nc-step" role="status">{sending ? L('ui.newCard.waitingFile') : (live ?? '')}</p>
          {isFirst(draft) && <p className="cq-nc-hint">{L('ui.newCard.firstTakesLonger', { name: helper.name })} {L('ui.newCard.canClose')}</p>}
          <div className="cq-nc-ghost" aria-hidden="true"><i /><i /><i /><i /></div>
        </>
      ) : (
        <p className="cq-nc-sub">{failed ? (error || draft?.error || L('ui.newCard.couldntMake')) : L('ui.newCard.answerThere')}</p>
      )}
      <footer>
        <button type="button" className="cq-btn is-ghost" onClick={onBack}>{L('ui.newCard.back')}</button>
        <span className="cq-gap" />
        {working && !asking && draft?.helper && <button type="button" className="cq-link" onClick={onStop}>{L('ui.newCard.stop')}</button>}
        {failed && (
          <>
            <button type="button" className="cq-link" onClick={onByHand}>{L('ui.newCard.byHand')}</button>
            <button type="button" className="cq-btn is-ghost" aria-haspopup="menu" onClick={(e) => onHelper(e.currentTarget)}>{L('ui.newCard.otherHelper')}</button>
            <button type="button" className="cq-btn is-ink is-big" onClick={onRetry}>{L('ui.cards.tryAgain')}</button>
          </>
        )}
        {stand === 'needs' && <button type="button" className="cq-btn is-ink is-big" onClick={onSee}>{L('ui.cards.openConversation')}</button>}
      </footer>
    </>
  )
}
