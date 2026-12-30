// The new board's cards on Leve's Início, between the person's answer and the list that already has it. A card leaves at
// once and comes back if it was refused, so what is known about it can't live in the card itself: it is taken off the
// screen meanwhile. Apart from the card's own file, which only loads when there is one to show.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AttentionItem } from '../../../../shared/attention'
import { flowOn } from '../../../../shared/types'
import { callWithTimeout } from '../../rpc'
import { getState, toast, useStore, type View } from '../../store'
import { isTook, type Need } from './leve-data'

const FIND_MS = 8_000
const READ_MS = 3_000 // on screen this long, the reason was read
export const LATE_MS = 10_000 // after this the list is right: what it still has goes back on screen

interface Answers {
  gone: ReadonlySet<string> // answered here: off the screen
  why: ReadonlyMap<string, string> // the core said no, in its words
  kept: ReadonlyMap<string, { item: AttentionItem; text?: string }> // stays after the list let it go: words not sent yet, or `text` still to be read
}
let now: Answers = { gone: new Set(), why: new Map(), kept: new Map() }
const ears = new Set<() => void>()
const set = (next: Partial<Answers>): void => {
  now = { ...now, ...next }
  ears.forEach((l) => l())
}
const useAnswers = (): Answers => useSyncExternalStore((l) => (ears.add(l), () => void ears.delete(l)), () => now)

const less = <T>(all: ReadonlySet<T>, id: T): ReadonlySet<T> => new Set([...all].filter((x) => x !== id))
const without = <T>(all: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> => new Map([...all].filter(([k]) => k !== id))
const isListed = (id: string): boolean => !!getState().inbox.needs?.some((n) => n.id === id)

const timers = new Map<string, ReturnType<typeof setTimeout>>() // of the answers that went through
// On screen again. The same key may come back for something new (another subtask on that card), so nothing is hidden for good.
export function release(id: string): void {
  clearTimeout(timers.get(id))
  timers.delete(id)
  if (now.gone.has(id)) set({ gone: less(now.gone, id) })
}
export function leave(id: string): void {
  release(id)
  set({ gone: new Set([...now.gone, id]), why: without(now.why, id) })
}
export function wentThrough(id: string): void {
  if (!now.gone.has(id)) return
  if (!isListed(id)) return release(id)
  clearTimeout(timers.get(id))
  timers.set(id, setTimeout(() => release(id), LATE_MS))
}
const unseen = new Set<string>() // a no nobody was brought to yet: once is enough, not each time the page opens
export const takeUnseen = (id: string): boolean => unseen.delete(id)
// Refused because someone answered first, or the card is gone: the list lets it go, now or in a moment, and the reason would
// go with it.
const refusedAt = new Map<string, { at: number; title: string }>()
function sayWhy(id: string, why: string): void {
  const it = refusedAt.get(id)
  refusedAt.delete(id)
  if (it && Date.now() - it.at < READ_MS) toast(`${it.title}: ${why}`)
}
export function refused(item: AttentionItem, why: string): void {
  const { id } = item
  release(id)
  refusedAt.set(id, { at: Date.now(), title: (item.card && 'title' in item.card && (item.card.stepTitle ?? item.card.title)) || item.title })
  if (!isListed(id) && !now.kept.has(id)) return sayWhy(id, why)
  unseen.add(id)
  set({ why: new Map([...now.why, [id, why]]) })
}
export const forgetWhy = (id: string): void => void (now.why.has(id) && set({ why: without(now.why, id) }))
export const keep = (item: AttentionItem, text?: string): void => set({ kept: new Map([...now.kept, [item.id, { item, ...(text ? { text } : {}) }]]) })
export const letGo = (id: string): void => void (now.kept.has(id) && set({ kept: without(now.kept, id) }))

// A card with nobody goes on in the same place once it is theirs. Its new row counts from now, which would send it to the
// top, away from whoever just pressed its button.
const places = new Map<string, number>() // by card: the time it had
export const holdPlace = (item: AttentionItem): void => void (item.card?.id && places.set(item.card.id, item.at))
const placed = (n: AttentionItem): AttentionItem => {
  const at = isTook(n) ? places.get(n.card!.id!) : undefined
  return at === undefined ? n : { ...n, at }
}

// `over`: nothing to answer any more, only something to read or to take away.
export function useAnswer(id: string): { why?: string; text?: string; over: boolean } {
  const { why, kept } = useAnswers()
  const listed = useStore((s) => !!s.inbox.needs?.some((n) => n.id === id))
  const mine = kept.get(id)
  return { why: why.get(id), text: mine?.text, over: !!mine && (!!mine.text || !listed) }
}

const NONE: AttentionItem[] = []
// `over`: it asks nothing any more, so it isn't counted.
export type CardItem = AttentionItem & { over?: true }
export function useCardItems(): CardItem[] {
  const needs = useStore((s) => (flowOn(s.settings) ? s.inbox.needs : undefined))
  const on = useStore((s) => flowOn(s.settings))
  const { gone, kept } = useAnswers()
  // The list without it has come: from here the same key is another matter.
  useEffect(() => {
    for (const id of timers.keys()) if (!isListed(id)) release(id)
    for (const [id, why] of now.why) if (!isListed(id) && !now.kept.has(id)) (forgetWhy(id), sayWhy(id, why))
  }, [needs])
  return useMemo(() => {
    if (!on) return NONE
    const listed = (needs ?? NONE).filter((n) => n.card)
    const rest = [...kept.values()].flatMap(({ item }): CardItem[] => (listed.some((n) => n.id === item.id) ? [] : [{ ...item, over: true }]))
    const all = [...listed, ...rest].filter((n) => !gone.has(n.id)).map(placed)
    return all.length ? all : NONE
  }, [on, needs, gone, kept])
}

// A notice, or a link, that opened a card while Leve is on: this view has no board, so the card is shown on Início.
// `need`: it waits for the person, among the others. `look`: it doesn't, so it is only to read.
export function useAskedCard(needs: Need[]): { asked?: View; need?: Need; look?: string; close: () => void } {
  // In a box, for the same card asked for again is an equal view, and still another asking.
  const { asked } = useStore((s) => ({ asked: flowOn(s.settings) && ((s.view?.kind === 'home' && s.view.card) || (s.view?.kind === 'board' && (s.view.card ?? s.view.task))) ? s.view : undefined }))
  const named = asked?.kind === 'board' ? (asked.card ?? asked.task) : asked?.kind === 'home' ? asked.card : undefined
  const [found, setFound] = useState<{ asked: View; id: string }>()
  const id = found && found.asked === asked ? found.id : named
  const need = id ? needs.find((n) => n.card?.card?.id === id) : undefined
  const [look, setLook] = useState<string>()
  // Decided when it is asked for: one answered here afterwards leaves, it doesn't turn into something to read.
  const latest = useRef(needs)
  latest.current = needs
  useEffect(() => {
    setLook(undefined)
    if (!asked || !named || need) return
    let alive = true
    // It may be the id of a task of the old board: the core knows the card it became. No answer: the card itself says so.
    callWithTimeout(FIND_MS, 'flowFind', { id: named }).then((at) => (at && 'cardId' in at ? at.cardId : named), () => named).then((real) => {
      if (!alive) return
      setFound({ asked, id: real })
      if (!latest.current.some((n) => n.card?.card?.id === real)) setLook(real)
    })
    return () => void (alive = false)
  }, [asked]) // eslint-disable-line react-hooks/exhaustive-deps
  return { asked, need, look: need || !asked ? undefined : look, close: () => setLook(undefined) }
}
