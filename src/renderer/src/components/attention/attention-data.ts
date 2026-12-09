// What the Avisos screens read: the person's attention settings, how the week went, the latest notices
// and the one suggestion at a time. One shared copy, so the settings card, the sidebar's muted marks and
// the "Por que recebi isto?" sheet never disagree. Real RPCs only; a change shows at once and goes back
// with a plain message when the core says no.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { L } from '../../../../shared/lang'
import { activeMutes, cleanAttentionPrefs, type AttentionPrefs, type DeviceAttention, type Level, type NoticeRow, type NoticeType, type Preset } from '../../../../shared/attention'
import type { Result } from '../../../../shared/rpc'
import { call } from '../../rpc'
import { toast, useStore } from '../../store'

export type PrefsInfo = Result<'attentionPrefs'>
export type Stats = Result<'noticeStats'>
export type Suggestion = Result<'attentionSuggestions'>[number]
// What a mode would have done in the last week: days = how much history there is.
export interface WhatIf {
  preset: Preset
  days: number
  before: number
  after: number
}

interface Snap {
  info: PrefsInfo | null
  stats: Stats | null
  recent: NoticeRow[] | null
  suggestions: Suggestion[] | null
  what: WhatIf | null
  loading: boolean
  error: boolean
  savedAt: number
}

let snap: Snap = { info: null, stats: null, recent: null, suggestions: null, what: null, loading: true, error: false, savedAt: 0 }
const listeners = new Set<() => void>()
const emit = (next: Partial<Snap>): void => {
  snap = { ...snap, ...next }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const read = (): Snap => snap

let saving = 0 // saves in flight: a read that lands meanwhile must not undo what the person just chose

// The one plain line for a failed change: never the core's own words (they are for the developer).
const SAVE_FAILED = (): string => L('Não consegui salvar. Confira a conexão e tente de novo.', "Couldn't save. Check your connection and try again.")

export function reloadPrefs(): Promise<void> {
  return call('attentionPrefs').then(
    (info) => {
      if (saving === 0) emit({ info, error: false, loading: false })
    },
    () => emit({ error: true, loading: false })
  )
}

// Everything the settings card shows. The settings are the one that can fail the whole card; the
// week's numbers, the list and the suggestion are extras, so a failure there only hides them.
export async function reloadAll(): Promise<void> {
  const rest = Promise.allSettled([call('noticeStats'), call('noticeRecent', {}), call('attentionSuggestions')]).then(([stats, recent, suggestions]) =>
    emit({
      stats: stats.status === 'fulfilled' ? stats.value : snap.stats,
      recent: recent.status === 'fulfilled' ? recent.value : snap.recent,
      suggestions: suggestions.status === 'fulfilled' ? suggestions.value : snap.suggestions
    })
  )
  await Promise.all([reloadPrefs(), rest])
}

// Each save gets a number. Only the newest one's answer is drawn: an older answer that lands late must not
// put back what the person has just chosen again.
let saveSeq = 0

// A change to the settings: drawn now, sent, and put back (with a plain message) if the core refuses.
// Lists inside a patch (types, agents, mutes) go whole, as the core replaces them. Resolves true when saved.
export async function savePrefs(patch: Partial<AttentionPrefs>): Promise<boolean> {
  const before = snap.info
  if (!before) return false
  const seq = ++saveSeq
  saving++
  emit({ info: { ...before, prefs: cleanAttentionPrefs(patch, before.prefs) } })
  try {
    const prefs = await call('setAttentionPrefs', patch)
    saving--
    emit({ info: seq === saveSeq && snap.info ? { ...snap.info, prefs } : snap.info, savedAt: Date.now() })
    return true
  } catch {
    saving--
    // Only the keys this patch changed go back, to what they were before it; the rest stays as it is.
    const cur = snap.info ?? before
    const prefs: Partial<AttentionPrefs> = { ...cur.prefs }
    for (const k of Object.keys(patch) as (keyof AttentionPrefs)[]) {
      if (k in before.prefs) Object.assign(prefs, { [k]: before.prefs[k] })
      else delete prefs[k]
    }
    emit({ info: { ...cur, prefs: prefs as AttentionPrefs } })
    toast(SAVE_FAILED())
    return false
  }
}

// One kind of notice's own level, or back to what the mode says (undefined). The whole list goes, so it is read now.
export function setTypeLevel(t: NoticeType, level: Level | undefined): Promise<boolean> {
  const types: Partial<Record<NoticeType, Level>> = { ...(snap.info?.prefs.types ?? {}) }
  if (level) types[t] = level
  else delete types[t]
  return savePrefs({ types })
}

export async function setMute(kind: 'agent' | 'conversation' | 'type', id: string, until: '1h' | 'tomorrow' | 'forever' | null): Promise<boolean> {
  try {
    const prefs = await call('muteAttention', { kind, id, for: until })
    if (snap.info) emit({ info: { ...snap.info, prefs }, savedAt: Date.now() })
    else void reloadPrefs()
    return true
  } catch (e) {
    toast(L('Não consegui mudar o silêncio. Confira a conexão e tente de novo.', "Couldn't change the mute. Check your connection and try again."))
    return false
  }
}

export async function setDevice(id: string, override: DeviceAttention | null): Promise<void> {
  const before = snap.info
  if (before) emit({ info: { ...before, devices: before.devices.map((d) => (d.id === id ? { id: d.id, ...(d.label ? { label: d.label } : {}), ...(override ? { override } : {}) } : d)) } })
  try {
    await call('setDeviceAttention', { id, override })
    emit({ savedAt: Date.now() })
  } catch (e) {
    if (before) emit({ info: before })
    toast(SAVE_FAILED())
  }
}

export async function dismissSuggestion(id: string): Promise<void> {
  const before = snap.suggestions
  emit({ suggestions: (before ?? []).filter((s) => s.id !== id) })
  try {
    await call('dismissSuggestion', { id })
  } catch (e) {
    emit({ suggestions: before })
    toast(SAVE_FAILED())
  }
}

// The what-if line: asked a moment after the last change (a hover moving over three cards asks once).
let whatTimer: ReturnType<typeof setTimeout> | undefined
let whatToken = 0
export function whatIf(preset: Preset): void {
  clearTimeout(whatTimer)
  const token = ++whatToken
  whatTimer = setTimeout(() => {
    call('noticeWhatIf', { prefs: { preset } }).then(
      (r) => token === whatToken && emit({ what: { preset, ...r } }),
      () => token === whatToken && emit({ what: null })
    )
  }, 250)
}

// "Salvo" for two seconds after a change landed.
export function useSavedFlash(): boolean {
  const savedAt = useSyncExternalStore(subscribe, () => read().savedAt)
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!savedAt) return
    setOn(true)
    const t = setTimeout(() => setOn(false), 2000)
    return () => clearTimeout(t)
  }, [savedAt])
  return on
}

