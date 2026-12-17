// What each login is doing right now, in memory: how many replies run on it and how fast they spend its
// short window (5 hours on Claude). The balancing pick (shared/accounts.ts, forecastOf) reads it to tell a login
// that is about to fill up from one that has room. Nothing here is stored: a restart starts from zero.
import { checkKey, quotaWindows, RUN_RATE, shortWindowsOf } from '../shared/accounts'
import type { AccountLoad, CodexQuota, EngineId, Quota } from '../shared/types'

const KEEP_MS = 10 * 60_000 // readings older than this say nothing about the rate now
const MIN_SPAN_MS = 2 * 60_000 // a rate needs readings this far apart, or the noise of one step is taken for speed
const IDLE_MS = 2 * 60_000 // nothing running and no reading for this long: nothing is spending it
const RESET_DROP = 0.05 // the use going down by more than this is a reset; less is an older reading of another reply arriving late
const RESET_SHIFT_MS = 5 * 60_000 // a reset time that moved more than this is another window, not the same one

interface Sample {
  at: number
  used: number // 0..1, as reported
  resetsAt: number
}

export class AccountLoads {
  private replies = new Map<string, number>() // checkKey → replies running on it
  private sides = new Map<string, number>() // checkKey → side jobs (memory, wiki) running on it: they spend it, but they are not replies
  private samples = new Map<string, Sample[]>()

  constructor(private now: () => number = Date.now) {}

  // A reply (or side job) is on this login until the returned function is called, however many times.
  start(engine: EngineId, id: string, kind: 'reply' | 'side'): () => void {
    const key = checkKey(engine, id)
    const count = kind === 'reply' ? this.replies : this.sides
    count.set(key, (count.get(key) ?? 0) + 1)
    let done = false
    return () => {
      if (done) return
      done = true
      const n = (count.get(key) ?? 0) - 1
      if (n > 0) count.set(key, n)
      else count.delete(key)
    }
  }

  // A reading of the login's windows. Only its short window is kept, with the time it was read. A reset (the
  // reset time moved, or the use fell well below the last one) drops what came before: it was another window.
  // Replies side by side each report what they last saw, so a slightly lower reading keeps the highest so far.
  read(engine: EngineId, id: string, quota: Quota | CodexQuota): void {
    const windows = shortWindowsOf({ windows: quotaWindows(quota) })
    if (!windows.length) return
    const w = windows.reduce((a, b) => (b.minutes < a.minutes ? b : a))
    if (!Number.isFinite(w.utilization)) return
    const key = checkKey(engine, id)
    const at = this.now()
    const used = Math.min(1, Math.max(0, w.utilization))
    let kept = this.samples.get(key) ?? []
    const last = kept.at(-1)
    if (last && (used < last.used - RESET_DROP || (w.resetsAt > 0 && last.resetsAt > 0 && Math.abs(w.resetsAt - last.resetsAt) > RESET_SHIFT_MS))) kept = []
    this.samples.set(key, [...kept.filter((s) => at - s.at <= KEEP_MS), { at, used: Math.max(used, kept.at(-1)?.used ?? 0), resetsAt: w.resetsAt }])
  }

  of(engine: EngineId, id: string): AccountLoad {
    return this.load(checkKey(engine, id))
  }

  // Only the logins with something running or a rate above zero, by checkKey.
  all(): Record<string, AccountLoad> {
    const out: Record<string, AccountLoad> = {}
    for (const key of new Set([...this.replies.keys(), ...this.sides.keys(), ...this.samples.keys()])) {
      const l = this.load(key)
      if (l.running > 0 || l.perMinute > 0) out[key] = l
    }
    return out
  }

  // Measured over the readings kept when they span enough time; else what the running work is assumed to spend.
  private load(key: string): AccountLoad {
    const now = this.now()
    const running = this.replies.get(key) ?? 0
    const busy = running + (this.sides.get(key) ?? 0)
    const samples = (this.samples.get(key) ?? []).filter((s) => now - s.at <= KEEP_MS)
    const first = samples[0]
    const last = samples.at(-1)
    let perMinute = busy * RUN_RATE
    if (first && last && last.at - first.at >= MIN_SPAN_MS) {
      const measured = (last.used - first.used) / ((last.at - first.at) / 60_000)
      perMinute = Number.isFinite(measured) ? Math.max(0, measured) : 0
    }
    if (busy === 0 && (!last || now - last.at > IDLE_MS)) perMinute = 0
    return { running, perMinute: Number.isFinite(perMinute) ? perMinute : 0 }
  }
}
