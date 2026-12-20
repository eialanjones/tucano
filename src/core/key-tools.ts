// Keys between agents. Two things live here:
//  - request_key looks at the team first (`keyHelp`): before a person is asked to paste a key, the agent is told which
//    colleague already holds a similar one, and which sites it can sign in to and create one at.
//  - `guardar_chave`: an agent saves a NEW key it created (or was given) into the Cofre. The value is a tool argument,
//    so it is read here and never put on a step, a card, a log or an error: it waits encrypted in the Cofre
//    (vault.holdLogin) until an admin decides, and is saved as a team key only then.
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { L } from '../shared/lang'
import { COFRE_CHAVE, GUARDAR_CHAVE, keyNameError, type VaultKey } from '../shared/vault'
import type { Agent, Approval, Person } from '../shared/types'
import type { Db } from './db'
import { downloaded } from './downloads'
import { teamMember } from './delegations'
import type { ToolDef } from './gateway'
import { drawerAsker, MAX_PENDING_SAVES } from './login-tools'
import { isOpRef } from './onepassword'
import { approvalHash } from './policy'
import type { Vault } from './vault'

const MAX_VALUE = 8000
const MAX_WHY = 300
const MAX_COM = 10
const MAX_TRIED = 300
const MAX_SHOWN = 5
const MIN_WORD = 3

// Words that say what KIND of credential a name is, not whose: two names sharing only these are not alike
// (STRIPE_API_KEY and OPENAI_API_KEY), so they are left out when names are compared.
const GENERIC = new Set([
  'API', 'TOKEN', 'TOKENS', 'KEY', 'KEYS', 'SECRET', 'SECRETS', 'ACCESS', 'AUTH', 'PAT', 'URL', 'URI', 'ID', 'PROD', 'PRODUCTION', 'STAGING', 'SANDBOX', 'DEV', 'TEST', 'LIVE', 'READ', 'READONLY', 'WRITE', 'PUBLIC', 'PRIVATE', 'SERVICE',
  'APP', 'USER', 'USERNAME', 'PASSWORD', 'PASS', 'DB', 'DATABASE', 'CLIENT', 'ADMIN', 'MASTER', 'BEARER', 'CREDENTIALS', 'CREDENTIAL', 'ENV', 'HOST', 'ENDPOINT', 'WEBHOOK', 'SIGNING',
  'BOT', 'ORG', 'SMTP', 'IMAP', 'MAIL', 'EMAIL', 'CLI', 'SDK', 'CLOUD', 'PROJECT', 'ACCOUNT', 'SERVER', 'WEB', 'SITE', 'MCP', 'OAUTH', 'JWT'
])
// A site's address parts that say nothing about whose it is.
const GENERIC_LABELS = new Set(['www', 'com', 'org', 'net', 'io', 'app', 'dev', 'co', 'br', 'api', 'dashboard', 'console', 'account', 'accounts', 'login', 'portal'])

// The distinctive words of a key's name: STRIPE_SECRET_KEY → STRIPE. Short bits and numbers carry no meaning.
export function nameWords(name: string): string[] {
  return [...new Set(name.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= MIN_WORD && !GENERIC.has(w) && !/^\d+$/.test(w)))]
}

// The same name, or one sharing a distinctive word with it.
export const similarKeys = (a: string, b: string): boolean => {
  if (a === b) return true
  const wa = nameWords(a)
  return nameWords(b).some((w) => wa.includes(w))
}

type Holder = Pick<Agent, 'id' | 'name' | 'handle' | 'archived' | 'deleted' | 'kind'>
export type KeyHolders = { key: string; agents: { name: string; handle: string }[] }
export type KeyHelp = { holders: KeyHolders[]; sites: string[] }

const alive = (a: Pick<Holder, 'archived' | 'deleted' | 'kind'>): boolean => !a.archived && !a.deleted && a.kind !== 'tuca'

// The live agents, among `agents`, that a key is given to: the requester itself left out.
export function holdersOf(key: Pick<VaultKey, 'agents'>, agents: readonly Holder[], except?: string): Holder[] {
  return agents.filter((a) => a.id !== except && alive(a) && key.agents.includes(a.id))
}

// What a site's address says, for matching: its host, and the host without "www." and cut to its last two parts.
function hostForms(origin: string): { host: string; forms: string[]; labels: string[] } {
  let host = origin
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {}
  const parts = host.replace(/^www\./, '').split('.')
  const tail = parts.slice(-2).join('.')
  return { host, forms: [...new Set([host, host.replace(/^www\./, ''), ...(parts.length > 2 && parts.slice(-2)[0]!.length >= 4 ? [tail] : [])])], labels: parts.filter((l) => !GENERIC_LABELS.has(l)) }
}

