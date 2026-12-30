// The new board's cards on Leve's Início, between the person's answer and the list that already has it. A card leaves at
// once and comes back if it was refused, so what is known about it can't live in the card itself: it is taken off the
// screen meanwhile. Apart from the card's own file, which only loads when there is one to show.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { AttentionItem } from '../../../../shared/attention'
import { flowOn } from '../../../../shared/types'
import { getState, useStore, type View } from '../../store'
import type { Need } from './leve-data'

const LATE_MS = 10_000 // after this the list is right: what it still has goes back on screen

interface Answers {
  gone: ReadonlySet<string> // answered here: off the screen
  why: ReadonlyMap<string, string> // the core said no, in its words
  kept: ReadonlyMap<string, { item: AttentionItem; text?: string }> // stays after the list let it go: words not sent yet, or `text` still to be read
  own: ReadonlyMap<string, AttentionItem> // by card: taken from here. The core tells no one what they took themself, and this view has no board to find it on
}
let now: Answers = { gone: new Set(), why: new Map(), kept: new Map(), own: new Map() }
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
const unseen = new Set<string>() // a no, or a card just taken, nobody was brought to yet: once is enough, not each time the page opens
export const takeUnseen = (id: string): boolean => unseen.delete(id)
export function refused(id: string, why: string): void {
  release(id)
  unseen.add(id)
  set({ why: new Map([...now.why, [id, why]]) })
}
export const forgetWhy = (id: string): void => void (now.why.has(id) && set({ why: without(now.why, id) }))
export const keep = (item: AttentionItem, text?: string): void => set({ kept: new Map([...now.kept, [item.id, { item, ...(text ? { text } : {}) }]]) })
export const letGo = (id: string): void => void (now.kept.has(id) && set({ kept: without(now.kept, id) }))

// Kept on this device, so a reload doesn't lose it.
const ownKey = (): string => `tucano.leve.own:${getState().you}`
let ownOf: string | undefined // whose is loaded
function saveOwn(own: Answers['own']): void {
  set({ own })
  try {
    localStorage.setItem(ownKey(), JSON.stringify([...own.values()]))
  } catch { /* no storage: it stays while the page is open */ }
}
function loadOwn(): void {
  if (ownOf === ownKey()) return
  ownOf = ownKey()
  let all: AttentionItem[] = []
  try {
    all = (JSON.parse(localStorage.getItem(ownOf) ?? '[]') as AttentionItem[]).filter((i) => i?.card?.id)
  } catch { /* nothing readable */ }
  set({ own: new Map(all.map((i) => [i.card!.id!, i])) })
}
export function own(item: AttentionItem): void {
  unseen.add(item.id)
  saveOwn(new Map([...now.own, [item.card!.id!, item]]))
}
export const disown = (item: AttentionItem): void => void (now.own.get(item.card?.id ?? '')?.id === item.id && saveOwn(without(now.own, item.card!.id!)))

// `over`: nothing to answer any more, only something to read or to take away.
export function useAnswer(id: string): { why?: string; text?: string; over: boolean; owned: boolean } {
  const { why, kept, own } = useAnswers()
  const listed = useStore((s) => !!s.inbox.needs?.some((n) => n.id === id))
  const mine = kept.get(id)
  return { why: why.get(id), text: mine?.text, over: !!mine && (!!mine.text || !listed), owned: [...own.values()].some((i) => i.id === id) }
}

const NONE: AttentionItem[] = []
export function useCardItems(): AttentionItem[] {
  const needs = useStore((s) => (flowOn(s.settings) ? s.inbox.needs : undefined))
  const on = useStore((s) => flowOn(s.settings))
  const you = useStore((s) => s.you)
  const { gone, kept, own } = useAnswers()
  useEffect(() => void (on && you && loadOwn()), [on, you])
  // The list without it has come: from here the same key is another matter.
  useEffect(() => {
    for (const id of timers.keys()) if (!isListed(id)) release(id)
    for (const id of now.why.keys()) if (!isListed(id) && !now.kept.has(id) && ![...now.own.values()].some((i) => i.id === id)) forgetWhy(id)
  }, [needs])
  return useMemo(() => {
    if (!on) return NONE
    const listed = (needs ?? NONE).filter((n) => n.card)
    const rest = [...kept.values()].flatMap(({ item }) => (listed.some((n) => n.id === item.id) ? [] : [item]))
    const seen = [...listed, ...rest].filter((n) => !gone.has(n.id))
    // What the core says of a card goes before what is remembered here.
    const all = [...seen, ...[...own.values()].filter((n) => !gone.has(n.id) && !seen.some((x) => x.card?.id === n.card?.id))]
    return all.length ? all : NONE
  }, [on, needs, gone, kept, own])
}

// A notice, or a link, that opened a card while Leve is on: this view has no board, so the card is shown on Início.
// `need`: it waits for the person, among the others. `look`: it doesn't, so it is only to read.
export function useAskedCard(needs: Need[]): { asked?: View; need?: Need; look?: string; close: () => void } {
  // In a box, for the same card asked for again is an equal view, and still another asking.
  const { asked } = useStore((s) => ({ asked: flowOn(s.settings) && (s.view?.kind === 'home' || s.view?.kind === 'board') && s.view.card ? s.view : undefined }))
  const id = asked?.card
  const need = id ? needs.find((n) => n.card?.card?.id === id) : undefined
  const [look, setLook] = useState<string>()
  // Decided when it is asked for: one answered here afterwards leaves, it doesn't turn into something to read.
  useEffect(() => setLook(need ? undefined : id), [asked]) // eslint-disable-line react-hooks/exhaustive-deps
  return { asked, need, look: need || !asked ? undefined : look, close: () => setLook(undefined) }
}
