// A card of the new board that waits for the person, on Leve's Início. This view has no board, so all of it happens here:
// an ok, a subtask, a suggestion, a card that stopped. One main button; everything else on the card unfolds in place.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AttentionItem, FlowNeed } from '../../../../shared/attention'
import { nextStage } from '../../../../shared/flow/rules'
import type { FlowBoard } from '../../../../shared/flow/types'
import type { FlowCardView, FlowDone, FlowStepView } from '../../../../shared/flow/view'
import { L } from '../../../../shared/lang'
import { call, callWithTimeout } from '../../rpc'
import { getState, toast, useStore, type View } from '../../store'
import { act, flowNow, useCard, type Act } from '../../store/flow'
import { Files } from '../flow/card/Files'
import { Face as BoardFace, useWho, whoOf, type Who } from '../flow/Face'
import { atWords } from '../flow/when'
import { moveWords, whyWords } from '../flow/words'
import { Icon } from '../ui'
import { Face } from './Home'
import { ago, isTook } from './leve-data'
import { PersonFace } from './team/bits'
import { forgetWhy, holdPlace, keep, LATE_MS, leave, letGo, refused, release, takeUnseen, useAnswer, wentThrough } from './card-answers'
import { Everything, Go, MySteps, No, Plain, restOf, Unsent, useCut, Words, YesNo } from './CardParts'

type CardOf = Extract<FlowNeed, { id: string }>
const READ_MS = 30_000
const NO_NAMES = {}
const said = (e: unknown): string => (e instanceof Error && e.message) || L('ui.flow.common.didntWork')

// Off the list with the answer still on its way; back, with the reason, when the core says no.
async function answer<R extends FlowDone>(item: AttentionItem, job: () => Promise<R>, o: Act<R> = {}): Promise<R | undefined> {
  leave(item.id)
  const out = await act(job, { board: item.card!.boardId, quiet: true, onFail: (why) => refused(item, why), ...o })
  if (out) (letGo(item.id), wentThrough(item.id))
  return out
}

// Only the notice goes, and it can be brought back.
async function dismiss(item: AttentionItem, words: string): Promise<void> {
  leave(item.id)
  try {
    const took = await callWithTimeout(READ_MS, 'dismissNeed', { key: item.id })
    wentThrough(item.id)
    const undo = (): void => void call('restoreDismissed', { keys: [item.id] }).then(() => release(item.id), (e: unknown) => toast(said(e)))
    if (took) toast(words, { label: L('ui.flow.common.undo'), run: undo }, true)
  } catch (e) {
    refused(item, said(e))
  }
}

export function CardNeed({ item, now, asked }: { item: AttentionItem; now: number; asked?: View }): ReactNode {
  return item.card?.id === undefined ? <Notice item={item} now={now} title={item.title} text={L('ui.leve.card.askerOut')} /> : <Waiting item={item} need={item.card} now={now} asked={asked} />
}

// For whoever runs the board: it is settled on the board itself, which this view doesn't have.
function Notice({ item, now, title, text }: { item: AttentionItem; now: number; title: string; text: string }): ReactNode {
  const { why } = useAnswer(item.id)
  return (
    <Frame id={item.id} at={item.at} now={now} kicker={L('ui.leve.card.onBoard')} title={title}>
      <p className="lv-need__text">{text}</p>
      <div className="lv-need__actions"><Go run={() => void dismiss(item, L('ui.leve.card.noticeGone'))}>{L('ui.leve.card.ok')}</Go></div>
      <No why={why} />
    </Frame>
  )
}