// What request_key finds before bothering a person, from what is in the Cofre (never values or hints):
//  - `holders`: TEAM keys (a person's own are never revealed) given to at least one OTHER live agent, whose name is the
//    same or alike. `agents` is who the requester sees (the caller applies access): nobody else is named.
//  - `sites`: sites the agent has a login for whose address the reason mentions, or whose address has a distinctive
//    word of the key's name. A key may be made there.
export function keyHelp(i: { keyName: string; reason: string; agent: Pick<Agent, 'id'>; agents: readonly Holder[]; keys: readonly VaultKey[]; sites: readonly string[] }): KeyHelp {
  const holders: KeyHolders[] = []
  for (const k of i.keys) {
    if (k.owner || !similarKeys(i.keyName, k.name)) continue
    const who = holdersOf(k, i.agents, i.agent.id)
    if (who.length) holders.push({ key: k.name, agents: who.map((a) => ({ name: a.name, handle: a.handle })) })
  }
  const reason = i.reason.toLowerCase()
  const words = nameWords(i.keyName).map((w) => w.toLowerCase())
  const sites = i.sites.filter((origin) => {
    const { forms, labels } = hostForms(origin)
    return forms.some((f) => reason.includes(f)) || labels.some((l) => words.some((w) => l === w || (w.length >= 4 && l.includes(w))))
  })
  return { holders: holders.slice(0, MAX_SHOWN), sites: sites.slice(0, MAX_SHOWN) }
}

const who = (a: { name: string; handle: string }): string => `@${a.handle} (${a.name})`

// What the agent is told instead of a card, when a colleague or a site may solve it first.
export function keyHelpText(h: KeyHelp, keyName: string): string {
  const holders = h.holders.map((x) => `- ${x.key}: ${x.agents.map(who).join(', ')}`).join('\n')
  const sites = h.sites.map((s) => s.replace(/^https?:\/\//, '')).join(', ')
  return L('core.keyTools.beforeAskingAPersonForNameTryThis', { keyName, hasHolders: !!holders, holders, hasSites: !!sites, sites })
}

// The reason on the card, with what the agent says it tried first (so the person sees it before pasting).
export const withTried = (why: string, tried: string): string => `${why}${why ? ' ' : ''}${L('core.keyTools.beforeAskingTried', { tried: tried.trim().slice(0, MAX_TRIED) })}`

// `withFile`: the agent has a browser, so the value may come from a file it downloaded (`arquivo`), read by the app.
export function guardarChaveTool(me: string, withFile = false): ToolDef {
  return {
    name: GUARDAR_CHAVE,
    get description() {
      return L('core.keyTools.savesANewKeyToTheCofre', { me }) + (withFile ? ` ${L('core.keyTools.orFromAFileYourBrowserDownloaded')}` : '')
    },
    get inputSchema() {
      return {
        type: 'object' as const,
        properties: {
          nome: { type: 'string', description: L('core.keyTools.keysNameAsAnEnvironmentVariableLike') },
          valor: { type: 'string', description: L('core.keyTools.keysValue') },
          ...(withFile ? { arquivo: { type: 'string', description: L('core.keyTools.aFileYourBrowserDownloadedInstead') } } : {}),
          com: { type: 'array', items: { type: 'string' }, description: L('core.keyTools.namesOrHandlesOfColleaguesWhoAlso') },
          motivo: { type: 'string', description: L('core.keyTools.whatItIsForAndWhereItWasCreated') }
        },
        required: withFile ? ['nome', 'motivo'] : ['nome', 'valor', 'motivo']
      }
    }
  }
}

// A key file the agent's browser downloaded, read by the app (its contents never go to the agent): only a plain
// file right in that folder (downloaded() refuses paths, links and hidden files), small, and text.
export function readKeyFile(folder: string, name: string): { error: string } | { value: string; path: string } {
  const file = downloaded(folder, name, MAX_VALUE)
  if ('error' in file) return { error: file.error === 'too-big' ? L('core.keyTools.thatFileIsTooBigForAKey', { name }) : L('core.keyTools.iCouldntFindThatFileInYourDownloads', { name }) }
  let value: string
  try {
    value = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file.path))
  } catch {
    return { error: L('core.keyTools.thatFileIsntText', { name }) }
  }
  if (value.includes('\0')) return { error: L('core.keyTools.thatFileIsntText', { name }) }
  return { value: value.replace(/^\uFEFF/, ''), path: file.path }
}

