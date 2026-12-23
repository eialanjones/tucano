// Reads one pull request from GitHub through the team's GitHub connector (`pull_request_read`), for src/core/pr-watch.ts.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { TrainPr } from '../shared/types'
import { PR_OWNER, WATCHED_REPOS } from './train-prs'

export interface PrState {
  state: 'open' | 'closed'
  merged: boolean
  mergedAt?: number | undefined
  mergeable?: string | undefined // GitHub's mergeable_state; 'dirty' is a conflict, 'unknown' says nothing
  sha?: string | undefined
  failed?: string | undefined // the name of a check that failed on `sha`
  settled?: string | undefined // the head whose checks won't change the answer any more
}
// 'bad': this PR can't be read (missing, or an answer that makes no sense); 'stop': none can for now (limit, sign-in).
export type PrReading = PrState | 'bad' | 'stop'
// `prev`: what the last read of it said.
export type ReadPr = (pr: TrainPr, prev: PrState | undefined) => Promise<PrReading>

const STOP_RE = /rate limit|bad credentials|(?:^|[\s:])(?:401|403)(?:\s|$)/i

const textOf = (r: CallToolResult): string => (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ')

export function githubReader(call: (tool: string, args: Record<string, unknown>) => Promise<CallToolResult>): ReadPr {
  return async (pr, prev) => {
    const ask = async (method: 'get' | 'get_status'): Promise<Record<string, unknown> | 'bad' | 'stop'> => {
      const r = await call('pull_request_read', { owner: PR_OWNER, repo: WATCHED_REPOS[pr.repo], pullNumber: pr.n, method })
      const text = textOf(r)
      if (r.isError) {
        const stop = STOP_RE.test(text)
        console.error('[pr-watch]', `${pr.repo} #${pr.n}`, method, stop ? 'refused, reading stops for a while' : 'failed')
        return stop ? 'stop' : 'bad'
      }
      try {
        const v = JSON.parse((r.content?.[0] as { text?: string } | undefined)?.text ?? '') as unknown
        if (v && typeof v === 'object') return v as Record<string, unknown>
      } catch {
        // not JSON: said below
      }
      console.error('[pr-watch]', `${pr.repo} #${pr.n}`, method, 'unreadable answer')
      return 'bad'
    }
    const got = await ask('get')
    if (typeof got === 'string') return got
    if (got['state'] !== 'open' && got['state'] !== 'closed') return 'bad'
    const sha = (got['head'] as { sha?: unknown } | undefined)?.sha
    const mergedAt = Date.parse(String(got['merged_at'] ?? ''))
    const out: PrState = {
      state: got['state'],
      merged: got['merged'] === true,
      ...(Number.isFinite(mergedAt) ? { mergedAt } : {}),
      ...(typeof got['mergeable_state'] === 'string' ? { mergeable: got['mergeable_state'] } : {}),
      ...(typeof sha === 'string' ? { sha } : {})
    }
    // What the checks of this same head already said.
    if (prev && prev.sha === out.sha) Object.assign(out, { failed: prev.failed, settled: prev.settled })
    if (out.state !== 'open' || out.mergeable === 'dirty' || out.mergeable === 'clean' || !out.sha || out.settled === out.sha) return out
    const status = await ask('get_status')
    if (status === 'stop') return 'stop'
    if (status === 'bad') return out
    const checks = Array.isArray(status['statuses']) ? (status['statuses'] as { state?: unknown; context?: unknown }[]) : []
    // Only a check's own 'failure' counts: 'error' is the infrastructure's, and the overall state mixes the two.
    const failed = checks.find((c) => c.state === 'failure')
    out.failed = failed ? String(failed.context ?? '') : undefined
    out.settled = failed || (checks.length > 0 && checks.every((c) => c.state !== 'pending')) ? out.sha : undefined
    return out
  }
}
