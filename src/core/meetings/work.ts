// What a person of the team asks for out loud, done by the agent with all its tools and the other agents, while the
// meeting goes on: the requests, what comes back of each (however late), and the yes said to what can't be undone.
// Who asked and who said yes come from the captions (asked.ts). With guests in the room nothing of an answer is said.
import { L } from '../../shared/lang'
import { saidNo, saidYes } from '../spoken-yes'
import type { VoiceAsk, VoiceNews, VoicePlace } from '../voice-desk'
import { asks, type Heard, type Order } from './asked'
import type { MeetingsDeps } from './deps'
import type { Line, MeetingRow } from './store'
import { workTask } from './text'

const REQUESTS_PER_MEETING = 20
const AT_ONCE = 2
const FIRST_WAIT_MS = 20_000 // after that the voice goes on and is told later
const WATCH_MS = 2_000
const RECENT_MS = 3 * 60_000
const WHAT_MAX = 200
const RESULT_MAX = 1_500
const CHAT_MAX = 450
const UNHEARD_MS = 15_000 // told, and no turn of the agent's followed
const YES_WAIT_MS = 60_000
const TRIES = 2
const OPEN_AFTER_MS = 2_000
const OVERLAP_MS = 400 // a yes may begin just before the question is over
const SPOKEN_BY_MS = 4_000 // its sound should have started by then
const REPLY_MIN_MS = 600 // a turn sooner than this was under way before it was told
const CONFIRM_WAIT_MS = 8_000 // the tool that carries a yes waits less than the one that asks

export interface ToolAnswer {
  text: string
  isError?: boolean
  sent?(): void // it reached the voice
  dropped?(): void // that voice is gone
}

export interface WorkHost {
  deps: MeetingsDeps
  row: MeetingRow
  heard: Heard
  member(uuid: string): string | undefined
  access(): 'team' | 'guests'
  unsure(): boolean // nobody can be told apart (after a restart)
  searched(): boolean // the voice brought in text from the web
  speaking(): boolean
  accepted(): void // what was asked is being done: not to be asked of another voice again
  teamLines(since: number): Line[] // of the team's people and the agent
  name(): string
  line(): 'ready' | 'busy' | 'off' | 'none' // the voice: can be told now, later, must open, or can't
  quiet(ms: number): boolean // nobody has spoken for this long
  open(): void
  tell(text: string): void
  chat(text: string): Promise<void>
  words<T>(fn: () => T): T // in the meeting's language
  save(): void
  over(): boolean
}

interface Request {
  n: number
  place: VoicePlace
  personId: string
  what: string
  guests: boolean // others were in the room when it was asked
  since: number
  task?: string // waiting for its turn
  running: boolean
  blocked: boolean // waiting for a yes: it holds no place in the line
  asking: boolean // it asked the person something
  question: boolean // its last answer asked something a spoken yes may answer
  put?: number // when that was said out loud
  answers?: string // the person's words, when the next run carries their answer to it
  held: boolean // the tool call still waits for it
  wake?: () => void
}

interface Item {
  request: Request
  kind: VoiceNews['state'] | 'approval'
  text: string
  approval?: VoiceAsk
  tries: number
  dropped?: boolean // a yes was awaited for it once, and lost
}

// Whether a question asks again for the same yes: it asks for leave, and names the same thing.
const LEAVE = /(?<![\p{L}])(?:posso|confirma|confirmar|autoriza|quer que eu|may i|shall i|confirm)(?![\p{L}])/iu
const PLAIN_WORDS = new Set(['posso', 'confirma', 'confirmar', 'fazer', 'você', 'isso', 'esse', 'essa', 'para', 'quer', 'agora', 'mesmo', 'pode', 'como', 'mais', 'this', 'that', 'with'])
const named = (s: string): Set<string> => new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !PLAIN_WORDS.has(w)))
function sameQuestion(text: string, before: string): boolean {
  const had = named(before)
  const now = [...named(text)]
  return LEAVE.test(text) && now.filter((w) => had.has(w)).length >= Math.min(2, now.length)
}