// What the agent sent, checked. The value is kept as typed (save() trims it); it never appears in an error.
// `downloads`: the folder an `arquivo` is read from (only when the agent has a browser).
export function readKeySave(args: Record<string, unknown>, downloads?: string): { error: string } | { name: string; value: string; why: string; com: string[]; file?: { name: string; path: string } } {
  const name = typeof args['nome'] === 'string' ? args['nome'].trim() : ''
  const bad = keyNameError(name)
  if (bad) return { error: bad }
  const fileName = downloads && typeof args['arquivo'] === 'string' ? args['arquivo'].trim() : ''
  const typed = typeof args['valor'] === 'string' ? args['valor'] : ''
  if (fileName && typed.trim()) return { error: L('core.keyTools.giveEitherValorOrArquivo') }
  let file: { name: string; path: string } | undefined
  let value = typed
  if (fileName) {
    const read = readKeyFile(downloads!, fileName)
    if ('error' in read) return read
    value = read.value
    file = { name: fileName, path: read.path }
  }
  if (!value.trim()) return { error: downloads && !fileName ? L('core.keyTools.giveValorOrArquivo') : L('core.keyTools.theValueIsMissing') }
  if (value.length > MAX_VALUE) return { error: L('core.keyTools.theValueIsTooLong') }
  const v: string = value.trim() // what save() keeps
  if ([v].some((x) => isOpRef(x))) return { error: L('core.keyTools.thatValuePointsTo1passwordAPerson') }
  const raw = typeof args['motivo'] === 'string' ? args['motivo'] : ''
  const rawCom = Array.isArray(args['com']) ? args['com'] : typeof args['com'] === 'string' ? [args['com']] : []
  const com = rawCom.filter((c): c is string => typeof c === 'string' && !!c.trim()).map((c) => c.trim())
  // Anywhere else the agent wrote, the value would end up on a card or in a log.
  if (v.length >= 6 && [name, raw, ...com].some((t) => t.includes(v))) return { error: L('core.keyTools.dontPutTheValueInTheNameThe') }
  if (com.length > MAX_COM) return { error: L('core.keyTools.tooManyColleaguesInComMax', { max: MAX_COM }) }
  return { name, value, why: raw.trim().slice(0, MAX_WHY), com, ...(file ? { file } : {}) }
}

type Preparer = { db: Pick<Db, 'vaultKeys' | 'approvals' | 'createApproval'>; vault: Pick<Vault, 'usable' | 'holdLogin' | 'takeHeld'> }
type Asking = {
  agent: Pick<Agent, 'id' | 'name'>
  requester: Pick<Person, 'id'>
  team: readonly Agent[] // the agents the requester sees
  conversationId: string
  messageId: string
  behalf?: string
  ttlMs: number
  args: Record<string, unknown>
  downloads?: string // the agent's browser downloads, for a value given as `arquivo`
}

