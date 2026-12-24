// The card being put together lives in the core's draft (cardDraft*): this keeps the window and the draft in step.
// Edits are saved shortly after, and at once before asking, making and closing; what comes back or arrives as a
// 'card-draft' event is merged without taking what the person is typing (newCardModel.ts merge).
import { useCallback, useEffect, useRef, useState } from 'react'
import { L } from '../../../../shared/lang'
import type { Card, CardDraftState } from '../../../../shared/cards'
import { call } from '../../rpc'
import { loadTasks, toast, useStore } from '../../store'
import { said } from './actions'
import { cardHasContent, changedRows, changes, EMPTY, type Form, formOf, merge, newRow, sentOf } from './newCardModel'

const SAVE_MS = 600
const TYPING_MS = 4_000
const FLASH_MS = 2_700

// Writes go one after the other, across windows: one opened again reads after what the last one still had to save.
let chain: Promise<unknown> = Promise.resolve()
export function queued<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job)
  chain = next.catch(() => {})
  return next
}

export const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const hasContent = (f: Form, d: CardDraftState | null): boolean => !!(f.text.trim() || d?.files.length || cardHasContent(f.card))

export interface NewCardDraft {
  read: 'loading' | 'ready' | 'failed'
  resume: boolean // there was one with something in it: continue or start another
  form: Form
  draft: CardDraftState | null
  asking: { words?: string } | null
  error: string
  unsaved: boolean // the last save didn't go through
  flashed: number[]
  reload: () => void
  carryOn: () => void
  edit: (change: (f: Form) => Form) => void
  typed: (field: string | undefined) => void
  setError: (e: string) => void
  receive: (d: CardDraftState) => void
  flush: (all?: boolean) => Promise<void> // all: false leaves the card for later while an answer is on its way
  open: () => Promise<void> // makes sure there is a draft to hang files on
  now: () => { form: Form; draft: CardDraftState | null }
  ask: (words: string | undefined, ready: () => Promise<boolean>) => Promise<boolean>
  make: (p: { start: boolean; share: string[] }, ready: () => Promise<boolean>) => Promise<Card | undefined>
  drop: () => Promise<boolean>
}

