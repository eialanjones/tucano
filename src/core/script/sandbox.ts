// The sandbox behind rodar_script: the agent's JavaScript runs inside QuickJS (WebAssembly), with no
// fetch, files or timers. It can only call `tools.call(name, args)`, which the host answers, and `console`.
// Everything here exists to keep a bad script from hurting the app: it can never hold the process for more
// than a few hundred milliseconds at a time, and never use more than a fixed amount of memory.
// Each script gets its own WASM instance (the compiled code is shared; instantiating it takes under a
// millisecond). When the script is over the whole instance is dropped, never freed object by object:
// QuickJS can abort in its own free after an async script that made many objects (it happens with the bare
// library too), and an instance shared by two scripts would take the other one down with it.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSSyncVariant
} from 'quickjs-emscripten-core'
import { L } from '../../shared/lang'
import { SCRIPT_MAX_CALLS, SCRIPT_WALL_MS } from '../../shared/script'

export type ScriptCallResult = { ok: true; text: string } | { ok: false; error: string }
export interface ScriptRun {
  code: string // the agent's script body; runs inside an async function, may use await and return
  call: (name: string, args: Record<string, unknown>) => Promise<ScriptCallResult> // the host runs the tool
  signal: AbortSignal // aborted when the reply stops/halts/ends
}
export interface ScriptOutcome {
  ok: boolean
  output: string // console.log lines + the returned value, cut to maxOutputBytes
  error?: string // plain-language reason for a lay user
  reason?: 'timeout' | 'cpu' | 'memory' | 'aborted' | 'calls' | 'error'
  calls: number // tool calls started
  failedCalls: number
  ms: number
}
type Reason = NonNullable<ScriptOutcome['reason']>

const MEMORY_LIMIT = 64 * 1024 * 1024
const STACK_LIMIT = 256 * 1024
const SLICE_MS = 300 // longest stretch of JS that holds the process
const CPU_MS = 10_000 // all the JS time of one script
const MAX_IN_FLIGHT = 5 // inner calls running at once
const MAX_SCRIPTS = 2 // scripts running at once, per process
const LOG_CAP = 256 * 1024

// ---- the WASM code: compiled on first use and kept; each script instantiates its own copy ----
type Compiled = { variant: QuickJSSyncVariant; wasmModule: WebAssembly.Module }
let compiledPromise: Promise<Compiled> | null = null
const compile = (): Promise<Compiled> => {
  if (!compiledPromise) {
    const p = (async () => {
      // Read the .wasm ourselves: a string path works inside the asar, and no loader has to find it.
      const file = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
      const wasmModule = await WebAssembly.compile(readFileSync(file))
      const variant = (await import('@jitl/quickjs-wasmfile-release-sync')).default
      return { variant, wasmModule }
    })()
    compiledPromise = p
    p.catch(() => {
      if (compiledPromise === p) compiledPromise = null
    })
  }
  return compiledPromise
}
const newInstance = async () => {
  const { variant, wasmModule } = await compile()
  return newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmModule }))
}

// ---- at most 2 scripts at a time; the rest wait in line ----
let running = 0
const waiting: Array<() => void> = []
const takeSlot = (signal: AbortSignal): Promise<boolean> => {
  if (signal.aborted) return Promise.resolve(false)
  if (running < MAX_SCRIPTS) {
    running++
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const go = (): void => {
      signal.removeEventListener('abort', leave)
      running++
      resolve(true)
    }
    const leave = (): void => {
      const i = waiting.indexOf(go)
      if (i >= 0) waiting.splice(i, 1)
      resolve(false)
    }
    waiting.push(go)
    signal.addEventListener('abort', leave, { once: true })
  })
}
const freeSlot = (): void => {
  running--
  waiting.shift()?.()
}

// Runs inside the script's own world. __call and __log are taken into closures and removed from the global,
// so the script cannot reach the bridge directly.
const PRELUDE = `(() => {
  const call = globalThis.__call, log = globalThis.__log
  delete globalThis.__call
  delete globalThis.__log
  const fmt = (v) => {
    if (typeof v === 'string') return v
    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s } catch { return String(v) }
  }
  const out = (...a) => { log(a.map(fmt).join(' ')) }
  globalThis.console = Object.freeze({ log: out, info: out, warn: out, error: out })
  globalThis.tools = Object.freeze({
    call: async (name, args) => {
      const r = JSON.parse(await call(String(name), JSON.stringify(args ?? {})))
      if (!r.ok) throw new Error(r.error)
      try { return JSON.parse(r.text) } catch { return r.text }
    }
  })
})()`

const cut = (text: string, max: number): string => {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= max) return text
  const head = buf.subarray(0, max).toString('utf8').replace(/\uFFFD+$/, '')
  return head + L('core.script.outputCut')
}

