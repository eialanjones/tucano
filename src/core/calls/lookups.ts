// What an agent can look up while it talks: the plain reads of the connectors it already has, for the callers an
// admin allowed (CallSettings.lookups). Nothing here writes, and nothing asks: a tool that isn't a plain read
// isn't on the list. A connector each person connects is read on the account of the admin who allowed the caller.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { L } from '../../shared/lang'
import type { Agent, Connector, ConnectorTool } from '../../shared/types'
import { forReaders } from '../../shared/composio'
import { nodeOf } from '../../shared/node-link'
import { allowed } from '../policy'

const ABOUT_MAX = 700 // of a tool's description, in the list
const LIST_MAX = 40_000 // characters of the whole list: it goes with every sentence of the call
const RESULT_MAX = 6_000
const HELP_MAX = 3_000
const NOT_LOOKUPS = /^(prepare|build|organize)[A-Z_]/ // marked as reads, but they set a card up instead of answering
const AGAIN_MS = 1_200 // before asking again a server that is taking too many at once
const WAIT_MS = 12_000 // under the link program's own wait for a tool

export type ReadTool = ConnectorTool & { inputSchema?: Record<string, unknown> }

export interface LookupDeps {
  agent(id: string): Agent | undefined
  admin(personId: string): boolean
  connectors(): Connector[]
  up(c: Connector, personId?: string): boolean // connected; with a person, that person's own account
  tools(connectorId: string): ReadTool[]
  call(connectorId: string, tool: string, args: Record<string, unknown>, personId?: string): Promise<CallToolResult>
  text(r: CallToolResult): string
}

export interface Lookup {
  key: string // "1.listProducts": the connector's place in the list, since two may have a tool of the same name
  connector: Connector
  tool: ReadTool
  account?: string
  head?: string // what the list calls where it comes from, in place of the connector's name
  changes?: true // it writes: never asked twice
  bind?(args: Record<string, unknown>): Record<string, unknown> | undefined // the caller's own account, filled in here (client-account.ts); undefined: not one of the choices
  pick?(text: string, args: Record<string, unknown>): string | undefined // what of the answer may go back; undefined: it couldn't be told
}

// `by`: the admin who allowed this caller. None left of them (removed, no longer an admin): no lookups.
export function lookupsFor(deps: LookupDeps, agentId: string, by: string): Lookup[] {
  const agent = deps.agent(agentId)
  if (!agent || agent.archived || !deps.admin(by)) return []
  const out: Lookup[] = []
  let place = 0
  for (const c of deps.connectors()) {
    const account = c.scope === 'person' ? by : undefined
    // A lent computer's commands are never for a call.
    if (nodeOf(c.url) || !deps.up(c, account)) continue
    const reads = deps.tools(c.id).filter((t) => t.cls === 'read' && !t.highRisk && !forReaders(c.url, t.name) && !NOT_LOOKUPS.test(t.name) && allowed(t, agent.grants[c.id]))
    if (!reads.length) continue
    place++
    for (const tool of reads) out.push({ key: `${place}.${tool.name}`, connector: c, tool, ...(account ? { account } : {}) })
  }
  return out
}

interface Prop {
  enum?: unknown[]
  items?: { enum?: unknown[] }
  type?: unknown
}

// "action: listar|doCliente (required), ano": enough to ask right the first time.
function fields(t: ReadTool): string {
  const s = (t.inputSchema ?? {}) as { properties?: Record<string, Prop>; required?: string[] }
  const needed = new Set(Array.isArray(s.required) ? s.required : [])
  return Object.entries(s.properties ?? {})
    .map(([k, p]) => {
      const options = p?.enum ?? p?.items?.enum
      return `${k}${needed.has(k) ? '*' : ''}${p?.type === 'array' ? '[]' : ''}${Array.isArray(options) ? `=${options.slice(0, 40).join('|')}` : ''}`
    })
    .join(', ')
}

const short = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

// Of what the call was given when it was answered, what still holds: a permission taken back counts at once.
export function stillAllowed(given: Lookup[], now: Lookup[]): Lookup[] {
  return given.filter((l) => now.some((n) => n.connector.id === l.connector.id && n.tool.name === l.tool.name && n.account === l.account))
}

// One value where the tool wants a list goes in as a list of one.
function listed(t: ReadTool, args: Record<string, unknown>): Record<string, unknown> {
  const props = ((t.inputSchema ?? {}) as { properties?: Record<string, Prop> }).properties ?? {}
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Object.hasOwn(props, k) && props[k]?.type === 'array' && v !== null && !Array.isArray(v) ? [v] : v]))
}

// The list the voice reads before the call, one line each. Too long for all of them: shorter descriptions first, so
// that no lookup is left out while there is room for its name.
export function lookupList(lookups: Lookup[]): string {
  let list = ''
  for (const about of [ABOUT_MAX, 300, 150, 60]) {
    let last = ''
    list = lookups
      .map((l) => {
        const head = l.connector.id === last ? '' : `${l.head ?? l.connector.name}:\n`
        last = l.connector.id
        return `${head}- ${l.key}(${fields(l.tool)}): ${short(l.tool.description, about)}`
      })
      .join('\n')
    if (list.length <= LIST_MAX) return list
  }
  return list.slice(0, list.lastIndexOf('\n', LIST_MAX))
}

