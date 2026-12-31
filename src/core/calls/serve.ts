// What the voice can do while it talks: look up, change the caller's own account, ask the agent itself for help and
// write down. Everything is decided here at the moment it is asked for: a permission taken back counts at once.
// A change is two steps, and the program holds the second: the voice prepares it, says it out loud, and it runs only
// if the person spoke after that. What deletes or reaches many takes a plain yes, heard here after it was read out; only
// one still unanswered when the call ends is left to be confirmed by message. It always gets an answer it can speak.
import type { CallSettings } from '../../shared/calls'
import { inLang, L } from '../../shared/lang'
import { saidNo, saidYes } from '../spoken-yes'
import { reaches, type VoiceDesk, type VoicePlace } from '../voice-desk'
import { clientChanges, clientLookups, heavy } from './client-account'
import { fieldsMissing, lookupList, lookupsFor, runLookup, stillAllowed, type Lookup, type LookupDeps } from './lookups'
import type { CallEvent } from './policy'
import { log, type Live } from './record'
import { awaitWork, HEAVY_MS, leftOver, linkedPerson, report } from './team'
import { searchForCall, SEARCHES_PER_CALL } from './web'

const LIST_MAX = 20 // of what was agreed, and of what was done, in one call
const TEXT_MAX = 500
const ANSWER_MAX = 6_000
const HELP_MAX = 1_500
const HELP_WAIT_MS = 105_000 // under the link program's own wait for this one
const HELPS_PER_CALL = 6
const HEARD_WAIT_MS = 2_500 // what they said may be written down a moment after the voice asks to run it
const HEARD_EVERY_MS = 100
const DECIDED_WAIT_MS = 12_000 // from the confirmation: under the link program's wait for that tool

export interface HelpAsk {
  agentId: string
  numberId: string
  chat: string
  request: string
  callId: string
  personId?: string // the caller's own person here: it runs as theirs
  answers?: string // the request, when it carries their answer to what the agent asked in that work
  agreed?: string // what the agent asked and they said yes to, heard here
  searched?: boolean // the call brought in text from the web: what goes out waits for a yes
  out?: boolean // the agent placed this call
  placed?(at: VoicePlace): void // where it runs, told before it starts
}

// The agent's own answer; `waits`: it stopped for an approval in Tucano; undefined: it can't run now.
export type HelpSaid = { text: string; waits?: boolean } | undefined

export interface ServeDeps {
  lookups: LookupDeps
  wiki(agentId: string, query: string): string
  web(agentId: string): boolean // "Web" is on in the agent's profile
  help(ask: HelpAsk): Promise<HelpSaid>
  desk: VoiceDesk
  linked(personId: string, agentId: string): boolean // still here, and sees that agent
  language(): string
  settings(numberId: string): CallSettings | undefined
  recent(numberId: string, agentId: string, chat: string): { fromMe: boolean; text: string }[]
  updated(call: Live): void
  reply(numberId: string, call: string, tool: string, result: string, isError: boolean): void
}

