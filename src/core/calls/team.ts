// A team caller an admin linked to their person here (CallLookup.personId): the number says who is speaking, so what
// they ask for runs as theirs, in a thread of its own per call, and they may approve out loud what waits for them.
// Nothing can be said to the voice unasked: what comes of the work goes with the answer to its next tool.
import type { CallLookup, CallSettings } from '../../shared/calls'
import { L } from '../../shared/lang'
import type { VoiceAsk, VoiceDesk, VoiceNews, VoicePlace } from '../voice-desk'
import type { Live } from './record'

export interface Work {
  at: VoicePlace
  person: string
  request: string // the latest one
  told: Set<string> // news, and approvals only the screen decides, the voice already got
  offered: Map<string, number> // when each approval was last put to them: left unanswered, it may be asked again
  asking?: boolean // the agent asked them something in that work
}

export const HEAVY_MS = 2 * 60_000 // a heavy change or approval not answered by then is dropped

const SAID_MAX = 1_500
const LOOK_EVERY_MS = 1_000
const QUIET_LOOKS = 3 // between an answer from another agent and the reply that takes it up, nothing shows for a moment
const NEWS = { done: 'core.calls.tool.helpSaid', asking: 'core.calls.tool.helpAsks', failed: 'core.calls.tool.helpFailed' } as const

export function linkedPerson(s: CallSettings, chat: string, admin: (id: string) => boolean, linked: (personId: string) => boolean): string | undefined {
  const l = s.lookups.find((x) => x.chat === chat && !x.own && admin(x.by))
  return l?.personId && linked(l.personId) ? l.personId : undefined
}

// The callers as an admin's change leaves them. Each keeps the admin who allowed them. One whose admin is no longer an
// admin is left out, to be allowed again by someone: never moved to another admin's accounts.
export function mergeLookups(given: CallLookup[], cur: CallLookup[], by: string, admin: (id: string) => boolean, mayLink: (by: string, personId: string) => boolean): CallLookup[] {
  return given.flatMap((l) => {
    const had = cur.find((x) => x.chat === l?.chat)
    // One that comes with an admin but isn't kept anymore is an old copy of the list.
    if (had ? !admin(had.by) : l?.by) return []
    // An older app doesn't say these: they stay as they were.
    const own = typeof l?.own === 'boolean' ? l.own : had?.own
    const change = typeof l?.change === 'boolean' ? l.change : had?.change
    const asked = typeof l?.personId === 'string' ? l.personId : had?.personId // '': no longer linked
    const personId = asked && asked !== had?.personId && !mayLink(by, asked) ? had?.personId : asked
    const reach = (x: { own?: boolean; change?: boolean }): number => (!x.own ? 2 : x.change ? 1 : 0)
    // Let to do more than before: that is on whoever let them.
    return [{ chat: l?.chat, by: had && reach({ own, change }) <= reach(had) ? had.by : by, own, change, personId }]
  })
}

const key = (n: VoiceNews): string => `${n.id} ${n.at}`

function untold(desk: VoiceDesk, call: Live, w: Work): { news: VoiceNews[]; asks: VoiceAsk[] } {
  return {
    news: desk.news(w.at, call.row.startedAt).filter((n) => !w.told.has(key(n))),
    asks: desk.asks(w.at, w.person).filter((a) => !w.told.has(a.id) && call.pending?.approval !== a.id && Date.now() - (w.offered.get(a.id) ?? 0) >= HEAVY_MS)
  }
}

// What there is to tell now; '' when nothing. One approval at a time, and only with nothing else waiting for a yes:
// it becomes what `confirmar_mudanca` answers.
export function report(desk: VoiceDesk, call: Live): string {
  const w = call.work
  if (!w) return ''
  if (call.pending?.heavy && Date.now() - call.pending.at >= HEAVY_MS) call.pending = undefined
  const { news, asks } = untold(desk, call, w)
  const out = news.map((n) => {
    w.told.add(key(n))
    if (n.state === 'asking') w.asking = true
    return `${L(NEWS[n.state])}\n${n.text.trim().slice(0, SAID_MAX)}`
  })
  const a = call.pending ? undefined : asks[0]
  if (a) {
    if (a.inApp) w.told.add(a.id)
    else {
      w.offered.set(a.id, Date.now())
      call.pending = { approval: a.id, args: '', summary: a.what, at: Date.now(), heavy: true }
    }
    out.push(a.inApp ? L('core.calls.tool.approvalInApp', { what: a.what }) : L('core.calls.tool.approvalAsk', { what: a.what, many: a.many ?? 1 }))
  }
  return out.join('\n\n')
}

// Waits while somebody still owes the work an answer, until an approval shows or the time is up. `expect`: something
// was just approved, so its outcome is waited for even before it shows as running.
export async function awaitWork(desk: VoiceDesk, call: Live, until: number, expect = false): Promise<void> {
  const w = call.work
  if (!w) return
  let busy = false
  let quiet = 0
  while (call.row.state === 'live' && Date.now() < until) {
    const { news, asks } = untold(desk, call, w)
    if (asks.length) return
    if (desk.owed(w.at)) {
      busy = true
      quiet = 0
    } else if (busy ? news.length && ++quiet >= QUIET_LOOKS : news.length || !expect) return
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))
  }
}

// Something of the work the voice never got to tell, or still under way.
export function leftOver(desk: VoiceDesk, call: Live): boolean {
  const w = call.work
  return !!w && (desk.owed(w.at) || desk.news(w.at, call.row.startedAt).some((n) => !w.told.has(key(n))) || desk.asks(w.at, w.person).length > 0)
}