export class Work {
  private requests: Request[] = []
  private queue: Item[] = []
  private flying?: { item: Item; at: number }
  private bound?: { item: Item; id: string; question: string; since: number; at: number } // the question a yes answers: `at`, once it was heard
  private checking = false // a yes is being read
  private seen = new Set<string>()
  private watchedAt = 0

  constructor(private host: WorkHost) {}

  // ---------- asking ----------

  async ask(request: string, answer: boolean): Promise<ToolAnswer> {
    const { host } = this
    if (!request) return { text: L('core.calls.tool.sayWhat') }
    if (host.deps.paused()) return { text: L('core.meetings.tool.paused') }
    if (host.unsure()) return { text: L('core.meetings.tool.afterRestart') }
    const order = await host.heard.order((u) => host.member(u), host.access() === 'guests', () => host.over())
    if (host.over()) return { text: L('core.meetings.tool.repeat') }
    if (!order) return { text: L('core.meetings.tool.repeat') }
    return this.go(order, request, answer, FIRST_WAIT_MS)
  }

  // An order that was read from the captions, on its way.
  private async go(order: Order, request: string, answer: boolean, firstWait: number): Promise<ToolAnswer> {
    const { host } = this
    const kind = host.access()
    host.accepted()
    const mine = [...this.requests].reverse().filter((x) => x.personId === order.personId)
    // A yes heard here, to what an earlier answer asked them: told to the agent once, in that request's thread.
    const yes = order.question && saidYes(order.last, host.name()) ? this.questionTo(order.personId) : undefined
    let r = yes ?? (answer ? mine.find((x) => x.asking || x.question) : undefined)
    const answers = yes || (answer && r?.asking) ? order.last : undefined
    if (!r) {
      if (host.row.asked.length >= REQUESTS_PER_MEETING) return { text: L('core.meetings.tool.enough') }
      const n = host.row.asked.length + 1
      const conversationId = host.deps.dm(host.row.agentId, order.personId)
      const threadId = host.deps.thread(conversationId, `meet ${host.row.id} ${kind} ${n}`, L('core.meetings.helpTitle'))
      r = { n, place: { agentId: host.row.agentId, conversationId, threadId }, personId: order.personId, what: request.slice(0, WHAT_MAX), guests: false, since: Date.now() - 1, running: false, blocked: false, asking: false, question: false, held: false }
      this.requests.push(r)
      host.row.asked.push({ what: r.what, done: false })
    } else host.row.asked[r.n - 1] = { what: r.what, done: false }
    host.save()
    r.asking = r.question = false
    r.answers = answers
    r.guests = kind === 'guests'
    r.task = workTask({ words: order.text, request, lines: host.teamLines(Date.now() - RECENT_MS), guests: kind === 'guests', ...(yes ? { agreed: order.question } : {}) })
    r.held = true
    const wait = this.firstOf(r, firstWait)
    this.pump()
    const item = await wait
    r.held = false
    // The same words don't ask twice.
    const used = (): void => host.heard.from(order.end + 1)
    // A yes is only asked for by itself, and one thing is told at a time.
    if (!item || item.approval || this.flying || this.bound || host.over()) return { text: L(kind === 'guests' ? 'core.meetings.tool.startedGuests' : 'core.meetings.tool.started'), sent: used }
    this.queue = this.queue.filter((x) => x !== item)
    return {
      text: this.say(item),
      sent: () => {
        used()
        this.fly(item)
      },
      dropped: () => this.queue.unshift(item)
    }
  }