// Checks the request and, when it holds, keeps the value encrypted in the Cofre and creates the card. It always asks
// (a key can open production), whatever the agent's autonomy; nothing is saved here. Never overwrites a team key.
export async function prepareKeySave(d: Preparer, a: Asking): Promise<{ error: string } | { approval: Approval; names: string[]; why: string; file?: string }> {
  const read = readKeySave(a.args, a.downloads)
  if ('error' in read) return read
  const { name, value, why } = read
  if (d.vault.usable(a.agent.id, a.requester.id).some((k) => k.name === name)) return { error: L('core.runs.youAlreadyHaveNomeInTheCofre', { keyName: name }) }
  const live = a.team.filter(alive)
  const same = d.db.vaultKeys().filter((k) => !k.owner && k.name === name)
  if (same.length) {
    const holders = [...new Set(same.flatMap((k) => holdersOf(k, live).map((h) => who(h))))].join(', ')
    return { error: L('core.keyTools.theTeamAlreadyHasAKeyCalledName', { name, hasHolders: !!holders, holders }) }
  }
  // Colleagues that get it too: by name or @handle among the ones it sees. Itself is already in.
  const ids: string[] = []
  for (const c of read.com) {
    const found = teamMember(live, c)
    if (!found) return { error: L('core.keyTools.iDontKnowAColleagueCalledNameUse', { name: c.slice(0, 60) }) }
    if (found.id !== a.agent.id && !ids.includes(found.id)) ids.push(found.id)
  }
  const pending = d.db.approvals().filter((x) => x.state === 'pending' && x.connectorId === COFRE_CHAVE)
  if (pending.some((x) => x.args['nome'] === name)) return { error: L('core.keyTools.thereIsAlreadyARequestToSaveThatKey') }
  if (pending.filter((x) => x.agentId === a.agent.id).length >= MAX_PENDING_SAVES) return { error: L('core.keyTools.youAlreadyHaveTooManyRequestsToSave') }
  const names = ids.map((id) => live.find((x) => x.id === id)!.name)
  const id = randomUUID()
  await d.vault.holdLogin(id, { username: name, password: value })
  // The card says only the name and who gets it; `comIds` is what the settlement goes by (names can repeat).
  // A value read from a file says which (a downloaded file's name, never its contents), for whoever decides.
  const what = { nome: name, com: names, comIds: ids, ...(read.file ? { arquivo: read.file.name } : {}) }
  const approval: Approval = {
    id,
    hash: approvalHash(COFRE_CHAVE, GUARDAR_CHAVE, what),
    agentId: a.agent.id,
    conversationId: a.conversationId,
    messageId: a.messageId,
    connectorId: COFRE_CHAVE,
    connectorName: L('core.runs.vault'),
    tool: GUARDAR_CHAVE,
    args: what,
    why,
    highRisk: false,
    state: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + a.ttlMs,
    requestedBy: a.requester.id,
    ...(a.behalf ? { behalf: a.behalf } : {})
  }
  try {
    d.db.createApproval(approval)
  } catch (e) {
    await d.vault.takeHeld(id)
    throw e
  }
  // Held encrypted now: the plain copy leaves the downloads, so a key never sits there in the clear.
  if (read.file) rmSync(read.file.path, { force: true })
  return { approval, names, why, ...(read.file ? { file: read.file.name } : {}) }
}

type Settler = { db: Pick<Db, 'agent' | 'vaultKeys' | 'teamMode' | 'person' | 'addActivity'>; vault: Pick<Vault, 'save'> }

// An approved save, checked again now: the agent is still live, the value is still held, the name is still free, and
// whoever decided may write in the team's drawer (an admin). `held` was taken (and deleted) by the caller whatever the
// decision. Saved as a team key given to the agent and to the colleagues (by id) that are still live.
export async function settleKeySave(d: Settler, ap: Pick<Approval, 'agentId' | 'args' | 'why'>, held: { username: string; password: string } | undefined, by: string): Promise<{ ok: true; name: string; shared: string[] } | { ok: false; reason: string }> {
  const agent = d.db.agent(ap.agentId)
  const name = typeof ap.args['nome'] === 'string' ? ap.args['nome'] : ''
  if (!agent || !alive(agent)) return { ok: false, reason: L('core.keyTools.thisAgentIsNoLongerAvailable') }
  if (!held || !held.password.trim() || !name || held.username !== name || keyNameError(name)) return { ok: false, reason: L('core.keyTools.theValueIsNoLongerHeldAskAgain') }
  if (d.db.vaultKeys().some((k) => !k.owner && k.name === name)) return { ok: false, reason: L('core.keyTools.aTeamKeyWithThatNameAlreadyExists') }
  const asker = drawerAsker(d.db, undefined, by)
  if (!asker || !asker.admin) return { ok: false, reason: L('core.keyTools.onlyAnAdminSavesTheTeamsKeys') }
  const ids = Array.isArray(ap.args['comIds']) ? ap.args['comIds'].filter((x): x is string => typeof x === 'string') : []
  const others = [...new Set(ids)].map((id) => d.db.agent(id)).filter((a): a is Agent => !!a && alive(a) && a.id !== agent.id)
  const note = L('core.keyTools.createdByAgentWhy', { agent: agent.name, hasWhy: !!ap.why, why: ap.why })
  try {
    const saved = await d.vault.save(asker, { name, value: held.password, mine: false, agents: [agent.id, ...others.map((a) => a.id)], approve: false, note })
    // The team's log, as the Cofre page's own saves: never the value.
    if (!saved.owner) d.db.addActivity({ personId: by, kind: 'vault_key.created', target: saved.id, detail: { name: saved.name, agentId: agent.id } })
    return { ok: true, name: saved.name, shared: others.map((a) => a.name) }
  } catch {
    return { ok: false, reason: L('core.loginTools.vaultCouldntSaveItRightNow') }
  }
}
