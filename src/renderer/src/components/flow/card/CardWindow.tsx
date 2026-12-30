// A card, open: what it is and what is to be done on one side, its facts on the other. What the board already knows shows
// at once; the rest comes in its place. Whatever is empty is a word to press, not a box.
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TEXT } from '../../../../../shared/cards'
import { canEdit, isSettled } from '../../../../../shared/flow/rules'
import type { FlowBoard } from '../../../../../shared/flow/types'
import { useCard, useNow } from '../../../store/flow'
import { Modal } from '../../Modal'
import { card as act } from '../cardActions'
import { Docs, useAttach } from '../Docs'
import { useWho } from '../Face'
import type { CardWindowProps } from '../props'
import { Talk } from '../Talk'
import { Btn, Failed, Skeleton } from '../ui'
import { Activity } from './Activity'
import { Part, Prose } from './bits'
import { CardLinks } from './CardLinks'
import { CardSide } from './CardSide'
import { CardStatus } from './CardStatus'
import { CardYou } from './CardYou'
import { lastBy, useNarrow, type Cx, type Loaded } from './cx'
import { HeadBar, Heading } from './CardHead'
import { Steps } from './Steps'

export function CardWindow({ cardId, view, stepId, asking, onClose, onOpen }: CardWindowProps): ReactNode {
  const { card, failed, retry } = useCard(cardId)
  const now = useNow()
  const body = useRef<HTMLDivElement>(null)
  const names = useMemo(() => ({ ...view?.names, ...card?.names }), [view?.names, card?.names])
  const who = useWho(names)
  // The window itself has the focus, not a field: nothing is about to be written yet. After the window's own effect, which
  // keeps where the focus was to give it back.
  useEffect(() => {
    if (!body.current?.contains(document.activeElement)) body.current?.focus({ preventScroll: true }) // unless it opened at a question
  }, [])
  useKeptFocus(body)

  const t = card?.tile ?? view?.tiles.find((y) => y.id === cardId)
  const x: Cx | undefined = !view || !t ? undefined : { view, card, t, who, now, onOpen, edits: canEdit(view.role) && !card?.away && !t.archivedAt, settled: !!card?.away || isSettled(view.board as FlowBoard, t) }
  return (
    <Modal usage="flow_card" title={t?.title ?? L('ui.flow.common.loading')} onClose={onClose} className="fl fl-card" actions={x && <HeadBar x={x} />}>
      <div className="fl-cx" ref={body} tabIndex={-1}>
        {x ? <Inside x={x} stepId={stepId} asking={asking} failed={failed !== null && !card} retry={retry} onClose={onClose} /> : failed !== null && view ? <Failed what={L('ui.flow.card.couldntOpen')} retry={retry} /> : <div className="fl-cx-main"><Skeleton lines={7} /></div>}
      </div>
    </Modal>
  )
}

// What is pressed here often goes away with the press: the answer sent, the subtask deleted, the window over this one. The
// focus would fall out to the page behind; it goes back where it last was, or to the window.
function useKeptFocus(body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const win = body.current?.closest<HTMLElement>('[aria-modal]')
    if (!win) return
    let [last, frame]: [HTMLElement | null, number] = [null, 0]
    const saw = (e: FocusEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('[aria-modal]') === win && !el.closest('[role="menu"], .fl-pop')) last = el
    }
    const look = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== document.body || [...document.querySelectorAll('[aria-modal="true"]')].at(-1) !== win) return
        // Never back into a field: on a phone that would bring the keyboard up.
        if (last?.isConnected && !last.matches('input, textarea')) last.focus({ preventScroll: true })
        if (document.activeElement === document.body) body.current?.focus({ preventScroll: true })
      })
    }
    const watch = new MutationObserver(look)
    watch.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('focusin', saw)
    return () => (cancelAnimationFrame(frame), watch.disconnect(), document.removeEventListener('focusin', saw))
  }, [body])
}

