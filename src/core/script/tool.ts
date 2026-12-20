// rodar_script: the tool the agent sees, and the rules of what a script may do and how its end is told.
// The script itself runs in ./sandbox; runs.ts wires the two (the script's calls go through the same
// connector path as the model's own, with `via` set).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { L } from '../../shared/lang'
import { SCRIPT_MAX_CALLS, SCRIPT_TOOL, SCRIPT_WALL_MS } from '../../shared/script'
import { contentText, errorReason } from '../connectors'
import type { ToolDef } from '../gateway'
import { canonical } from '../policy'
import type { ScriptCallResult, ScriptOutcome } from './sandbox'

const WHAT_MAX = 160 // the agent's one-line description, as kept on the row
const REPEAT_LIMIT = 3 // the same call, the same arguments, this many times in a row: an error to the script
const SAVE_EVERY_MS = 500 // the row's inner calls save the reply at most this often while the script runs

export const RODAR_SCRIPT: ToolDef = {
  name: SCRIPT_TOOL,
  description: L('core.script.toolDescription', {
    maxCalls: SCRIPT_MAX_CALLS,
    seconds: SCRIPT_WALL_MS / 1000,
    callSyntax: "await tools.call('tool_name', { ...arguments })",
    example: `const r = await tools.call('linear_list_issues', { state: 'open' })
const by = {}
for (const i of r.issues) by[i.assignee ?? 'nobody'] = (by[i.assignee ?? 'nobody'] ?? 0) + 1
return by`
  }),
  inputSchema: {
    type: 'object',
    properties: {
      codigo: { type: 'string', description: L('core.script.codeParam') },
      o_que_faz: { type: 'string', maxLength: WHAT_MAX, description: L('core.script.whatParam') }
    },
    required: ['codigo', 'o_que_faz']
  }
}

// What the agent sent, checked.
export function readScriptArgs(args: Record<string, unknown>): { code: string; what: string } | { error: string } {
  const code = typeof args['codigo'] === 'string' ? args['codigo'] : ''
  if (!code.trim()) return { error: L('core.script.codeMissing') }
  const what = typeof args['o_que_faz'] === 'string' ? args['o_que_faz'].replace(/\s+/g, ' ').trim().slice(0, WHAT_MAX) : ''
  return { code, what }
}

// The script's own state while it runs: which row its calls belong to, when the reply was last saved for
// them, and the call it made last (the same one over and over is a loop, not work).
export interface ScriptVia {
  stepId: string
  signal: AbortSignal
  savedAt: number
  last?: { key: string; n: number }
}

export const newScriptVia = (stepId: string, signal: AbortSignal): ScriptVia => ({ stepId, signal, savedAt: 0 })

// True when the same call came REPEAT_LIMIT times in a row.
export function repeatedInScript(via: ScriptVia, name: string, args: Record<string, unknown>): boolean {
  const key = `${name} ${canonical(args)}`
  via.last = { key, n: via.last?.key === key ? via.last.n + 1 : 1 }
  return via.last.n >= REPEAT_LIMIT
}

// Whether a save for an inner call is due: the rows of a 50-call script would otherwise save 100 times.
export function saveDue(via: ScriptVia, now = Date.now()): boolean {
  if (now - via.savedAt < SAVE_EVERY_MS) return false
  via.savedAt = now
  return true
}

export const scriptRepeatedMessage = (): string =>
  L('core.script.repeatedCall', { limit: REPEAT_LIMIT })

export const scriptStoppedMessage = (): string => L('core.script.stopped')

// An inner call that isn't a connector's read: it never runs.
export const scriptRefusedMessage = (name: string): string =>
  L('core.script.refused', { name })

export const scriptTooBigMessage = (): string =>
  L('core.script.resultTooBig')

// What a call came back with, for the script: the first text block, whole (never the model's 40 KB cut,
// which would break JSON the script parses).
export const rawText = (r: CallToolResult): string => {
  const first = r.content.find((c) => c.type === 'text')
  return first && first.type === 'text' ? first.text : contentText(r)
}

export const toScriptCallResult = (r: CallToolResult): ScriptCallResult => (r.isError ? { ok: false, error: errorReason(r) } : { ok: true, text: rawText(r) })

// The name a harness shows the model carries the gateway's prefix (Claude Code: mcp__tucano__x; others
// tucano__x, tucano.x, tucano_x), and a script is written with what the model sees: the gateway knows it as x.
const HARNESS_PREFIXES = ['mcp__tucano__', 'tucano__', 'tucano.', 'tucano_']
export function scriptToolName(name: string, known: (n: string) => boolean): string {
  if (known(name)) return name
  const p = HARNESS_PREFIXES.find((p) => name.startsWith(p) && known(name.slice(p.length)))
  return p ? name.slice(p.length) : name
}

export const scriptCallFailed =(e: unknown): ScriptCallResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) })

// Why a script stopped, in plain words.
export function scriptWhy(o: ScriptOutcome): string {
  switch (o.reason) {
    case 'timeout':
      return L('core.script.whyTimeout', { seconds: SCRIPT_WALL_MS / 1000 })
    case 'cpu':
      return L('core.script.whyCpu')
    case 'memory':
      return L('core.script.whyMemory')
    case 'aborted':
      return L('core.script.whyAborted')
    case 'calls':
      return L('core.script.whyCalls', { max: SCRIPT_MAX_CALLS })
    default:
      return o.error?.trim() || L('core.script.whyError')
  }
}

const size = (bytes: number): string => (bytes < 1000 ? `${bytes} B` : `${Math.round(bytes / 1000).toLocaleString()} KB`)
const seconds = (ms: number): string => `${Math.max(0.1, Math.round(ms / 100) / 10)} s`

// The script's row when it ends well ("12 chamadas · 3 KB").
export function scriptSummary(o: ScriptOutcome): string {
  const n = o.calls
  // Calls refused before running (an unknown or non-read tool) have no row of their own: the count says them.
  const failed = o.failedCalls ? ` · ${L('core.script.nFailed', { n: o.failedCalls })}` : ''
  return `${L('core.script.nCalls', { n })}${failed} · ${size(Buffer.byteLength(o.output, 'utf8'))}`
}

// The script's row when it fails.
export const scriptFailure = (o: ScriptOutcome): string => L('core.script.stoppedBeforeFinishingWhy', { why: scriptWhy(o) })

// What the model reads: the output, then how the calls went.
export function scriptText(o: ScriptOutcome): string {
  const ok = Math.max(0, o.calls - o.failedCalls)
  const stats = L('core.script.stats', { calls: o.calls, ok, failed: o.failedCalls, seconds: seconds(o.ms) })
  if (!o.ok) {
    const failure = L('core.script.scriptStopped', { why: scriptWhy(o) })
    return [o.output.trim() ? L('core.script.outputSoFar', { output: o.output }) : '', failure, `[${stats}]`].filter(Boolean).join('\n\n')
  }
  const body = o.output.trim() ? o.output : L('core.script.returnedNothing')
  return `${body}\n\n[${stats}]`
}
