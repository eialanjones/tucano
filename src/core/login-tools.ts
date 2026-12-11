// `salvar_login`: an agent saves a NEW site login (site, username, password) into the Cofre, to sign in later with
// navegador_login. The password is a tool argument, so it is read here and never put on a step, a card or a log:
// a person's approval (by the agent's autonomy) keeps it encrypted in the Cofre until they decide (vault.holdLogin).
import { L } from '../shared/lang'
import type { Approval } from '../shared/types'
import { loginOrigin } from '../shared/vault'
import type { Db } from './db'
import type { ToolDef } from './gateway'
import { isOpRef } from './onepassword'
import { dmOwner } from './people'
import { isAdmin } from './policy-people'
import type { Asker, Vault } from './vault'

const MAX_SITE = 500
const MAX_USER = 200
const MAX_PASSWORD = 500
const MAX_WHY = 300
// How many requests to save a login may wait for a decision at once, and how many logins one reply may save on its own.
export const MAX_PENDING_SAVES = 5
export const MAX_SAVES_PER_REPLY = 3

export function salvarLoginTool(me: string): ToolDef {
  return {
    name: 'salvar_login',
    get description() {
      return L('core.loginTools.savesANewLoginSiteUsername', { me })
    },
    get inputSchema() {
      return {
        type: 'object' as const,
        properties: {
          site: { type: 'string', description: L('core.loginTools.sitesAddressLikeAccountExample') },
          usuario: { type: 'string', description: L('core.loginTools.loginsUsernameOrEmail') },
          senha: { type: 'string', description: L('core.loginTools.loginsPassword') },
          motivo: { type: 'string', description: L('core.loginTools.whatForInOneSentence') }
        },
        required: ['site', 'usuario', 'senha', 'motivo']
      }
    }
  }
}

// What the agent sent, checked: the site's origin, the username, the password as typed (spaces may be part of it), why.
export function readSave(args: Record<string, unknown>): { error: string } | { origin: string; username: string; password: string; why: string } {
  const site = typeof args['site'] === 'string' ? args['site'] : ''
  const origin = site.length <= MAX_SITE ? loginOrigin(site) : undefined
  if (!origin) return { error: L('core.loginTools.thatAddressWontDoForALogin') }
  const username = typeof args['usuario'] === 'string' ? args['usuario'].trim() : ''
  const password = typeof args['senha'] === 'string' ? args['senha'] : ''
  if (!username || !password.trim()) return { error: L('core.loginTools.usernameOrThePasswordIsMissing') }
  if (username.length > MAX_USER || password.length > MAX_PASSWORD) return { error: L('core.loginTools.usernameOrThePasswordIsToo') }
  if ([username, password].some((v) => isOpRef(v))) return { error: L('core.loginTools.thatLoginPointsTo1password') }
  const why = typeof args['motivo'] === 'string' ? args['motivo'].trim().slice(0, MAX_WHY) : ''
  if (password.length >= 6 && (username.includes(password) || why.includes(password))) return { error: L('core.loginTools.dontPutThePasswordInTheUsername') }
  return { origin, username, password, why }
}

// Whose logins the agent's browser uses in this conversation, as the run decides it (vaultLoginsOf in runs.ts): alone, the
// person it works for; with several people, that person's own in their DM, and the team's (unset) anywhere else.
export const loginDrawer = (db: Pick<Db, 'teamMode' | 'ownerId'>, conv: Parameters<typeof dmOwner>[0], who: string): string | undefined =>
  !db.teamMode() ? who : dmOwner(conv, db.ownerId()) === who ? who : undefined

// Who saves into that drawer (the Cofre's Asker), or undefined when this person may not write there.
export function drawerAsker(db: Pick<Db, 'teamMode' | 'person'>, drawer: string | undefined, actor: string): Asker | undefined {
  if (!db.teamMode()) return { id: actor, admin: true, team: false }
  if (drawer) return { id: drawer, admin: false, team: true } // their own drawer
  const person = db.person(actor)
  return person && isAdmin(person) ? { id: actor, admin: true, team: true } : undefined // the team's: an admin's
}

const notAdmin = (): string => L('core.loginTools.onlyAnAdminSavesTheTeams')

type Saver = { db: Pick<Db, 'teamMode' | 'person' | 'addActivity'>; vault: Pick<Vault, 'saveLogin' | 'loginSites'> }

// Saves it for the agent, in the drawer its browser uses, so it can sign in at once. Never overwrites a login it has.
export async function saveForAgent(d: Saver, agentId: string, drawer: string | undefined, actor: string, s: { origin: string; username: string; password: string }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const who = drawerAsker(d.db, drawer, actor)
  if (!who) return { ok: false, reason: notAdmin() }
  if (d.vault.loginSites(agentId, drawer).includes(s.origin)) return { ok: false, reason: L('core.loginTools.thisAgentAlreadyHasALogin') }
  try {
    const saved = await d.vault.saveLogin(who, { site: s.origin, username: s.username, password: s.password, mine: !!drawer, agents: [agentId] }, agentId)
    // The team's log, as the Cofre page's own saves: never the value.
    if (!saved.owner) d.db.addActivity({ personId: actor, kind: 'vault_login.created', target: saved.id, detail: { name: saved.origin, agentId } })
    return { ok: true }
  } catch {
    return { ok: false, reason: L('core.loginTools.vaultCouldntSaveItRightNow') }
  }
}

type Settler = Saver & { db: Saver['db'] & Pick<Db, 'agent' | 'conversation' | 'ownerId'> }

// An approved save, checked again now: the agent, its browser, the password still held, the site still free, and who
// decided may write in that drawer. `held` was taken (and deleted) by the caller whatever the decision.
export async function settleSave(d: Settler, ap: Pick<Approval, 'agentId' | 'args' | 'conversationId' | 'requestedBy'>, held: { username: string; password: string } | undefined, by: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const agent = d.db.agent(ap.agentId)
  const conv = d.db.conversation(ap.conversationId)
  const origin = typeof ap.args['site'] === 'string' ? ap.args['site'] : ''
  if (!agent || agent.archived || agent.deleted || !agent.browser) return { ok: false, reason: L('core.loginTools.thisAgentNoLongerHasABrowser') }
  if (!conv) return { ok: false, reason: L('core.loginTools.conversationNoLongerExists') }
  if (!held || !origin) return { ok: false, reason: L('core.loginTools.passwordIsNoLongerHeldAsk') }
  return saveForAgent(d, agent.id, loginDrawer(d.db, conv, ap.requestedBy ?? by), by, { origin, ...held })
}
