// A quick web search during a call: public, current things a person asks about. The search is the app's own
// (web-tools.ts). It only searches, never opens an address, and what comes back is marked as someone else's text.
import { L } from '../../shared/lang'
import { searchWeb, type WebResult } from '../web-tools'

const RESULTS = 4
const TEXT_MAX = 900 // of each result
const QUERY_MAX = 300
const WAIT_MS = 10_000 // under the link program's own wait for a tool, every try included
const TRIES = 3 // the free search turns some away when many come together, and takes them a moment later
const AGAIN_MS = 1_000

export const SEARCHES_PER_CALL = 10 // the search has no key: its allowance is shared by the whole team

const DATE = /^(\d{1,2}\/\d{1,2}(\/\d{2,4})?|\d{4}-\d{2}-\d{2}|\d{1,2}[-.]\d{1,2}[-.](19|20)\d\d)$/
const YEARS = /^(19|20)\d\d([-/](19|20)\d\d)?$/
const LAW = /^\d{1,2}\.\d{3}\/(19|20)\d\d$/ // "13.709/2018"

// Dates, years and laws, with at most one short number (the hour) next to a date.
function isWhen(run: string): boolean {
  const parts = run.trim().split(/\s+(?:-\s+)?|(?<=\/\d{4})-/)
  const rest = parts.filter((x) => !DATE.test(x) && !YEARS.test(x) && !LAW.test(x))
  return !rest.length || (rest.length === 1 && /^\d{1,2}$/.test(rest[0]!) && parts.some((x) => DATE.test(x)))
}

// The search is another company's: e-mails and long numbers (phones, documents) don't go to it. Dates and years do.
export function scrub(query: string): string {
  return query
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\S+@\S+/g, ' ')
    .replace(/\+?\(?\d[\d\s().\-/]*\d/g, (n) => (n.replace(/\D/g, '').length >= 8 && !isWhen(n) ? ' ' : n))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, QUERY_MAX)
}

const clean = (t: string, max: number): string => t.replace(/https?:\/\/\S+/g, '').replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

const site = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const line = (r: WebResult): string => [[clean(r.title ?? '', 150), site(r.url), clean(r.published ?? '', 10)].filter(Boolean).join(' · '), clean(r.text ?? '', TEXT_MAX)].filter(Boolean).join('\n')

async function search(query: string, signal: AbortSignal): Promise<WebResult[]> {
  for (let left = TRIES - 1; ; left--) {
    try {
      return await searchWeb(query, RESULTS, (url, init) => fetch(url, { ...init, signal }))
    } catch (e) {
      if (!left || signal.aborted) throw e
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS))
    }
  }
}

export async function searchForCall(asked: string): Promise<{ text: string; isError?: boolean }> {
  const query = scrub(asked)
  if (!query) return { text: L('core.calls.tool.sayWhat') }
  const started = Date.now()
  // Time and outcome only: nothing asked, nothing found.
  const done = (how: string): void => console.log('[calls]', `searched the web in ${Date.now() - started}ms (${how})`)
  const signal = AbortSignal.timeout(WAIT_MS)
  try {
    const found = await search(query, signal)
    done(`${found.length} results`)
    if (!found.length) return { text: L('core.calls.tool.nothingFound') }
    return { text: L('core.calls.tool.webFound', { results: `<web>\n${found.slice(0, RESULTS).map(line).join('\n\n')}\n</web>` }) }
  } catch {
    done(signal.aborted ? 'too slow' : 'failed')
    return { text: L(signal.aborted ? 'core.calls.tool.tooSlow' : 'core.calls.tool.lookupFailed'), isError: true }
  }
}