// Anything like a no after a light change was read out drops it, whatever else was said with it: asking again costs little.
const NO = /(?<![\p{L}])(n[ãa]o|nunca|jamais|nem|cancel\p{L}*|esper[ae]|calma|negativo|pare|deixa (?:pra|para|como|quieto)|peraí|don['’]?t|not|wait|stop|hay[ıi]r)(?![\p{L}])|^\s*no(?=\s*([,.!?]|$))/iu

// A question in what the agent said, "tá?" and the like aside: those come with "just a moment" too.
const TAG = /(?<![\p{L}])(?:t[áa](?: bom| certo)?|ok|okay|certo|n[ée]|viu|beleza|tudo bem|right)\s*\?/giu
const asks = (text: string): boolean => text.replace(TAG, ' ').includes('?')

export class CallDesk {
  constructor(private deps: ServeDeps) {}

  private admin(by: string): boolean {
    return this.deps.lookups.admin(by)
  }

  // Whether this caller is looked at as a client: the ones an admin chose for that, and everyone once it is on for all.
  asksAsClient(s: CallSettings, chat: string): boolean {
    const one = s.lookups.find((l) => l.chat === chat && this.admin(l.by))
    return one ? !!one.own : s.clients.see && this.admin(s.clients.by)
  }

  // Someone of the team: an admin let them hear all the agent reads.
  team(s: CallSettings, chat: string): boolean {
    return s.lookups.some((l) => l.chat === chat && !l.own && this.admin(l.by))
  }

  private title(key: string): string {
    return inLang(this.deps.language() === 'pt' ? 'pt' : 'en', () => L(key))
  }

  // How the lists name the account of the person on the line.
  private account(call: Live): string {
    return this.title(call.row.direction === 'out' ? 'core.calls.prompt.theirAccountOut' : 'core.calls.prompt.theirAccount')
  }

  // What this caller may have looked up right now: all the agent reads, their own account, or nothing.
  mayAsk(s: CallSettings, call: Live): Lookup[] {
    const chosen = s.lookups.find((l) => l.chat === call.row.chat && this.admin(l.by))
    if (this.asksAsClient(s, call.row.chat)) {
      const c = call.client
      // A link nobody of the team confirmed only counts for a caller an admin chose by hand.
      if (!c || (c.by !== 'time' && !chosen?.own)) return []
      return clientLookups(this.deps.lookups, call.row.agentId, c, this.account(call))
    }
    return chosen ? lookupsFor(this.deps.lookups, call.row.agentId, chosen.by) : []
  }

  // What this caller may have changed right now: only in their own account, and only once an admin let them.
  mayChange(s: CallSettings, call: Live): Lookup[] {
    const c = call.client
    if (!c || !this.mayAsk(s, call).length || !this.asksAsClient(s, call.row.chat)) return []
    const chosen = s.lookups.find((l) => l.chat === call.row.chat && this.admin(l.by))
    if (!(chosen ? chosen.change : s.clients.change)) return []
    return clientChanges(this.deps.lookups, call.row.agentId, c, this.account(call))
  }

  // Whether the agent itself may be asked for help during this call: the team's callers only. It works with all its
  // tools, and nothing holds it to a client's own account: what a client needs beyond the lists is answered by message.
  mayHelp(s: CallSettings, call: Live): boolean {
    return this.team(s, call.row.chat)
  }

  // The person of a team caller an admin linked to one, as it holds right now.
  private person(s: CallSettings, call: Live): string | undefined {
    return linkedPerson(s, call.row.chat, (id) => this.admin(id), (id) => this.deps.linked(id, call.row.agentId))
  }

  // Something was said: what a change that waits for a yes goes by. `fix`: what the agent really got to say of its
  // last sentence, when it was cut off.
  heard(call: Live, turn: { who: 'agent' | 'person'; text: string }, fix = false): void {
    const name = this.deps.lookups.agent(call.row.agentId)?.name
    const asking = turn.who === 'agent' && asks(turn.text)
    if (turn.who === 'person') call.agreed = call.question && saidYes(turn.text, name) ? call.question : undefined
    else if (!fix) {
      // What it says on the way to a tool asks nothing, and leaves the yes it got standing.
      call.question = asking ? turn.text : undefined
      if (asking) call.agreed = undefined
    } else if (!asking) {
      if (call.question) call.agreed = undefined // the question was cut off before it was asked
      call.question = undefined
    }
    const p = call.pending
    if (!p) return
    if (turn.who === 'agent') {
      if (!p.heavy) {
        if (!fix) p.read = true
        return
      }
      // A heavy change is read out once the agent asks, and only the answer to its latest question counts. Cut off
      // before asking: not read out.
      if (asking === fix) return
      p.read = !fix
      p.heard = p.yes = p.no = false
      return
    }
    if (p.read) p.heard = true
    // Heavy: only a plain no refuses, and doubt leaves it to be asked again. Light: anything like a no drops it.
    if (!p.heavy) p.no ||= NO.test(turn.text)
    else {
      p.no ||= saidNo(turn.text, name)
      if (p.read) p.yes = saidYes(turn.text, name)
    }
  }

  // The help asked for isn't back: it is owed by message.
  private owed(call: Live): void {
    // Running as their own person it answers there: by message they are only pointed to it, never done twice.
    if (call.helping && !call.late) call.row.agreed.push(L(call.work ? 'core.calls.tool.helpOwedThere' : 'core.calls.tool.helpOwed', { request: call.helping }))
    call.late = true
  }

  // The call ended, before its record is closed: what was still under way is written down for afterwards.
  over(call: Live): void {
    inLang(this.deps.language() === 'pt' ? 'pt' : 'en', () => {
      this.owed(call)
      if (call.work && !call.late && leftOver(this.deps.desk, call)) call.row.agreed.push(L('core.calls.tool.helpOwedThere', { request: call.work.request }))
      if (call.running) call.row.agreed.push(L('core.calls.tool.checkChange', { summary: call.running }))
    })
    // A heavy change still unanswered is confirmed by message: tied to their account here, as it would have run.
    const p = call.pending
    if (p?.change && p.heavy && !p.no && Date.now() - p.at < HEAVY_MS) {
      const args = JSON.parse(p.args) as Record<string, unknown>
      ;(call.row.toConfirm ??= []).push({ summary: p.summary, change: p.change.tool.name, args: JSON.stringify(p.change.bind?.(args) ?? args) })
    }
    call.pending = undefined
  }

  async tool(numberId: string, call: Live, e: Extract<CallEvent, { event: 'call_tool' }>): Promise<void> {
    let r: { text: string; isError?: boolean }
    try {
      r = await this.answer(numberId, call, e)
      // What came of their work since goes along. Not after a web search: what it brought isn't to be acted on.
      if (call.work && call.row.state === 'live' && !call.helping && e.name !== 'pesquisar_internet' && e.name !== 'confirmar_mudanca') {
        const more = report(this.deps.desk, call)
        if (more) r = { ...r, text: `${r.text}\n\n${more}` }
      }
    } catch (err) {
      log(err)
      r = { text: L('core.calls.tool.cant'), isError: true }
    }
    this.deps.reply(numberId, e.call, e.tool, r.text, !!r.isError)
  }

  private async answer(numberId: string, call: Live, e: Extract<CallEvent, { event: 'call_tool' }>): Promise<{ text: string; isError?: boolean }> {
    const arg = (k: string): string => {
      const v = e.args?.[k]
      return typeof v === 'string' ? v.trim() : v && typeof v === 'object' ? JSON.stringify(v) : ''
    }
    const s = this.deps.settings(numberId)
    const row = call.row
    switch (e.name) {
      case 'consultar_wiki': {
        const q = arg('pergunta').slice(0, 300)
        // The wiki is the team's own (people, pay, clients): only for whoever is allowed all the agent reads.
        if (!s || !this.team(s, row.chat)) return { text: L('core.calls.tool.noWiki') }
        if (!q) return { text: L('core.calls.tool.sayWhat') }
        return { text: this.deps.wiki(row.agentId, q).trim().slice(0, ANSWER_MAX) || L('core.calls.tool.nothingFound') }
      }
      case 'ver_conversa': {
        const lines = this.deps
          .recent(numberId, row.agentId, row.chat)
          .filter((m) => m.text.trim())
          .map((m) => `${m.fromMe ? L('core.calls.prompt.us') : L('core.calls.person')}: ${m.text.trim().replace(/\s+/g, ' ').slice(0, 400)}`)
        return { text: lines.join('\n').slice(-ANSWER_MAX) || L('core.calls.tool.noMessages') }
      }
      case 'consultar_dados':
        return runLookup(this.deps.lookups, stillAllowed(call.lookups ?? [], s ? this.mayAsk(s, call) : []), arg('consulta'), arg('dados'))
      case 'pesquisar_internet': {
        const q = arg('pergunta')
        if (!this.deps.web(row.agentId)) return { text: L('core.calls.tool.cant'), isError: true }
        if (!q) return { text: L('core.calls.tool.sayWhat') }
        if ((call.searches ?? 0) >= SEARCHES_PER_CALL) return { text: L('core.calls.tool.tooManySearches') }
        call.searches = (call.searches ?? 0) + 1
        call.pending = undefined // text from outside comes in: a change waiting for a yes is prepared and read out again
        return searchForCall(q)
      }
      case 'preparar_mudanca':
        return this.prepare(call, s ? this.mayChange(s, call) : [], arg('mudanca'), arg('dados'), arg('resumo').replace(/\s+/g, ' ').slice(0, TEXT_MAX))
      case 'confirmar_mudanca':
        // Asked when it is about to run: a permission taken back while their answer is waited for counts too.
        return this.confirm(numberId, call)
      case 'pedir_ajuda':
        return s && this.mayHelp(s, call) ? this.help(call, arg('pedido').slice(0, 1_000), this.person(s, call)) : { text: L('core.calls.tool.noHelp') }
      case 'anotar_recado': {
        const note = arg('texto').slice(0, TEXT_MAX)
        if (!note) return { text: L('core.calls.tool.sayWhat') }
        if (row.agreed.length >= LIST_MAX) return { text: L('core.calls.tool.tooMany') }
        row.agreed.push(note)
        this.deps.updated(call)
        return { text: L('core.calls.tool.noted') }
      }
      default:
        return { text: L('core.calls.tool.cant'), isError: true }
    }
  }

  private prepare(call: Live, may: Lookup[], name: string, data: string, summary: string): { text: string; isError?: boolean } {
    call.pending = undefined
    const bare = name.trim()
    const l = may.find((x) => x.key === bare)
    if (!l) return { text: L(may.length ? 'core.calls.tool.noSuchChange' : 'core.calls.tool.noChanges'), isError: true }
    if (!summary) return { text: L('core.calls.tool.sayWhat'), isError: true }
    if ((call.row.done?.length ?? 0) >= LIST_MAX) return { text: L('core.calls.tool.tooMany') }
    let args: unknown
    try {
      args = JSON.parse(data || '{}')
    } catch {
      args = undefined
    }
    const bad = args && typeof args === 'object' && !Array.isArray(args) ? fieldsMissing(l, args as Record<string, unknown>) : ''
    if (!args || typeof args !== 'object' || Array.isArray(args) || bad)
      return { text: `${L('core.calls.tool.badData')} ${bad}\n${JSON.stringify(l.tool.inputSchema ?? {}).slice(0, 3_000)}`, isError: true }
    const given = args as Record<string, unknown>
    const many = heavy(l.tool.name, given)
    call.pending = { change: l, args: JSON.stringify(given), summary, at: Date.now(), heavy: many }
    return { text: many ? L('core.calls.tool.preparedHeavy', { summary, many: this.reach(l.tool.name, given) }) : L('core.calls.tool.prepared', { summary }) }
  }

  // How many things a heavy change reaches, counted from what it will be run with, never from the voice's words.
  private reach(name: string, args: Record<string, unknown>): string {
    const n = reaches(args)
    if (args['allProducts'] === true) return n > 1 ? L('core.calls.tool.manyAll', { n }) : L('core.calls.tool.all')
    return n || !/^bulk/i.test(name) ? String(Math.max(1, n)) : L('core.calls.tool.uncounted')
  }

  private async confirm(numberId: string, call: Live): Promise<{ text: string; isError?: boolean }> {
    const asked = Date.now()
    const p = call.pending
    if (!p || (p.heavy && asked - p.at >= HEAVY_MS)) {
      call.pending = undefined
      return { text: L(p?.approval ? 'core.calls.tool.approvalLeft' : 'core.calls.tool.nothingPrepared'), isError: true }
    }
    while (!p.heard && !p.no && call.pending === p && Date.now() - asked < HEARD_WAIT_MS) await new Promise((resolve) => setTimeout(resolve, HEARD_EVERY_MS))
    if (call.row.state !== 'live') return { text: '' } // over meanwhile: written down if it has to be
    // Run, replaced or dropped meanwhile.
    if (call.pending !== p) return { text: L('core.calls.tool.nothingPrepared'), isError: true }
    if (p.approval) return this.decide(numberId, call, p, asked)
    if (p.no) {
      call.pending = undefined
      return { text: L('core.calls.tool.saidNo'), isError: true }
    }
    if (!p.heard) return { text: L('core.calls.tool.notConfirmed'), isError: true }
    if (p.heavy && !p.yes) return { text: L('core.calls.tool.unclear'), isError: true }
    call.pending = undefined // once: a second "confirm" never runs it again
    call.agreed = undefined // and the yes is spent
    const s = this.deps.settings(numberId)
    const [l] = stillAllowed([p.change!], s ? this.mayChange(s, call) : [])
    if (!l) return { text: L('core.calls.tool.noChanges'), isError: true }
    call.running = p.summary
    // The link program's wait for this tool counts from the start: what was waited here comes off the change's own.
    const r = await runLookup(this.deps.lookups, [l], l.key, p.args, Date.now() - asked)
    call.running = undefined
    if (call.row.state !== 'live') return { text: '' } // over meanwhile: written down to be checked
    if (r.isError) {
      // It may have gone through all the same: someone looks at it afterwards.
      if (r.slow) call.row.agreed.push(L('core.calls.tool.checkChange', { summary: p.summary }))
      this.deps.updated(call)
      return { text: r.slow ? L('core.calls.tool.changeSlow') : `${L('core.calls.tool.changeFailed')} ${r.text}`, isError: true }
    }
    ;(call.row.done ??= []).push(p.summary)
    this.deps.updated(call)
    return { text: `${L('core.calls.tool.changed')}\n${r.text.slice(0, 1_500)}` }
  }

  // An approval waiting in Tucano, answered out loud: only by the person it was read to, on a plain yes or a no.
  private async decide(numberId: string, call: Live, p: NonNullable<Live['pending']>, asked: number): Promise<{ text: string; isError?: boolean }> {
    if (!p.no && !p.heard) return { text: L('core.calls.tool.notConfirmed'), isError: true }
    if (!p.no && !p.yes) return { text: L('core.calls.tool.unclear'), isError: true }
    call.pending = undefined
    const s = this.deps.settings(numberId)
    const w = call.work
    if (!s || !w || !this.team(s, call.row.chat) || this.person(s, call) !== w.person) return { text: L('core.calls.tool.approvalGone'), isError: true }
    call.agreed = undefined
    // A "no" before it was read out refuses nothing: it stays there.
    if (p.no && !p.read) return { text: L('core.calls.tool.approvalLeft') }
    const r = this.deps.desk.decide(p.approval!, w.person, !p.no)
    if (r !== 'ok') return { text: L(r === 'in-app' ? 'core.calls.tool.approvalLeft' : 'core.calls.tool.approvalGone'), isError: true }
    if (p.no) return { text: L('core.calls.tool.approvalRefused') }
    await awaitWork(this.deps.desk, call, asked + DECIDED_WAIT_MS, true)
    if (call.row.state !== 'live') return { text: '' }
    return { text: [L('core.calls.tool.approved'), report(this.deps.desk, call)].filter(Boolean).join('\n\n') }
  }

  // The agent itself, with all it can do, while the conversation goes on. What it doesn't finish in time it goes on
  // doing, and answers by message.
  private async help(call: Live, request: string, person?: string): Promise<{ text: string; isError?: boolean }> {
    if (!request) return { text: L('core.calls.tool.sayWhat') }
    if (call.helping) return { text: L('core.calls.tool.helpBusy') }
    if ((call.helped = (call.helped ?? 0) + 1) > HELPS_PER_CALL) return { text: L('core.calls.tool.noHelp') }
    call.helping = request
    call.late = false
    // Until the agent is done with it, however long: a second request never runs beside it.
    let settled = false
    const before = call.work
    const until = Date.now() + HELP_WAIT_MS
    const agreed = call.agreed
    call.agreed = undefined
    const answers = agreed || before?.asking ? request : undefined
    // A new request asks again for what was left unanswered.
    const placed = (at: VoicePlace): void => void (call.work = { at, person: person!, request, told: before?.told ?? new Set(), offered: new Map() })
    const asked = this.deps
      .help({ agentId: call.row.agentId, numberId: call.row.numberId, chat: call.row.chat, request, callId: call.row.id, ...(call.row.direction === 'out' ? { out: true } : {}), ...(person ? { personId: person, placed, ...(agreed ? { agreed } : {}), ...(answers ? { answers } : {}), ...(call.searches ? { searched: true } : {}) } : {}) })
      .catch((e: unknown) => void log(e))
      .finally(() => {
        settled = true
        call.helping = undefined
      })
    let timer: NodeJS.Timeout | undefined
    const said = await Promise.race([
      asked,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), HELP_WAIT_MS)
        timer.unref()
      })
    ])
    clearTimeout(timer)
    if (call.row.state !== 'live') return { text: '' } // over meanwhile: written down
    if (call.work !== before) {
      if (said) return this.worked(call, request, said, until)
      if (settled) call.work = before // it never ran: owed by message, like any other
    }
    const text = said?.text.trim().slice(0, HELP_MAX)
    if (said && !said.waits && text) return { text: `${L('core.calls.tool.helpSaid')}\n${text}` }
    call.helping ??= request
    this.owed(call)
    if (settled) call.helping = undefined
    this.deps.updated(call)
    if (!said?.waits) return { text: this.later(call) }
    return { text: [L('core.calls.tool.helpApproval'), text].filter(Boolean).join('\n') }
  }

  // Run as their own person, the answer lands in Tucano, not in a message.
  private later(call: Live): string {
    return L(call.work ? 'core.calls.tool.helpLaterThere' : 'core.calls.tool.helpLater')
  }

  // Work run as the caller: the others it asked are waited for too, and what waits for their yes is asked now.
  private async worked(call: Live, request: string, said: NonNullable<HelpSaid>, until: number): Promise<{ text: string }> {
    call.helping = request
    await awaitWork(this.deps.desk, call, until)
    if (call.row.state !== 'live') return { text: '' }
    const told = report(this.deps.desk, call)
    const owes = this.deps.desk.owed(call.work!.at)
    const rest = said.waits && !call.pending ? L('core.calls.tool.helpApproval') : owes || !told ? this.later(call) : ''
    call.late = false
    if (rest) this.owed(call)
    call.helping = undefined
    this.deps.updated(call)
    return { text: [told, rest].filter(Boolean).join('\n\n') }
  }

  lists(s: CallSettings, call: Live): { lookups: string; changes: string; help: boolean; web: boolean } {
    return { lookups: lookupList(call.lookups ?? []), changes: lookupList(this.mayChange(s, call)), help: this.mayHelp(s, call), web: this.deps.web(call.row.agentId) }
  }
}