function Inside({ x, stepId, asking, failed, retry, onClose }: { x: Cx; stepId?: string; asking?: boolean; failed: boolean; retry: () => void; onClose: () => void }): ReactNode {
  const { t, card } = x
  const narrow = useNarrow()
  const attach = useAttach()
  const [over, setOver] = useState(false)
  const loaded: Loaded | undefined = card ? { ...x, card } : undefined
  const drops = x.edits && !!card
  const files = (e: DragEvent): boolean => drops && e.dataTransfer.types.includes('Files')
  const side = <CardSide key={String(narrow)} x={x} brief={narrow} />
  return (
    <div className={`fl-cx-cols ${narrow ? 'is-one' : ''}`} data-scroll={narrow || undefined}
      onDragOver={(e) => files(e) && (e.preventDefault(), setOver(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => files(e) && (e.preventDefault(), setOver(false), void attach.send({ cardId: t.id }, [...e.dataTransfer.files]))}>
      <div className="fl-cx-main" data-scroll={!narrow || undefined}>
        {card?.away && <Away x={x} />}
        <Heading x={x} />
        {loaded && <CardYou x={loaded} asking={asking} onClose={onClose} />}
        {loaded && <CardStatus x={loaded} />}
        {narrow && <aside className="fl-cx-aside" aria-label={L('ui.flow.card.facts')}>{side}</aside>}
        {loaded ? <Rest x={loaded} stepId={stepId} sending={attach.sending} /> : failed ? <Failed what={L('ui.flow.card.couldntRead')} retry={retry} /> : <Skeleton lines={5} />}
      </div>
      {!narrow && <aside className="fl-cx-aside" aria-label={L('ui.flow.card.facts')}>{side}</aside>}
      {over && <p className="fl-cx-over">{L('ui.flow.card.dropHere')}</p>}
    </div>
  )
}

function Rest({ x, stepId, sending }: { x: Loaded; stepId?: string; sending: string[] }): ReactNode {
  const { t, card, view } = x
  const text = card.description ?? ''
  const own = card.docs.filter((d) => !d.stepId) // a subtask's own are inside it
  const place = { cardId: t.id }
  return (
    <>
      {(text || x.edits) && (
        <div className="fl-cx-desc">
          <Prose value={text} label={L('ui.flow.card.description')} placeholder={L('ui.flow.card.addDescription')} max={MAX_CARD_TEXT} keep={`card:${t.id}:description`} by={lastBy(x)} edits={x.edits} onSave={(description, base) => act.edit(view, t, { description }, { base })} />
          {t.draft && text && <p className="fl-cx-draft"><span>{L('ui.flow.card.draft')}</span>{x.edits && <Btn kind="quiet" small run={() => act.edit(view, t, { description: text }, { base: text })}>{L('ui.flow.card.itsRight')}</Btn>}</p>}
        </div>
      )}
      {/* The parts with something in them come first, each with its title; the others are one line of words to press. */}
      <div className="fl-cx-parts">
        <Steps x={x} stepId={stepId} />
        {(own.length > 0 || x.edits) && (
          <Part title={L('ui.flow.card.documents')} empty={!own.length && !sending.length} className="is-docs">
            <Docs at={place} docs={own} names={card.names} readOnly={!x.edits} />
            {sending.map((name, i) => <p key={`${name}-${i}`} className="fl-sending" role="status"><span>{L('ui.flow.doc.sending', { name })}</span><i /></p>)}
          </Part>
        )}
        <CardLinks x={x} />
      </div>
      {(x.edits || card.talk.length > 0) && (
        <Part title={L('ui.flow.card.comments')} className="is-talk">
          <Talk at={place} rows={card.talk} names={card.names} readOnly={!x.edits} label={L('ui.flow.card.comments')} placeholder={L('ui.flow.card.writeComment')} />
          {x.edits && <p className="fl-hint fl-cx-foot">{L('ui.flow.card.talkNote')}</p>}
        </Part>
      )}
      <Activity x={x} />
    </>
  )
}

function Away({ x }: { x: Cx }): ReactNode {
  return (
    <div className="fl-cx-away" role="status">
      <p>{x.t.archivedAt ? L('ui.flow.card.isAway') : L('ui.flow.card.isOld')}</p>
      {canEdit(x.view.role) && <Btn small run={() => act.archive(x.view, x.t, false)}>{L('ui.flow.common.bringBack')}</Btn>}
    </div>
  )
}
