// What the voice can do while it talks: look up, change the caller's own account, ask the agent itself for help and
// write down. Everything is decided here at the moment it is asked for: a permission taken back counts at once.
// A change is two steps, and the program holds the second: the voice prepares it, says it out loud, and it runs only
// if the person spoke after that. What deletes or reaches many never runs here: it is confirmed by message. It always gets an answer it can speak.
import type { CallSettings } from '../../shared/calls'
import { inLang, L } from '../../shared/lang'
import { clientChanges, clientLookups, heavy } from './client-account'
import { fieldsMissing, lookupList, lookupsFor, runLookup, stillAllowed, type Lookup, type LookupDeps } from './lookups'
import type { CallEvent } from './policy'
import { log, type Live } from './record'
import { searchForCall, SEARCHES_PER_CALL } from './web'

const LIST_MAX = 20 // of what was agreed, and of what was done, in one call
const TEXT_MAX = 500
const ANSWER_MAX = 6_000
const HELP_MAX = 1_500
const HELP_WAIT_MS = 105_000 // under the link program's own wait for this one
const HELPS_PER_CALL = 6

export interface HelpAsk {
  agentId: string
  numberId: string
  chat: string
  request: string
}

export interface ServeDeps {
  lookups: LookupDeps
  wiki(agentId: string, query: string): string
  web(agentId: string): boolean // "Web" is on in the agent's profile
  help(ask: HelpAsk): Promise<string | undefined> // the agent's own answer; undefined when it can't run now
  language(): string
  settings(numberId: string): CallSettings | undefined
  recent(numberId: string, agentId: string, chat: string): { fromMe: boolean; text: string }[]
  updated(call: Live): void
  reply(numberId: string, call: string, tool: string, result: string, isError: boolean): void
}