function Waiting({ item, need, now, asked }: { item: AttentionItem; need: CardOf; now: number; asked?: View }): ReactNode {
  const { card, failed, gone, retry } = useCard(need.id)
  const { why, text, over } = useAnswer(item.id)
  const you = useStore((s) => s.you)
  const [open, setOpen] = useState(!!asked)
  const [busy, setBusy] = useState(false)
  const [taking, setTaking] = useState<string>() // the item it was when they pressed
  useEffect(() => void (asked && setOpen(true)), [asked])
  const about = useRef<HTMLParagraphElement>(null)
  const who = useWho(card?.names ?? NO_NAMES)
  const lead = card?.tile.lead
  const step = need.stepId ? card?.steps.find((s) => s.id === need.stepId) : undefined
  const asksOk = need.mine === 'ok' || need.mine === 'step_ok'
  // Whose words these are: whoever handed it in, or suggested it.
  const free = need.mine === 'no_lead'
  const took = isTook(item)
  const by = free || took ? undefined : (need.mine === 'step_ok' ? (step?.doneBy ?? step?.who) : undefined) ?? (need.mine === 'suggested' ? card?.tile.suggestedBy : undefined) ?? item.agentId ?? [lead, card?.tile.askedBy].find((id) => id && id !== you)
  const name = by ? who(by).name : L('ui.flow.common.someone')
  const ready = !!card || gone // `gone`: they may answer without being let into the board; the list says whether it still waits
  const suggested = need.mine === 'suggested'
  // One brought from the old board may be work that stopped halfway: nobody finished it, and the wait says what is asked.
  const halfway = need.mine === 'step_ok' && !!step && !step.doneBy && !step.result
  const kicker = over && !text ? L('ui.leve.card.onBoard') : free ? L('ui.leve.card.noLead') : took ? L('ui.leve.card.withYou') : halfway ? L('ui.leve.card.waitsOk') : asksOk ? L('ui.leve.card.finished', { agent: name }) : suggested ? L('ui.leve.card.suggests', { agent: name }) : need.mine === 'stuck' ? (text ? name : L('ui.leve.card.stopped')) : (item.why ?? '')
  const title = need.mine === 'step_ok' ? (need.stepTitle ?? step?.title ?? item.title) : need.title

  // ---------- the answers ----------

  const approve = async (): Promise<boolean> => {
    const out = await answer(item, () => (need.mine === 'step_ok' ? call('flowAnswerStep', { stepId: need.stepId!, ok: true }) : call('flowAnswerCard', { cardId: need.id, ok: true })))
    if (!out) return false
    // Who goes on, or that it ended, is only known now.
    void call('flowCard', { cardId: need.id }).catch(() => null).then((c) => {
      const next = c?.tile.lead && whoOf(c.names, getState())(c.tile.lead)
      toast(c?.tile.doneAt ? L('ui.leve.card.approvedEnd') : next && next.agent ? L('ui.leve.card.approvedGoes', { agent: next.name }) : L('ui.leve.card.approved'), undefined, true)
    })
    return true
  }
  const change = async (reason: string): Promise<boolean> => {
    const doer = need.mine === 'step_ok' ? (step?.who ?? lead) : lead
    const words = doer ? L('ui.leve.card.sentTo', { agent: who(doer).name }) : L('ui.leve.card.sent')
    return !!(await answer(item, () => (need.mine === 'step_ok' ? call('flowAnswerStep', { stepId: need.stepId!, ok: false, reason }) : call('flowAnswerCard', { cardId: need.id, ok: false, reason })), { say: words }))
  }
  const suggestion = (yes: boolean): void => void answer(item, () => call('flowAnswerSuggestion', { cardId: need.id, yes }), { say: yes ? L('ui.leve.card.accepted') : L('ui.attention.needsYou.suggestionDismissed') })

  const mine = card?.steps.filter((s) => s.mine === 'do' && !s.doneAt) ?? []
  // One set for a later stage waits for the card to get there: it holds nothing now.
  const isHere = (s: FlowStepView): boolean => !s.doneAt && (!s.stageId || s.stageId === card?.tile.stageId)
  // The whole card is theirs, with nothing left to tick: they say themself that it goes on.
  const whole = !!card && need.mine === 'steps' && !mine.length && lead === you && !card.tile.doneAt && !card.steps.some(isHere)
  // It comes in the place of the subtask just ticked, and takes the focus that one had.
  const ticked = useRef(false)
  const goes = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (whole && ticked.current && document.activeElement === document.body) goes.current?.querySelector('button')?.focus({ preventScroll: true })
    ticked.current = false
  }, [whole])
  const ticks = need.mine === 'steps' && mine.length > 0
  // What decides, or says what to do, is read without opening anything.
  const tells = suggested || whole || free ? card?.description : undefined
  const cut = useCut(about, tells)
  const done = (s: FlowStepView): void => {
    const others = card!.steps.some((x) => x.id !== s.id && isHere(x))
    const last = mine.length === 1 && (others || lead !== you)
    ticked.current = true
    const tick = (c: FlowCardView): FlowCardView => ({ ...c, steps: c.steps.map((x) => (x.id === s.id ? { ...x, doneAt: flowNow(), doneBy: you, mine: undefined } as unknown as FlowStepView : x)) })
    forgetWhy(item.id)
    const o: Act<FlowDone> = {
      card: { id: need.id, to: tick },
      say: L('ui.leve.card.stepDone', { title: s.title }),
      undo: () => () => call('flowStepDone', { stepIds: [s.id], done: false }).then((r) => (release(item.id), r))
    }
    const job = (): Promise<FlowDone> => call('flowStepDone', { stepIds: [s.id], done: true })
    if (last) void answer(item, job, o)
    else void act(job, { board: need.boardId, quiet: true, onFail: (no) => refused(item, no), ...o })
  }
  const passOn = async (): Promise<void> => {
    setBusy(true)
    forgetWhy(item.id)
    try {
      const view = await callWithTimeout(READ_MS, 'flowBoard', { boardId: need.boardId })
      const next = nextStage(view.board as FlowBoard, card!.tile.stageId)
      if (!next) throw new Error(L('ui.flow.common.didntWork'))
      await answer(item, () => call('flowMoveCard', { cardId: need.id, to: next.id }), {
        say: (r) => moveWords(r, { view, to: next.id }),
        undo: (r) => (r.eventId ? () => call('flowUndoMove', { cardId: need.id, eventId: r.eventId! }).then((x) => (release(item.id), x)) : undefined)
      })
    } catch (e) {
      refused(item, said(e))
    } finally {
      setBusy(false)
    }
  }
  // It stays as it is, busy, until the list has it as theirs: then this same card turns into that one. If all that is open
  // on it is for others, the list has none and it leaves.
  const take = async (): Promise<void> => {
    setTaking(item.id)
    forgetWhy(item.id)
    holdPlace(item)
    const out = await act(() => call('flowTakeCard', { cardId: need.id }), {
      board: need.boardId, quiet: true, onFail: (no) => refused(item, no), say: L('ui.flow.card.taken'),
      undo: () => () => (setTaking(undefined), call('flowDropLead', { cardId: need.id }))
    })
    if (!out) setTaking(undefined)
  }
  useEffect(() => {
    if (!taking) return
    const t = setTimeout(() => setTaking(undefined), LATE_MS)
    return () => clearTimeout(t)
  }, [taking])
  const again = async (): Promise<void> => {
    setBusy(true)
    forgetWhy(item.id)
    const out = await act(() => call('flowStart', { cardId: need.id }), { board: need.boardId, quiet: true, onFail: (no) => refused(item, no) })
    if (out?.block) {
      // Told to go on, it is no longer stopped and leaves the list: the reason it still waits stays until it is read.
      keep(item, L('ui.leve.card.notYet'))
      const view = await callWithTimeout(READ_MS, 'flowBoard', { boardId: need.boardId }).catch(() => null)
      const tile = view?.tiles.find((t) => t.id === need.id)
      const run = item.agentId ? { agentId: item.agentId, state: 'held' as const } : undefined
      if (view && tile) keep(item, whyWords(out.block, { view, tile, who: whoOf(view.names, getState()), run }))
    } else if (out) {
      leave(item.id)
      wentThrough(item.id)
      toast(L('ui.flow.card.starting', { agent: name }), undefined, true)
    }
    setBusy(false)
  }

  // ---------- on screen ----------

  const rest = card && restOf(card, { ...(tells ? { said: 'description' as const } : {}), parts: suggested || free, ...(need.stepId ? { stepId: need.stepId } : {}) })
  const words = need.mine === 'ok' ? card?.works.find((w) => w.agentId === lead)?.said?.text : need.mine === 'step_ok' ? (step?.result ?? (halfway ? step?.wait?.text : undefined)) : undefined
  const draftAt = `ok:${need.stepId ?? need.id}`
  const body = (): ReactNode => {
    if (text) return <><p className="lv-need__text" role="status">{text}</p><div className="lv-need__actions"><Go run={() => letGo(item.id)}>{L('ui.leve.card.ok')}</Go></div></>
    if (over) return <Unsent item={item} at={draftAt} />
    if (!ready && failed !== null) return <><p className="lv-need__text" role="alert">{L('ui.leve.card.couldntOpen')}</p><div className="lv-need__actions"><Go run={retry}>{L('ui.flow.common.tryAgain')}</Go></div></>
    return (
      <>
        {need.mine === 'step_ok' && <p className="lv-need__text">{L('ui.leve.card.onCard', { card: need.title })}</p>}
        {need.mine === 'stuck' && item.why && <p className="lv-need__text">{item.why}</p>}
        {(!ready || (took && !!card && lead !== you)) && <div className="lv-cn__wait" role="status" aria-label={L('ui.flow.common.loading')}><i /><i /></div>}
        {tells && <p ref={about} className={`lv-need__text lv-cn__about ${open ? '' : 'is-cut'}`}>{tells}</p>}
        {(words || !!step?.files?.length) && <div className="fl lv-fl lv-cn__said">{words && <Words text={words} />}<Files files={step?.files} /></div>}
        {ticks && <MySteps steps={mine} now={now} why={why} onDone={done} />}
        {asksOk && <YesNo item={item} at={draftAt} disabled={!ready} yes={approve} no={change} />}
        {suggested && <div className="lv-need__actions"><Go disabled={!ready} run={() => suggestion(true)}>{L('ui.leve.card.want')}</Go><Plain disabled={!ready} run={() => suggestion(false)}>{L('ui.leve.home.notNow')}</Plain></div>}
        {whole && <p className="lv-need__text">{L('ui.flow.card.youHaveIt')}</p>}
        {whole && <div className="lv-need__actions" ref={goes}><Go busy={busy} run={() => void passOn()}>{L('ui.flow.common.done')}</Go></div>}
        {free && <div className="lv-need__actions"><Go disabled={!ready} busy={taking === item.id} run={() => void take()}>{L('ui.leve.card.takeIt')}</Go><Plain disabled={!ready || taking === item.id} run={() => void dismiss(item, L('ui.leve.card.noticeGone'))}>{L('ui.leve.home.notNow')}</Plain></div>}
        {need.mine === 'stuck' && <div className="lv-need__actions"><Go disabled={!ready} busy={busy} run={() => void again()}>{L('ui.flow.common.tryAgain')}</Go><Plain disabled={busy} run={() => void dismiss(item, L('ui.leve.card.leftStopped'))}>{L('ui.leve.card.leaveIt')}</Plain></div>}
        {!ticks && <No why={why} />}
        {(rest || cut) && <button type="button" className="lv-link lv-cn__more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? L('ui.flow.card.showLess') : L('ui.leve.card.seeAll')}</button>}
        {open && card && rest && <Everything card={card} rest={rest} />}
      </>
    )
  }
  return <Frame id={item.id} at={item.at} now={now} who={by ? who(by) : undefined} kicker={kicker} title={title} asked={asked}>{body()}</Frame>
}