  private firstOf(r: Request, ms: number): Promise<Item | undefined> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        r.wake = undefined
        resolve(this.queue.find((i) => i.request === r))
      }
      const timer = setTimeout(done, ms)
      timer.unref()
      r.wake = done
    })
  }

  private pump(): void {
    for (const r of this.requests) {
      if (this.requests.filter((x) => x.running && !x.blocked).length >= AT_ONCE) return
      if (r.task && !r.running) void this.run(r)
    }
  }

  private async run(r: Request): Promise<void> {
    const { host } = this
    const task = r.task!
    r.task = undefined
    r.running = true
    const title = host.words(() => L('core.meetings.helpTitle'))
    // Somebody may have come in while it waited: the stricter of the two. After text from the web, what goes out waits
    // for a yes all the same.
    const act = r.guests || host.access() === 'guests' || host.searched() ? ('guests' as const) : ('team' as const)
    let ran = false
    try {
      ran = !!(await host.deps.run({ agentId: r.place.agentId, personId: r.personId, conversationId: r.place.conversationId, threadId: r.place.threadId, note: title, task, act, ...(r.answers ? { answers: r.answers } : {}) }))
    } catch {
      console.error('[meetings]', 'a request failed')
    }
    r.running = false
    r.blocked = false
    if (!host.over()) {
      this.collect(r)
      if (!ran && !this.queue.some((i) => i.request === r)) this.add({ request: r, kind: 'failed', text: '', tries: 0 })
    }
    this.pump()
  }

  // ---------- what comes back ----------

  private add(item: Item): void {
    this.queue.push(item)
    item.request.wake?.()
  }

  private collect(r: Request): void {
    const { desk } = this.host.deps
    for (const news of desk.news(r.place, r.since)) {
      const key = `${news.id}:${news.state}`
      if (this.seen.has(key)) continue
      this.seen.add(key)
      r.asking = news.state === 'asking'
      r.question = news.state !== 'failed' && asks(news.text)
      r.put = undefined // not said yet
      if (news.state === 'failed' || (news.state === 'done' && !desk.owed(r.place))) {
        this.host.row.asked[r.n - 1] = { what: r.what, done: news.state === 'done', ...(news.state === 'failed' ? { failed: true } : {}) }
        this.host.save()
      }
      this.add({ request: r, kind: news.state, text: news.text.trim().slice(0, RESULT_MAX), tries: 0 })
    }
    const pending = desk.asks(r.place, r.personId)
    r.blocked = pending.length > 0
    const waiting = new Set(pending.map((a) => a.id))
    // Decided on the screen meanwhile: nothing to ask.
    this.queue = this.queue.filter((i) => i.request !== r || !i.approval || waiting.has(i.approval.id))
    if (this.bound?.item.request === r && !waiting.has(this.bound.id)) this.bound = undefined
    for (const a of pending) {
      if (this.seen.has(a.id)) continue
      this.seen.add(a.id)
      this.add({ request: r, kind: 'approval', text: a.what, approval: a, tries: 0 })
    }
  }

  // What the voice is told, by who is in the room now. With guests: that it is in Tucano, and nothing else.
  private say(item: Item): string {
    const team = this.host.access() === 'team'
    const { kind, text, approval } = item
    const what = item.request.what
    if (approval) {
      if (!team) return L('core.meetings.result.approvalGuests')
      const many = approval.many ? ` ${L('core.meetings.result.many', { n: approval.many })}` : ''
      return L(approval.inApp ? 'core.meetings.result.approvalInApp' : 'core.meetings.result.approval', { what: `${text}${many}` })
    }
    if (!team) return L(kind === 'asking' ? 'core.meetings.result.askingGuests' : kind === 'failed' ? 'core.meetings.result.failedGuests' : 'core.meetings.result.doneGuests')
    const done = asks(text) ? 'core.meetings.result.doneAsking' : 'core.meetings.result.done'
    return L(kind === 'asking' ? 'core.meetings.result.asking' : kind === 'failed' ? 'core.meetings.result.failed' : done, { what, text })
  }

  private written(item: Item): string {
    if (this.host.access() !== 'team') return L('core.meetings.chat.inTucano')
    if (item.approval) return L('core.meetings.chat.approval', { what: item.text })
    return (item.text || L('core.meetings.chat.inTucano')).slice(0, CHAT_MAX)
  }

  private fly(item: Item): void {
    this.flying = { item, at: Date.now() }
  }

  private write(item: Item): void {
    void this.host.chat(this.host.words(() => this.written(item))).catch(() => undefined)
  }

  private again(item: Item): void {
    if (++item.tries <= TRIES) return void this.queue.unshift(item)
    this.write(item)
  }

  // The question a yes was awaited for is gone from the voice and still waits in Tucano: put once more, then written.
  private lose(item: Item): void {
    if (!this.host.deps.desk.asks(item.request.place, item.request.personId).some((a) => a.id === item.approval?.id)) return
    if (item.dropped) return this.write(item)
    item.dropped = true
    this.queue.unshift(item)
  }

  private unbind(): Item | undefined {
    const item = this.bound?.item
    this.bound = undefined
    return item
  }

  // A turn of the agent's. What it was told is said by it; a question can be answered only if it asked one.
  turned(text: string): void {
    const f = this.flying
    if (!f) {
      const b = this.bound
      if (!b || this.checking || !asks(text)) return
      // Ours, put again after they asked about it; or another, and a yes would be to that one.
      if (sameQuestion(text, `${b.question} ${b.item.text}`)) this.bound = { ...b, question: text, since: Date.now(), at: 0 }
      else this.again(this.unbind()!)
      return
    }
    const { item } = f
    const ask = item.approval && !item.approval.inApp && this.host.access() === 'team'
    if (Date.now() - f.at < REPLY_MIN_MS || (ask && !asks(text))) return
    this.flying = undefined
    if (!item.approval && asks(text)) item.request.put = Date.now()
    if (ask) this.bound = { item, id: item.approval!.id, question: text, since: Date.now(), at: 0 }
  }

  // It stopped talking: a question of its own has been heard.
  heardOut(): void {
    if (this.bound) this.bound.at ||= Date.now() - OVERLAP_MS
  }

  // Cut before it asked: not asked.
  cut(was: string, now: string): void {
    if (this.bound?.question === was && !asks(now)) this.again(this.unbind()!)
  }

  // A yes is awaited: the voice stays.
  awaiting(): boolean {
    return !!this.bound || !!this.flying?.item.approval
  }

  // That voice is gone, or the room is another: what wasn't said yet waits, and no yes is pending.
  lost(): void {
    const asked = this.unbind()
    const f = this.flying
    this.flying = undefined
    if (f?.item.approval) this.lose(f.item)
    else if (f) this.queue.unshift(f.item)
    if (asked) this.lose(asked)
  }

  tick(now: number): void {
    const { host } = this
    if (now - this.watchedAt >= WATCH_MS) {
      this.watchedAt = now
      for (const r of this.requests) this.collect(r)
      this.pump()
    }
    const b = this.bound
    if (b && !b.at && !host.speaking() && now - b.since > SPOKEN_BY_MS) b.at = b.since
    if (b && now - b.since > YES_WAIT_MS) this.lose(this.unbind()!)
    if (this.flying) {
      if (now - this.flying.at < UNHEARD_MS) return
      const { item } = this.flying
      this.flying = undefined
      return this.again(item)
    }
    // While a yes or no is awaited, nothing else is told.
    if (this.bound) return
    const item = this.queue.find((i) => !i.request.held)
    if (!item || host.deps.paused()) return
    const line = host.line()
    if (line === 'busy') return
    if (line === 'off') {
      if (host.quiet(OPEN_AFTER_MS)) host.open()
      return
    }
    this.queue = this.queue.filter((x) => x !== item)
    if (line === 'none') return this.write(item)
    // What was said before it asks for nothing that this says.
    host.heard.from(Date.now())
    this.fly(item)
    host.tell(host.words(() => `${L('core.meetings.result.notice')} ${this.say(item)}`))
  }

  // ---------- the yes ----------

  async confirm(): Promise<ToolAnswer> {
    this.checking = true
    try {
      return await this.answered()
    } finally {
      this.checking = false
    }
  }

  private async answered(): Promise<ToolAnswer> {
    const { host } = this
    const nothing = { text: L('core.meetings.confirm.nothing') }
    const again = { text: L('core.meetings.confirm.again') }
    const b = this.bound
    if (host.access() !== 'team') return this.requests.some((r) => r.blocked) ? { text: L('core.meetings.result.approvalGuests') } : nothing
    // Asked anew, so that only what is said after the new question counts.
    const anew = (item: Item): ToolAnswer => {
      if (++item.tries > TRIES) {
        this.write(item)
        return { text: L('core.meetings.result.approvalGuests') }
      }
      return { ...again, sent: () => this.fly(item), dropped: () => this.queue.unshift(item) }
    }
    if (!b) {
      // Told and not heard as a question.
      const told = this.flying?.item
      if (told?.approval) {
        this.flying = undefined
        return anew(told)
      }
      if (this.requests.some((r) => this.open(r))) return this.agreed()
      return this.queue.some((i) => i.approval) ? { text: L('core.meetings.confirm.soon') } : nothing
    }
    if (!b.at) return anew(this.unbind()!) // the question isn't out yet
    const order = await host.heard.reply(b.at, (u) => host.member(u), false, () => host.over())
    // The room changed, or the question was dropped, while the yes was being read.
    if (this.bound !== b || host.over() || host.access() !== 'team') return { text: L(host.access() === 'team' ? 'core.meetings.confirm.soon' : 'core.meetings.result.approvalGuests') }
    if (order?.personId !== b.item.request.personId) return anew(this.unbind()!)
    const yes = saidYes(order.last, host.name())
    if (!yes && !saidNo(order.last, host.name())) return anew(this.unbind()!)
    this.unbind()
    host.accepted()
    const done = host.deps.desk.decide(b.id, order.personId, yes)
    return { text: L(done === 'ok' ? (yes ? 'core.meetings.confirm.yes' : 'core.meetings.confirm.no') : done === 'in-app' ? 'core.meetings.confirm.inApp' : 'core.meetings.confirm.gone') }
  }

  // Its question was said a moment ago, and waits for a yes.
  private open(r: Request): boolean {
    return r.question && !!r.put && Date.now() - r.put < YES_WAIT_MS
  }

  // The last one put to this person.
  private questionTo(personId: string): Request | undefined {
    return this.requests.filter((r) => r.personId === personId && this.open(r)).sort((a, b) => b.put! - a.put!)[0]
  }

  // The yes, or no, to a question an answer of the agent's asked, with no approval behind it: the same as asking with it.
  private async agreed(): Promise<ToolAnswer> {
    const { host } = this
    const order = await host.heard.order((u) => host.member(u), false, () => host.over())
    const r = order && this.questionTo(order.personId)
    if (!order?.question || !r || host.over()) return { text: L('core.meetings.confirm.again') }
    if (saidYes(order.last, host.name())) return this.go(order, r.what, false, CONFIRM_WAIT_MS)
    if (!saidNo(order.last, host.name())) return { text: L('core.meetings.confirm.again') }
    r.question = false
    host.heard.from(order.end + 1)
    return { text: L('core.meetings.confirm.no') }
  }

  // The meeting is over: whoever waits is let go, and what is in line still starts. Answers stay in Tucano.
  stop(): void {
    for (const r of this.requests) {
      const { desk } = this.host.deps
      if (this.host.row.asked[r.n - 1]?.done && (r.running || !!r.task || desk.owed(r.place))) this.host.row.asked[r.n - 1] = { what: r.what, done: false }
      r.wake?.()
    }
    this.queue = []
    this.flying = this.bound = undefined
    this.pump()
  }
}