// Anything like a no after a change was read out drops it, whatever else was said with it: asking again costs little.
const NO = /(?<![\p{L}])(n[ãa]o|nunca|jamais|nem|cancel\p{L}*|esper[ae]|calma|negativo|pare|deixa (?:pra|para|como|quieto)|peraí|don['’]?t|not|wait|stop|hay[ıi]r)(?![\p{L}])|^\s*no(?=\s*([,.!?]|$))/iu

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

  // What this caller may have looked up right now: all the agent reads, their own account, or nothing.
  mayAsk(s: CallSettings, call: Live): Lookup[] {
    const chosen = s.lookups.find((l) => l.chat === call.row.chat && this.admin(l.by))
    if (this.asksAsClient(s, call.row.chat)) {
      const c = call.client
      // A link nobody of the team confirmed only counts for a caller an admin chose by hand.
      if (!c || (c.by !== 'time' && !chosen?.own)) return []
      return clientLookups(this.deps.lookups, call.row.agentId, c, this.title('core.calls.prompt.theirAccount'))
    }
    return chosen ? lookupsFor(this.deps.lookups, call.row.agentId, chosen.by) : []
  }

  // What this caller may have changed right now: only in their own account, and only once an admin let them.
  mayChange(s: CallSettings, call: Live): Lookup[] {
    const c = call.client
    if (!c || !this.mayAsk(s, call).length || !this.asksAsClient(s, call.row.chat)) return []
    const chosen = s.lookups.find((l) => l.chat === call.row.chat && this.admin(l.by))
    if (!(chosen ? chosen.change : s.clients.change)) return []
    return clientChanges(this.deps.lookups, call.row.agentId, c, this.title('core.calls.prompt.theirAccount'))
  }

  // Whether the agent itself may be asked for help during this call: the team's callers only. It works with all its
  // tools, and nothing holds it to a client's own account: what a client needs beyond the lists is answered by message.
  mayHelp(s: CallSettings, call: Live): boolean {
    return this.team(s, call.row.chat)
  }

  // Something was said: what a change that waits for a yes goes by.
  heard(call: Live, turn: { who: 'agent' | 'person'; text: string }): void {
    const p = call.pending
    if (!p) return
    if (turn.who === 'agent') p.read = true
    else {
      if (p.read) p.heard = true
      if (NO.test(turn.text)) p.no = true
    }
  }

  // The help asked for isn't back: it is owed by message.
  private owed(call: Live): void {
    if (call.helping && !call.late) call.row.agreed.push(L('core.calls.tool.helpOwed', { request: call.helping }))
    call.late = true
  }

  // The call ended, before its record is closed: what was still under way is written down for afterwards.
  over(call: Live): void {
    inLang(this.deps.language() === 'pt' ? 'pt' : 'en', () => {
      this.owed(call)
      if (call.running) call.row.agreed.push(L('core.calls.tool.checkChange', { summary: call.running }))
    })
    call.pending = undefined
  }

  async tool(numberId: string, call: Live, e: Extract<CallEvent, { event: 'call_tool' }>): Promise<void> {
    let r: { text: string; isError?: boolean }
    try {
      r = await this.answer(numberId, call, e)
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
        return this.confirm(call, s ? this.mayChange(s, call) : [])
      case 'pedir_ajuda':
        return s && this.mayHelp(s, call) ? this.help(call, arg('pedido').slice(0, 1_000)) : { text: L('core.calls.tool.noHelp') }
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
    if (heavy(l.tool.name, args as Record<string, unknown>)) {
      const later = (call.row.toConfirm ??= [])
      if (later.length >= LIST_MAX) return { text: L('core.calls.tool.tooMany') }
      const bound = JSON.stringify(l.bind?.(args as Record<string, unknown>) ?? args)
      if (!later.some((x) => x.change === l.tool.name && x.args === bound)) later.push({ summary, change: l.tool.name, args: bound })
      this.deps.updated(call)
      return { text: L('core.calls.tool.byMessage', { summary }) }
    }
    call.pending = { change: l, args: JSON.stringify(args), summary }
    return { text: L('core.calls.tool.prepared', { summary }) }
  }

  private async confirm(call: Live, may: Lookup[]): Promise<{ text: string; isError?: boolean }> {
    const p = call.pending
    if (!p) return { text: L('core.calls.tool.nothingPrepared'), isError: true }
    if (p.no) {
      call.pending = undefined
      return { text: L('core.calls.tool.saidNo'), isError: true }
    }
    if (!p.heard) return { text: L('core.calls.tool.notConfirmed'), isError: true }
    call.pending = undefined // once: a second "confirm" never runs it again
    const [l] = stillAllowed([p.change], may)
    if (!l) return { text: L('core.calls.tool.noChanges'), isError: true }
    call.running = p.summary
    const r = await runLookup(this.deps.lookups, [l], l.key, p.args)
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

  // The agent itself, with all it can do, while the conversation goes on. What it doesn't finish in time it goes on
  // doing, and answers by message.
  private async help(call: Live, request: string): Promise<{ text: string; isError?: boolean }> {
    if (!request) return { text: L('core.calls.tool.sayWhat') }
    if (call.helping) return { text: L('core.calls.tool.helpBusy') }
    if ((call.helped = (call.helped ?? 0) + 1) > HELPS_PER_CALL) return { text: L('core.calls.tool.noHelp') }
    call.helping = request
    call.late = false
    // Until the agent is done with it, however long: a second request never runs beside it.
    let settled = false
    const asked = this.deps
      .help({ agentId: call.row.agentId, numberId: call.row.numberId, chat: call.row.chat, request })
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
    if (said?.trim()) return { text: `${L('core.calls.tool.helpSaid')}\n${said.trim().slice(0, HELP_MAX)}` }
    call.helping ??= request
    this.owed(call)
    if (settled) call.helping = undefined
    this.deps.updated(call)
    return { text: L('core.calls.tool.helpLater') }
  }

  lists(s: CallSettings, call: Live): { lookups: string; changes: string; help: boolean; web: boolean } {
    return { lookups: lookupList(call.lookups ?? []), changes: lookupList(this.mayChange(s, call)), help: this.mayHelp(s, call), web: this.deps.web(call.row.agentId) }
  }
}