export function useNewCard(project: string, onGone: () => void): NewCardDraft {
  const [read, setRead] = useState<NewCardDraft['read']>('loading')
  const [resume, setResume] = useState(false)
  const [form, setForm] = useState<Form>(EMPTY)
  const [draft, setDraft] = useState<CardDraftState | null>(null)
  const [asking, setAsking] = useState<NewCardDraft['asking']>(null)
  const [error, setError] = useState('')
  const [unsaved, setUnsaved] = useState(false)
  const [flashed, setFlashed] = useState<number[]>([])
  const formRef = useRef(EMPTY)
  const draftRef = useRef<CardDraftState | null>(null)
  const base = useRef(EMPTY) // what the core has, as far as is known
  const typing = useRef<{ field: string; at: number } | null>(null)
  const busy = useRef(false) // asking
  const ending = useRef(false) // making or dropping: the core's "it is gone" is our own

  // The same content again changes nothing, so an answer to a save doesn't start another.
  const put = (next: Form): void => {
    if (JSON.stringify(next) === JSON.stringify(formRef.current)) return
    formRef.current = next
    setForm(next)
  }
  const reset = (): void => {
    draftRef.current = null
    base.current = EMPTY
    setDraft(null)
    setError('')
    setResume(false)
    put(EMPTY)
  }
  const receive = useCallback((d: CardDraftState): void => {
    const had = draftRef.current
    if (had && had.id === d.id && d.updatedAt < had.updatedAt) return
    const remote = formOf(d, base.current)
    const active = (field: string): boolean => {
      const t = typing.current
      return !!t && t.field === field && Date.now() - t.at < TYPING_MS && (document.activeElement as HTMLElement | null)?.dataset.field === field
    }
    const helped = (x: CardDraftState | null): number => x?.said.filter((s) => s.by === 'helper').length ?? 0
    const answered = !!had && (had.stand === 'working' || busy.current || helped(d) > helped(had))
    let next = merge(base.current, formRef.current, remote, active)
    // The card as it first appears takes the project it was opened from.
    if (next.card && !formRef.current.card && had && !next.card.epicId && project) next = { ...next, card: { ...next.card, epicId: project } }
    if (next.card && answered && !next.card.rows.length && next.card.title) next = { ...next, card: { ...next.card, rows: [newRow({ title: next.card.title })] } }
    const lit = answered ? changedRows(base.current.card, remote.card) : []
    if (lit.length) setFlashed(lit)
    base.current = remote
    draftRef.current = d
    setDraft(d)
    put(next)
  }, [project])

  // cardDraftSave takes the card whole, so while an answer is on its way a passing save leaves the card out: it would
  // put the old one over the answer. What was changed meanwhile is merged when the answer lands.
  const save = async (all: boolean): Promise<void> => {
    if (ending.current) return
    const whole = sentOf(formRef.current)
    const hold = !all && (busy.current || draftRef.current?.stand === 'working')
    const now = hold ? { ...whole, card: base.current.card } : whole
    const patch = changes(base.current, now)
    if (!Object.keys(patch).length || (!draftRef.current && !hasContent(now, null))) return
    const before = base.current
    base.current = now // what is being sent: an edit made while it goes is told apart from it
    try {
      receive(await call('cardDraftSave', patch))
      setUnsaved(false)
    } catch (e) {
      if (base.current === now) base.current = before
      setUnsaved(true)
      throw e
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  const flush = useCallback((all = true): Promise<void> => queued(() => saveRef.current(all)), [])
  const open = useCallback(async (): Promise<void> => {
    await flush(false)
    if (!draftRef.current) await queued(async () => void (draftRef.current || receive(await call('cardDraftSave', { text: formRef.current.text }))))
  }, [flush, receive])

  const reload = useCallback((): void => {
    setRead('loading')
    void queued(() => call('cardDraft')).then(
      (d) => {
        if (d) {
          receive(d)
          setResume(hasContent(formRef.current, d))
        }
        setRead('ready')
      },
      () => setRead('failed')
    )
  }, [receive])
  useEffect(() => reload(), [reload])

  const event = useStore((s) => s.cardDraft)
  const seen = useRef(event) // one from before this window was opened says nothing new
  useEffect(() => {
    if (!event || event === seen.current) return
    seen.current = event
    if (event.draft) return receive(event.draft)
    if (ending.current || !draftRef.current) return
    // Made or dropped somewhere else (another window of mine).
    ending.current = true
    reset()
    toast(L('ui.newCard.goneElsewhere'))
    onGone()
  }, [event])

  useEffect(() => {
    if (read !== 'ready') return
    const t = setTimeout(() => void flush(false).catch(() => {}), SAVE_MS)
    return () => clearTimeout(t)
  }, [form, read, flush, !!asking, draft?.stand])
  // Leaving by any way (closed, another screen) keeps what was typed.
  useEffect(() => () => void flush().catch(() => {}), [flush])
  useEffect(() => {
    if (!flashed.length) return
    const t = setTimeout(() => setFlashed([]), FLASH_MS)
    return () => clearTimeout(t)
  }, [flashed])

  const ask = async (words: string | undefined, ready: () => Promise<boolean>): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true
    setAsking(words ? { words } : {})
    setError('')
    // Whether the words are in the draft's talk now: then they are not typed again.
    const kept = (d: CardDraftState): boolean => !!words && d.said.some((s) => s.by === 'me' && s.text === words)
    try {
      if (!(await ready())) return false
      await flush()
      const d = await call('cardDraftAsk', { today: dayOf(new Date()), ...(words ? { text: words } : {}) })
      receive(d)
      return d.stand !== 'failed' || kept(d)
    } catch (e) {
      setError(said(e, formRef.current.card ? L('ui.newCard.couldntChange') : L('ui.newCard.couldntMake')))
      const d = await call('cardDraft').catch(() => null)
      if (d) receive(d)
      return !!d && kept(d)
    } finally {
      busy.current = false
      setAsking(null)
    }
  }

  const make = async (p: { start: boolean; share: string[] }, ready: () => Promise<boolean>): Promise<Card | undefined> => {
    if (ending.current) return
    ending.current = true
    setError('')
    try {
      if (!(await ready())) return void (ending.current = false)
      // A card always has something to do on it: with no subtask written, it is the title.
      const c = formRef.current.card
      if (c && !c.rows.some((r) => r.title.trim())) put({ ...formRef.current, card: { ...c, rows: [newRow({ title: c.title.trim() })] } })
      ending.current = false
      await flush()
      ending.current = true
      const due = formRef.current.card?.due // the end of that day where the person is
      const card = await queued(() => call('cardDraftMake', { start: p.start, ...(p.share.length ? { share: p.share } : {}), ...(due ? { dueAt: new Date(`${due}T18:00:00`).getTime() } : {}) }))
      // Read before it opens, or there is nothing to open yet.
      await loadTasks()
      toast(L('ui.cards.cardCreated'))
      return card
    } catch (e) {
      ending.current = false
      setError(said(e, L('ui.newCard.couldntCreate')))
      return
    }
  }

  const drop = async (): Promise<boolean> => {
    ending.current = true
    setError('')
    try {
      if (draftRef.current) await queued(() => call('cardDraftDrop'))
      reset()
      ending.current = false
      return true
    } catch (e) {
      ending.current = false
      setError(said(e, L('ui.cards.couldntDoThat')))
      return false
    }
  }

  return {
    read, resume, form, draft, asking, error, unsaved, flashed, reload, setError, receive, flush, open, ask, make, drop,
    carryOn: () => setResume(false),
    edit: (change) => put(change(formRef.current)),
    typed: (field) => void (typing.current = field ? { field, at: Date.now() } : null),
    now: () => ({ form: formRef.current, draft: draftRef.current })
  }
}