// An answer as the voice needs it: totals and other single values first, lists last (a long one is cut at its end),
// with nothing empty and no links, which can't be said.
function slim(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => slim(x) ?? null) // a row's values keep their places
  if (v && typeof v === 'object') {
    const kept = Object.entries(v).map(([k, x]) => [k, slim(x)] as const).filter(([, x]) => x !== undefined)
    const rank = (x: unknown): number => (Array.isArray(x) ? 2 : typeof x === 'object' ? 1 : 0)
    return kept.length ? Object.fromEntries(kept.sort((a, b) => rank(a[1]) - rank(b[1]))) : undefined
  }
  return v === null || v === '' || (typeof v === 'string' && /^https?:\/\/\S+$/.test(v)) ? undefined : v
}

export function forVoice(text: string): string {
  let out = text.trim()
  try {
    const data: unknown = JSON.parse(out)
    if (data && typeof data === 'object') out = JSON.stringify(slim(data) ?? data)
  } catch {
    // Not JSON: as it came.
  }
  return out.length > RESULT_MAX ? `${out.slice(0, RESULT_MAX)}\n${L('core.calls.tool.cut')}` : out
}

const help = (l: Lookup): string => `${l.key}: ${l.tool.description}\n${JSON.stringify(l.tool.inputSchema ?? {})}`.slice(0, HELP_MAX)

// The needed fields that didn't come and the choices that don't exist, in words; '' when all is there.
export function fieldsMissing(l: Lookup, args: Record<string, unknown>): string {
  const s = (l.tool.inputSchema ?? {}) as { properties?: Record<string, Prop>; required?: string[] }
  const missing = (s.required ?? []).filter((k) => args[k] === undefined || args[k] === null || args[k] === '')
  const wrong = Object.entries(args).filter(([k, v]) => {
    const p = Object.hasOwn(s.properties ?? {}, k) ? s.properties![k] : undefined
    return !p || (Array.isArray(p.enum) && !p.enum.includes(v))
  })
  return [...missing.map((k) => `${k}*`), ...wrong.map(([k]) => k)].join(', ')
}

// `spent`: of WAIT_MS, what was already used up before asking.
export async function runLookup(deps: LookupDeps, lookups: Lookup[], name: string, data: string, spent = 0): Promise<{ text: string; isError?: boolean; slow?: boolean }> {
  const bare = name.trim()
  const named = lookups.filter((l) => l.key === bare || l.tool.name === bare)
  const l = named.find((x) => x.key === bare) ?? named[0]
  if (!l) return { text: L('core.calls.tool.noSuchLookup'), isError: true }
  let args: unknown
  try {
    args = data.trim() ? JSON.parse(data) : {}
  } catch {
    args = undefined
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { text: `${L('core.calls.tool.badData')}\n${help(l)}`, isError: true }
  const asked = listed(l.tool, args as Record<string, unknown>)
  const sent = l.bind ? l.bind(asked) : asked
  if (!sent) return { text: `${L('core.calls.tool.badData')}\n${help(l)}`, isError: true }
  const ask = (): Promise<CallToolResult> => deps.call(l.connector.id, l.tool.name, sent, l.account)
  let timer: NodeJS.Timeout | undefined
  const started = Date.now()
  try {
    const r = await Promise.race([
      ask().catch(async (e: unknown) => {
        if (l.changes || !/\b429\b|too many requests/i.test(e instanceof Error ? e.message : String(e))) throw e
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS))
        return ask()
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), WAIT_MS - spent)
        timer.unref()
      })
    ])
    // The lookup's name and time only: nothing asked, nothing found.
    console.log('[calls]', `looked up ${l.tool.name} in ${Date.now() - started}ms${r ? (r.isError ? ' (refused)' : '') : ' (too slow)'}`)
    if (!r) return { text: L('core.calls.tool.tooSlow'), isError: true, slow: true }
    const text = deps.text(r)
    // A refusal is worded for the team: a client's call only gets how to ask.
    if (r.isError && l.changes) return { text: text.replace(/\b(CRM|staff)\b/gi, '').slice(0, 400), isError: true }
    if (r.isError) return { text: `${l.bind && !l.changes ? L('core.calls.tool.nothingFound') : text.slice(0, 1_000)}\n${help(l)}`, isError: true }
    const picked = l.pick ? l.pick(text, sent) : text
    if (picked === undefined) return { text: L('core.calls.tool.unreadable'), isError: true }
    return { text: forVoice(picked) || L('core.calls.tool.nothingFound') }
  } catch {
    if (l.changes) return { text: L('core.calls.tool.lookupFailed'), isError: true, slow: true } // whether it ran isn't known
    // Its reason may repeat what was asked: only the lookup's name is kept.
    console.log('[calls]', `lookup ${l.tool.name} failed in ${Date.now() - started}ms`)
    return { text: L('core.calls.tool.lookupFailed'), isError: true }
  } finally {
    clearTimeout(timer)
  }
}