// A card a notice opened that waits for nothing from them (it finished, it was answered): to read, then close.
export function CardLook({ id, asked, onClose }: { id: string; asked?: View; onClose: () => void }): ReactNode {
  const { card, failed, gone, retry } = useCard(id)
  const rest = card && restOf(card, { parts: true })
  const last = card?.works.find((w) => w.said)?.said?.text
  const at = card?.tile.doneAt
  const who = useWho(card?.names ?? NO_NAMES)
  return (
    <Frame id={`look:${id}`} who={card?.tile.lead ? who(card.tile.lead) : undefined} kicker={at ? L('ui.flow.card.finishedWhen', { when: atWords(at, card.at) }) : card ? L('ui.leve.card.nothingToDo') : ''} title={card?.tile.title ?? (gone ? L('ui.leve.card.notHere') : failed !== null ? L('ui.leve.card.couldntOpen') : L('ui.flow.common.loading'))} asked={asked}>
      {!card && !gone && failed === null && <div className="lv-cn__wait" aria-hidden="true"><i /><i /></div>}
      {last && <div className="fl lv-fl lv-cn__said"><Words text={last} /></div>}
      {card && rest && <Everything card={card} rest={rest} />}
      <div className="lv-need__actions">
        {!card && !gone && failed !== null && <Go run={retry}>{L('ui.flow.common.tryAgain')}</Go>}
        <Plain run={onClose}>{L('ui.leve.card.close')}</Plain>
      </div>
    </Frame>
  )
}

