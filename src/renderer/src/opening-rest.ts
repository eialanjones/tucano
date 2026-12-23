// What a page on a slow line leaves for after it opens (snapshot `light`, src/core/index.ts): the fields
// that grow with time (openingRest), and the routines' history (routineRuns), read when a screen shows it.
import { useEffect, useState } from 'react'
import type { OpeningPart } from '../../shared/rpc'
import type { Message } from '../../shared/types'
import { call } from './rpc'
import { getState, loadOlder, loadThread, mergeMessages, messageById, messagesIn, set, subscribe, useStore } from './store'

export type LaterStatus = 'loading' | 'failed'
export type Later = Partial<Record<OpeningPart, LaterStatus>> // none: that part is here

// In the order they're asked for.
const PARTS: OpeningPart[] = ['delegations', 'artifacts', 'memories']
const RETRY_MS = [2000, 5000, 15_000]

export const pendingParts = (): Later => ({ delegations: 'loading', artifacts: 'loading', memories: 'loading' })

function mark(part: OpeningPart, status: LaterStatus | undefined): void {
  set((s) => {
    const { [part]: _was, ...later } = s.later
    return { ...s, later: status ? { ...later, [part]: status } : later }
  })
}

export async function loadPart(part: OpeningPart): Promise<void> {
  mark(part, 'loading')
  for (let i = 0; ; i++) {
    try {
      // The core reads and posts this answer in one tick (openingRest is synchronous), on the same ordered
      // stream as the live events, and it is applied before the next of them: what changed before is in it,
      // what changes after comes after. So it takes the field's place.
      const rest = await call('openingRest', { part })
      set((s) => ({ ...s, ...rest }))
      return mark(part, undefined)
    } catch {
      const wait = RETRY_MS[i]
      if (wait === undefined) return mark(part, 'failed')
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

export async function loadRest(): Promise<void> {
  fillGaps()
  for (const part of PARTS) await loadPart(part)
  // With more people here, someone may have called me in a group further back than what came: one more page of those.
  const s = getState()
  if (s.people.length < 2) return
  for (const c of s.conversations) if (c.kind === 'channel' && !c.archived && (c.unread ?? 0) > messagesIn(s, c.id).filter((m) => !m.threadId).length) await loadOlder(c.id)
}

// The timeline shows only from where it's whole: a question or a reply still open from before that would be
// out of sight in the conversation being read, so what is between comes too.
function fillGaps(): void {
  let seen = ''
  const look = (): void => {
    const s = getState()
    const id = s.view?.kind === 'conversation' ? s.view.id : ''
    if (id === seen) return
    seen = id
    const from = s.history[id]
    if (!from) return
    const open = (m: Message): boolean => m.run?.status === 'working' || m.run?.status === 'waiting_input' || s.approvals.some((a) => a.state === 'pending' && a.messageId === m.id)
    const oldest = messagesIn(s, id).find((m) => !m.threadId && m.at < from && open(m))
    if (oldest) void loadOlder(id, oldest.id)
  }
  subscribe(look)
  look()
}

// A task's work may be older than what this page holds: its thread is read when a screen needs it.
export function useThread(id: string | undefined): void {
  const missing = useStore((s) => s.partial && !!id && !messageById(s, id))
  useEffect(() => {
    if (missing && id) void loadThread(id)
  }, [missing, id])
}

// The screens that count work over a stretch of time (today, the week, the month) read the conversations
// busy enough to have left part of it behind: one more page of each, once, which is as far back as a page
// opened whole goes. Reading on to `from` would bring back the download the light opening saves.
const stretches = new Map<number, Promise<void>>()
const paged = new Set<string>()
const read = new Set<number>()
let queue: Promise<unknown> = Promise.resolve()

async function loadSince(from: number): Promise<void> {
  for (const id of Object.keys(getState().history)) {
    const had = getState().history[id]
    if (!had || had <= from || paged.has(id)) continue
    await loadOlder(id)
    if (getState().history[id] === had) throw new Error('older messages were not read')
    paged.add(id)
  }
  read.add(from)
}

function readSince(from: number): Promise<void> {
  let p = stretches.get(from)
  if (p) return p
  p = queue.then(() => loadSince(from))
  queue = p.catch(() => {})
  stretches.set(from, p)
  p.catch(() => stretches.delete(from))
  return p
}

// `from`: today's midnight unless said; null when the screen needs none. `status`: nothing once it's read.
export function useWholeDay(from: number | null = new Date().setHours(0, 0, 0, 0)): { status?: LaterStatus; retry: () => void } {
  const behind = useStore((s) => !!s.partial && from !== null && Object.values(s.history).some((h) => h > from))
  const [failed, setFailed] = useState<number | null>(null)
  const [tries, setTries] = useState(0)
  const [, setRead] = useState<number | null>(null)
  useEffect(() => {
    if (!behind || from === null) return
    let on = true
    setFailed(null)
    readSince(from).then(
      () => on && setRead(from),
      () => on && setFailed(from)
    )
    return () => {
      on = false
    }
  }, [behind, from, tries])
  const status = !behind || (from !== null && read.has(from)) ? undefined : failed === from ? 'failed' : 'loading'
  return { ...(status ? { status } : {}), retry: () => setTries((n) => n + 1) }
}

// ---------- routine history ----------

// The routines' runs in a stretch of time, or one routine's latest.
export type RunsAsk = { from: number; to: number } | { routineId: string; limit: number }

// Asked once each: what runs after comes as live events.
const asked = new Map<string, Promise<void>>()
const here = new Set<string>()

function fetchRuns(key: string): Promise<void> {
  let p = asked.get(key)
  if (p) return p
  p = call('routineRuns', JSON.parse(key) as RunsAsk).then((found) => {
    here.add(key)
    set((s) => {
      const by = new Map<string, Message[]>()
      for (const m of found) by.set(m.conversationId, [...(by.get(m.conversationId) ?? []), m])
      const messages = { ...s.messages }
      for (const [id, list] of by) messages[id] = mergeMessages(messagesIn(s, id), list)
      return { ...s, messages }
    })
  })
  p.catch(() => asked.delete(key))
  asked.set(key, p)
  return p
}

// Brings the runs a screen shows into the messages. `status`: nothing once they're here (or when the page
// opened whole, and has them all).
export function useRoutineRuns(ask: RunsAsk | null): { status?: LaterStatus; retry: () => void } {
  const partial = useStore((s) => s.partial)
  const key = partial && ask ? JSON.stringify(ask) : ''
  const [failed, setFailed] = useState('')
  const [tries, setTries] = useState(0)
  const [, setLoaded] = useState('')
  useEffect(() => {
    if (!key) return
    let on = true
    setFailed('')
    fetchRuns(key).then(
      () => on && setLoaded(key),
      () => on && setFailed(key)
    )
    return () => {
      on = false
    }
  }, [key, tries])
  const status = !key || here.has(key) ? undefined : failed === key ? 'failed' : 'loading'
  return { ...(status ? { status } : {}), retry: () => setTries((n) => n + 1) }
}