// The whole thing for the settings card. Reads again when the core says the notices or the settings
// changed ('attention') or the list of what needs the person changed (its ids, not every edit to the inbox),
// a moment after the last event.
export function useAttention(): Snap & { retry: () => void } {
  const s = useSyncExternalStore(subscribe, read)
  const rev = useStore((x) => x.attentionRev)
  const needsSig = useStore((x) => (x.inbox.needs ?? []).map((n) => n.id).join('|'))
  useEffect(() => {
    const t = setTimeout(() => void reloadAll(), 400)
    return () => clearTimeout(t)
  }, [rev, needsSig])
  return {
    ...s,
    retry: () => {
      emit({ loading: true, error: false })
      void reloadAll()
    }
  }
}

// Which agents, conversations and kinds of notice are muted right now, as `kind:id` (the sidebar's marks
// and menus). Only the settings are read, once, and again when they change; `load: false` only listens
// (a row's mark: the sidebar already reads for all of them).
export function useMuted(load = true): Set<string> {
  const info = useSyncExternalStore(subscribe, () => read().info)
  const rev = useStore((x) => x.attentionRev)
  const [, tick] = useState(0)
  useEffect(() => {
    if (load) void reloadPrefs()
  }, [rev, load])
  // A timed mute runs out on its own: a timer to the soonest end still ahead redraws, so the mark goes away then.
  const soonest = Math.min(Infinity, ...(info?.prefs.mutes ?? []).flatMap((m) => (m.until !== null && m.until > Date.now() ? [m.until] : [])))
  useEffect(() => {
    if (!Number.isFinite(soonest)) return
    const t = setTimeout(() => tick((n) => n + 1), Math.min(Math.max(0, soonest - Date.now()) + 50, 2_147_483_647))
    return () => clearTimeout(t)
  }, [soonest])
  return new Set(info ? activeMutes(info.prefs, Date.now()).map((m) => `${m.kind}:${m.id}`) : [])
}

// Just the settings (a small screen that only needs the mode and the sound): read once and again when they change.
export function usePrefs(): PrefsInfo | null {
  const info = useSyncExternalStore(subscribe, () => read().info)
  const rev = useStore((x) => x.attentionRev)
  useEffect(() => {
    void reloadPrefs()
  }, [rev])
  return info
}

// The settings for a small screen that must say when they cannot be read, with a way to try again.
export function usePrefsStatus(): { info: PrefsInfo | null; error: boolean; retry: () => void } {
  const s = useSyncExternalStore(subscribe, read)
  const rev = useStore((x) => x.attentionRev)
  useEffect(() => {
    void reloadPrefs()
  }, [rev])
  return {
    info: s.info,
    error: s.error && !s.info,
    retry: () => {
      emit({ error: false })
      void reloadPrefs()
    }
  }
}