const failText = (reason: Reason): string => {
  switch (reason) {
    case 'timeout':
      return L('core.script.wentOverSeconds', { seconds: SCRIPT_WALL_MS / 1000 })
    case 'cpu':
      return L('core.script.usedTooMuchProcessingTime')
    case 'memory':
      return L('core.script.usedTooMuchMemory')
    case 'aborted':
      return L('core.script.wasStoppedWithTheReply')
    case 'calls':
      return L('core.script.wentOverCalls', { max: SCRIPT_MAX_CALLS })
    default:
      return L('core.script.failed')
  }
}

async function execute(run: ScriptRun, maxOutputBytes: number): Promise<ScriptOutcome> {
  const t0 = Date.now()
  const deadline = t0 + SCRIPT_WALL_MS
  const logs: string[] = []
  let logBytes = 0
  let logCut = false
  let calls = 0
  let failedCalls = 0
  let callsExceeded = false
  let inFlight = 0
  const lineUp: Array<() => void> = []
  const deferreds = new Set<QuickJSDeferredPromise>()
  let stopReason: Reason | null = null // sticky: once set, the interrupt handler keeps interrupting
  let result: { ok: boolean; value?: string; error?: string; reason?: Reason } | null = null
  let finished = false
  let wake: () => void = () => {}
  const woken = new Promise<void>((r) => (wake = r))
  let sliceStart = 0
  let cpu = 0

  let rt: QuickJSRuntime | null = null
  let ctx: QuickJSContext | null = null
  let promiseHandle: QuickJSHandle | null = null
  let timer: NodeJS.Timeout | undefined
  const onAbort = (): void => end({ ok: false, reason: 'aborted' })

  function end(r: NonNullable<typeof result>): void {
    if (finished) return
    finished = true
    if (stopReason && !r.ok) r = { ...r, reason: stopReason }
    result = r
    wake()
  }
  const stop = (reason: Reason): void => {
    stopReason ??= reason
  }

  // The script's own error, in plain words; QuickJS's own messages are translated for the common cases.
  const messageOf = (h: QuickJSHandle): string => {
    let v: unknown
    try {
      v = ctx!.dump(h)
    } catch {
      return L('core.script.unknownError')
    }
    const msg = v && typeof v === 'object' && 'message' in v ? String((v as { message: unknown }).message) : typeof v === 'string' ? v : JSON.stringify(v)
    return msg
  }
  const scriptFailed = (msg: string): void => {
    if (/out of memory/i.test(msg)) stop('memory')
    const reason: Reason = callsExceeded && /chamadas|calls/.test(msg) ? 'calls' : /out of memory/i.test(msg) ? 'memory' : 'error'
    const text = /stack overflow|call stack/i.test(msg) ? L('core.script.keptCallingItself') : msg
    end({ ok: false, reason, error: reason === 'error' ? text : undefined })
  }

  // Every entry into the VM goes through here, so the 300 ms slice and the 10 s total are measured right.
  const slice = <T>(fn: () => T): T => {
    sliceStart = Date.now()
    try {
      return fn()
    } finally {
      cpu += Date.now() - sliceStart
      sliceStart = 0
    }
  }

  const pump = (): void => {
    if (finished || !rt || !ctx) return
    try {
      const r = slice(() => rt!.executePendingJobs())
      if (r.error) {
        const msg = messageOf(r.error)
        r.error.dispose()
        return scriptFailed(msg)
      }
      const st = ctx.getPromiseState(promiseHandle!)
      if (st.type === 'pending') return
      if (st.type === 'rejected') {
        const msg = messageOf(st.error)
        st.error.dispose()
        return scriptFailed(msg)
      }
      let value: string | undefined
      try {
        const v = slice(() => ctx!.dump(st.value))
        value = v === undefined || v === null ? undefined : typeof v === 'string' ? v : JSON.stringify(v, null, 2)
      } catch {
        value = L('core.script.resultUnreadable')
      }
      st.value.dispose()
      end({ ok: true, value })
    } catch (e) {
      scriptFailed(e instanceof Error ? e.message : String(e))
    }
  }

  const settle = (d: QuickJSDeferredPromise, payload: unknown): void => {
    // Late answers (the script is over, the reply stopped) land here and do nothing.
    if (finished || !ctx?.alive || !d.alive || !deferreds.has(d)) return
    try {
      const h = ctx.newString(JSON.stringify(payload))
      try {
        d.resolve(h)
      } finally {
        h.dispose()
      }
      deferreds.delete(d)
      d.dispose()
    } catch (e) {
      deferreds.delete(d)
      try {
        d.dispose()
      } catch {
        /* the cleanup in finally decides whether the module is still fine */
      }
      return scriptFailed(e instanceof Error ? e.message : String(e))
    }
    pump()
  }

  const startCall = async (d: QuickJSDeferredPromise, name: string, argsJson: string): Promise<void> => {
    // Never settle inside the VM's own call, and give the event loop a turn between slices: a chain of
    // instant answers would otherwise keep the whole process busy for as long as the script runs.
    await new Promise<void>((r) => setImmediate(r))
    // Once the script is over or the reply stopped, no new host call starts; the deferred is disposed in cleanup.
    if (finished || run.signal.aborted) return
    if (calls >= SCRIPT_MAX_CALLS) {
      callsExceeded = true
      return settle(d, { ok: false, error: L('core.script.wentOverTheLimitOfCalls', { max: SCRIPT_MAX_CALLS }) })
    }
    calls++
    if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((r) => lineUp.push(r))
    if (finished || run.signal.aborted) return
    inFlight++
    let out: ScriptCallResult
    try {
      let args: unknown = {}
      try {
        args = argsJson ? JSON.parse(argsJson) : {}
      } catch {
        args = null
      }
      out =
        args && typeof args === 'object' && !Array.isArray(args)
          ? await run.call(name, args as Record<string, unknown>)
          : { ok: false, error: L('core.script.paramsMustBeAnObject') }
    } catch (e) {
      out = { ok: false, error: e instanceof Error ? e.message : String(e) }
    } finally {
      inFlight--
      lineUp.shift()?.()
    }
    if (!out.ok) failedCalls++
    settle(d, out)
  }

  try {
    if (run.signal.aborted) return { ok: false, output: '', error: failText('aborted'), reason: 'aborted', calls, failedCalls, ms: Date.now() - t0 }
    const mod = await newInstance()
    rt = mod.newRuntime()
    rt.setMemoryLimit(MEMORY_LIMIT)
    rt.setMaxStackSize(STACK_LIMIT)
    rt.setInterruptHandler(() => {
      if (stopReason) return true
      const now = Date.now()
      if (run.signal.aborted) stop('aborted')
      else if (now > deadline) stop('timeout')
      else if (sliceStart && (now - sliceStart > SLICE_MS || cpu + (now - sliceStart) > CPU_MS)) stop('cpu')
      return stopReason !== null
    })
    ctx = rt.newContext()

    const fnCall = ctx.newFunction('__call', (nameH, argsH) => {
      const d = ctx!.newPromise()
      deferreds.add(d)
      void startCall(d, ctx!.getString(nameH), ctx!.getString(argsH))
      return d.handle
    })
    ctx.setProp(ctx.global, '__call', fnCall)
    fnCall.dispose()
    const fnLog = ctx.newFunction('__log', (lineH) => {
      const line = ctx!.getString(lineH)
      if (logBytes < LOG_CAP) {
        logs.push(line)
        logBytes += Buffer.byteLength(line) + 1
      } else if (!logCut) {
        logCut = true
        logs.push(L('core.script.wroteTooMuch'))
      }
    })
    ctx.setProp(ctx.global, '__log', fnLog)
    fnLog.dispose()

    const pre = slice(() => ctx!.evalCode(PRELUDE, 'prelude.js'))
    if (pre.error) {
      const msg = messageOf(pre.error)
      pre.error.dispose()
      scriptFailed(msg)
    } else {
      pre.value.dispose()
      const main = slice(() => ctx!.evalCode(`(async () => {\n${run.code}\n})()`, 'script.js'))
      if (main.error) {
        const msg = messageOf(main.error)
        main.error.dispose()
        scriptFailed(msg)
      } else {
        promiseHandle = main.value
        timer = setTimeout(() => {
          stop('timeout')
          end({ ok: false, reason: 'timeout' })
        }, Math.max(0, deadline - Date.now()))
        run.signal.addEventListener('abort', onAbort, { once: true })
        if (run.signal.aborted) onAbort()
        pump()
        await woken
      }
    }
  } catch (e) {
    stopReason ??= null
    if (!finished) end({ ok: false, reason: 'error', error: e instanceof Error ? e.message : String(e) })
  } finally {
    if (timer) clearTimeout(timer)
    run.signal.removeEventListener('abort', onAbort)
    finished = true
    // Nothing is freed one by one: this script's instance (runtime, context, handles) goes with it.
    deferreds.clear()
    promiseHandle = null
    ctx = null
    rt = null
    while (lineUp.length) lineUp.shift()?.()
  }

  const r = result as { ok: boolean; value?: string; error?: string; reason?: Reason } | null
  const reason = r && !r.ok ? (r.reason ?? 'error') : undefined
  const body = logs.join('\n')
  const output = cut([body, r?.value ?? ''].filter(Boolean).join('\n'), maxOutputBytes)
  const ms = Date.now() - t0
  if (!r || r.ok) return { ok: true, output, calls, failedCalls, ms }
  const error = reason === 'error' ? (r.error ?? failText('error')) : failText(reason!)
  return { ok: false, output, error, reason, calls, failedCalls, ms }
}

export async function runScript(run: ScriptRun, maxOutputBytes: number): Promise<ScriptOutcome> {
  const empty = (reason: Reason, error: string): ScriptOutcome => ({ ok: false, output: '', error, reason, calls: 0, failedCalls: 0, ms: 0 })
  try {
    if (!(await takeSlot(run.signal))) return empty('aborted', failText('aborted'))
    try {
      return await execute(run, maxOutputBytes)
    } finally {
      freeSlot()
    }
  } catch (e) {
    return empty('error', e instanceof Error ? e.message : String(e))
  }
}
