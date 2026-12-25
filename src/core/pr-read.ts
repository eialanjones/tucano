// Reads one pull request from GitHub through the team's GitHub connector (`pull_request_read`), for src/core/pr-watch.ts.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { TrainPr } from '../shared/types'
import { githubRepo } from './train-prs'

export interface PrState {
  state: 'open' | 'closed'
  merged: boolean
  mergedAt?: number | undefined
  mergeable?: string | undefined // GitHub's mergeable_state; 'dirty' is a conflict, 'unknown' says nothing
  sha?: string | undefined
  failed?: string | undefined // the name of a check that failed on `sha`
  outAt?: string | undefined // left out of the backend's tested train (TRAIN_CHECK failed): when, '' if unsaid
}
// 'bad': this PR can't be read (missing, or an answer that makes no sense); 'stop': none can for now (limit, sign-in).
export type PrReading = PrState | 'bad' | 'stop'
export type ReadPr = (pr: TrainPr) => Promise<PrReading>

// The status the backend's CI writes about the train a PR is in: a failure means it was left out.
const TRAIN_CHECK = 'pré-trem'
const LEFT_OUT = 'ficou fora' // it also fails when another check of the PR does, before any train
const STOP_RE = /rate limit|bad credentials|(?:^|[\s:])(?:401|403)(?:\s|$)/i

const textOf = (r: CallToolResult): string => (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ')

export function githubReader(call: (tool: string, args: Record<string, unknown>) => Promise<CallToolResult>): ReadPr {
  return async (pr) => {
    const ask = async (method: 'get' | 'get_status'): Promise<Record<string, unknown> | 'bad' | 'stop'> => {
      const r = await call('pull_request_read', { ...githubRepo(pr.repo), pullNumber: pr.n, method })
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
    // Statuses come one by one, so a failure can follow green ones and a re-run can turn green on the same head: each read asks again.
    if (out.state !== 'open' || out.mergeable === 'dirty' || out.mergeable === 'clean' || !out.sha) return out
    const status = await ask('get_status')
    if (status === 'stop') return 'stop'
    if (status === 'bad') return out
    const checks = Array.isArray(status['statuses']) ? (status['statuses'] as { state?: unknown; context?: unknown; description?: unknown; updated_at?: unknown }[]) : []
    // Only a check's own 'failure' counts: 'error' is the infrastructure's, and the overall state mixes the two.
    const leftOut = checks.find((c) => c.state === 'failure' && c.context === TRAIN_CHECK && String(c.description).startsWith(LEFT_OUT))
    const failed = leftOut ?? checks.find((c) => c.state === 'failure')
    if (leftOut) out.outAt = String(leftOut.updated_at ?? '')
    out.failed = failed ? String(failed.context ?? '') : undefined
    return out
  }
}