const TYPING = 'input, textarea, [contenteditable]'
function Frame({ id, at, now, who, kicker, title, asked, children }: { id: string; at?: number; now?: number; who?: Who; kicker: string; title: string; asked?: View; children: ReactNode }): ReactNode {
  const box = useRef<HTMLElement>(null)
  const { why } = useAnswer(id)
  // Asked for again, it is shown again: every asking is another view.
  useEffect(() => {
    if (!asked) return
    box.current?.scrollIntoView({ block: 'start' })
    box.current?.focus({ preventScroll: true })
  }, [asked])
  // Back with a no: whoever pressed it is brought to it, unless they are writing something else by now.
  useEffect(() => {
    if (!takeUnseen(id) || document.activeElement?.matches(TYPING) || box.current?.contains(document.activeElement)) return
    box.current?.scrollIntoView({ block: 'nearest' })
    box.current?.focus({ preventScroll: true })
  }, [id, why])
  // It turned into another item in place, and the button that was pressed is gone.
  const was = useRef(id)
  useEffect(() => {
    if (was.current === id) return
    was.current = id
    if (document.activeElement === document.body) box.current?.focus({ preventScroll: true })
  }, [id])
  // It leaves with the focus in it: the next card takes it, or the head of the section.
  useLayoutEffect(() => {
    const el = box.current!
    return () => {
      if (!el.contains(document.activeElement)) return
      const list = el.parentElement
      const i = list ? [...list.children].indexOf(el) : 0
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        const next = [...(list?.children ?? [])].slice(i).find((x) => x.isConnected && x.matches('.lv-need'))
        ;((next as HTMLElement | undefined) ?? document.querySelector<HTMLElement>('#lv-needs button'))?.focus({ preventScroll: true })
      })
    }
  }, [])
  return (
    <article ref={box} className="lv-card lv-need lv-cn" tabIndex={-1} aria-label={title}>
      <Whose who={who} />
      <div className="lv-need__body">
        <div className="lv-need__meta"><span>{kicker}</span>{at !== undefined && now !== undefined && <span>{ago(at, now)}</span>}</div>
        <h3 className="lv-need__title">{title}</h3>
        {children}
      </div>
    </article>
  )
}

// The team's own faces, as on the other cards. An agent this person can't open has the one the board gives it.
function Whose({ who }: { who?: Who }): ReactNode {
  const known = useStore((s) => (!who ? undefined : s.agents.some((a) => a.id === who.id) ? 'agent' : s.people.some((p) => p.id === who.id) ? 'person' : undefined))
  if (!who || (!known && !who.agent)) return <span className="lvt-h-filetile" aria-hidden><Icon name="doc" size={20} /></span>
  return known === 'agent' ? <Face agentId={who.id} size={40} /> : known === 'person' ? <PersonFace id={who.id} size={40} /> : <span className="fl" aria-hidden><BoardFace who={who} size={36} /></span>
}
