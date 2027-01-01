// "Aprovar e sempre permitir": what a card's button saves, and whether there is anything to save. The core
// saves with it and every client offers the button by it, so none is offered that would be ignored.
import { ACTION_KINDS, COMPUTADOR, kindLabel, policyOf, shellActions, toolActions, verdict, type ActionKind } from './actions'
import { neverAllowedForGood, runnerRules } from './classify'
import { isRunner } from './composio'
import { readDeletions, type DeleteScope } from './delete-scope'
import { L } from './lang'
import { ACCESS_REQUEST, CONNECT_ACCOUNT, CONNECT_SERVICE, type Agent, type Approval, type ConnectorTool, type Settings } from './types'
import { COFRE, COFRE_CHAVE, COFRE_LOGIN, REQUEST_WEBHOOK } from './vault'

type Asked = Pick<Approval, 'connectorId' | 'tool' | 'args' | 'highRisk' | 'account'>

// A command on the agent's computer, or on one lent to the server.
export const isCommand = (a: Pick<Approval, 'connectorId' | 'tool'>): boolean => a.connectorId === COMPUTADOR || a.tool === 'node_bash'

// A command is never allowed for good itself, only the kind of action in it, on that computer:
// "computador:publish", beside the connectors' "<connector>:<tool>". Deleting is allowed by where it deletes
// ("computador:delete:work"), never as a whole and never what delete-scope.ts can't place. 'computer' is anywhere
// on the agent's own computer: it covers 'work' and 'git' too, never 'remote'.
type Placed = Exclude<DeleteScope, 'other'>
const PLACED: readonly Placed[] = ['work', 'git', 'remote', 'computer']
export const commandRule = (connectorId: string, kind: ActionKind | `delete:${Placed}`): string => `${connectorId}:${kind}`

// Whether the saved rules allow deleting in a place.
const allows = (connectorId: string, rules: readonly string[], place: Placed): boolean =>
  rules.includes(commandRule(connectorId, `delete:${place}`)) || (place !== 'remote' && rules.includes(commandRule(connectorId, 'delete:computer')))

// What a command's deletions need allowed; undefined when they can't be allowed for good. On the computer of
// the agent the answer depends on which computer it is (its own, or the person's Mac): without the agent, none.
type Where = Pick<Agent, 'computerKind' | 'folders' | 'autoApprove'> | undefined

// "Always" for a deletion exists only on the agent's own isolated computer with no folder of anyone's lent to
// it: never on a lent computer, never on a person's Mac. Asked when offering and again at each command, so a
// saved rule sleeps once a folder is lent.
export const ownComputer = (connectorId: string, agent: Where): boolean => connectorId === COMPUTADOR && !!agent && (agent.computerKind ?? 'linux') === 'linux' && !agent.folders?.length

// What a command's deletions need allowed; undefined when they can't be allowed for good.
function placesOf(command: string): { places: Placed[]; otherPush: boolean } | undefined {
  const { scopes, otherPush } = readDeletions(command)
  return scopes.length && !scopes.includes('other') ? { places: scopes as Placed[], otherPush } : undefined
}

// The kinds of action a command may do without asking. Deleting is one only for this command, when every place
// it deletes in was allowed; a push that only deletes a remote branch or tag comes with that.
export function commandsAllowed(connectorId: string, rules: readonly string[] | undefined, command?: string, agent?: Where): ActionKind[] {
  const out = ACTION_KINDS.filter((k) => k !== 'delete' && !!rules?.includes(commandRule(connectorId, k)))
  if (command === undefined || !ownComputer(connectorId, agent) || !rules?.some((r) => r.startsWith(`${connectorId}:delete:`)) || !shellActions(command).includes('delete')) return out
  const read = placesOf(command)
  if (!read?.places.every((p) => allows(connectorId, rules, p))) return out
  return [...out, 'delete', ...(!read.otherPush && read.places.includes('remote') && !out.includes('push') ? (['push'] as const) : [])]
}

// The places whose deletions the agent was allowed, where that still holds; 'computer' says the narrower ones.
export function deletesAllowed(connectorId: string, rules: readonly string[] | undefined, agent: Where): Placed[] {
  if (!ownComputer(connectorId, agent)) return []
  const out = PLACED.filter((p) => !!rules?.includes(commandRule(connectorId, `delete:${p}`)))
  return out.includes('computer') ? out.filter((p) => p === 'computer' || p === 'remote') : out
}

const PLACE_LABEL: Record<Placed, string> = { work: 'shared.always.deleteWork', git: 'shared.always.deleteGit', remote: 'shared.always.deleteRemote', computer: 'shared.always.deleteComputer' }
const placeLabel = (p: Placed): string => L(PLACE_LABEL[p])

// How the agent's page names a rule of a command: the kind of action, and this computer (one lent is a connector
// with a name of its own). Undefined: a connector tool's, named by its words.
export function kindOfRule(tool: string): string | undefined {
  const place = PLACED.find((p) => tool === `delete:${p}`)
  if (place) return placeLabel(place)
  if (tool.startsWith(CAPTCHA_RULE)) return L('shared.always.captchaOf', { site: tool.slice(CAPTCHA_RULE.length) })
  return (ACTION_KINDS as readonly string[]).includes(tool) ? kindLabel(tool as ActionKind) : undefined
}
// The captchas of a site in the agent's browser, allowed for good: "navegador:captcha/example.com".
const CAPTCHA_RULE = 'captcha/'
export const captchaRule = (site: string): string => `navegador:${CAPTCHA_RULE}${site}`
export const captchaAsked = (a: Pick<Approval, 'connectorId' | 'args'>): string | undefined => (a.connectorId === 'navegador' && typeof a.args['captcha'] === 'string' && a.args['captcha'] ? a.args['captcha'] : undefined)

export const computerOfRule = (connectorId: string): string | undefined => (connectorId === COMPUTADOR ? L('shared.always.computer') : connectorId === 'navegador' ? L('shared.always.browser') : undefined)

// What a card's "hold to always allow" would save, in one line. Listed, not made into a sentence, so no name
// ever needs another case.
export function forGoodLabel(rules: readonly string[], name: string): string {
  return rules
    .map((r) => {
      const tool = r.slice(r.indexOf(':') + 1)
      if (tool === 'delete:computer') return L('shared.always.deleteComputerOf', { name })
      return tool === 'delete:work' ? L('shared.always.deleteWorkOf', { name }) : (kindOfRule(tool) ?? tool)
    })
    .join(' · ')
}

// What asks each time by design: the browser and the apps (each click is its own), a key, an access, an account.
const EACH_TIME_IN = new Set(['navegador', 'apps', COFRE, COFRE_LOGIN, COFRE_CHAVE, 'github', 'whatsapp']) // WhatsApp's is the number's: whatsappAlways
const EACH_TIME = new Set([ACCESS_REQUEST, CONNECT_ACCOUNT, CONNECT_SERVICE, REQUEST_WEBHOOK, 'open_pr'])

// The rules "always allow" saves on the agent; none when this can't be allowed for good. A high-risk one can
// only when it is a command whose deletions all fall in places that may be allowed. `agent`: who asked.
export function alwaysRules(a: Asked, runner = isRunner(a.tool), { agent }: { agent?: Where } = {}): string[] {
  const captcha = captchaAsked(a)
  if (captcha && !a.account && !a.highRisk) return [captchaRule(captcha)]
  if (a.account || EACH_TIME_IN.has(a.connectorId) || EACH_TIME.has(a.tool)) return []
  if (isCommand(a)) {
    const command = String(a.args['command'] ?? '')
    const kinds = shellActions(command)
    if (!kinds.includes('delete')) return a.highRisk ? [] : kinds.map((k) => commandRule(a.connectorId, k))
    // Only the card that is held to approve saves a deleting rule.
    const read = a.highRisk && ownComputer(a.connectorId, agent) ? placesOf(command) : undefined
    if (!read) return []
    // A push that only deletes a remote ref needs no rule of its own. Anything else in the line comes along
    // only when it is a commit or a push; any other kind has to be allowed already.
    const rest = kinds.filter((k) => k !== 'delete' && !(k === 'push' && !read.otherPush))
    const along: ActionKind[] = rest.filter((k) => k === 'commit' || k === 'push')
    if (!rest.every((k) => along.includes(k) || agent?.autoApprove?.includes(commandRule(a.connectorId, k)))) return []
    return [...along.map((k) => commandRule(a.connectorId, k)), ...read.places.map((p) => commandRule(a.connectorId, `delete:${p}`))]
  }
  if (a.highRisk) return []
  if (runner) return runnerRules(a.connectorId, a.tool, a.args) ?? []
  return neverAllowedForGood(a.tool) ? [] : [`${a.connectorId}:${a.tool}`]
}

// "Always send in this conversation" is for a plain send. A correction, anything marked high risk and a template
// opening a conversation on the official API (which always asks) are decided one by one.
export const whatsappAlways = (a: Pick<Approval, 'connectorId' | 'tool' | 'args' | 'highRisk'>): boolean =>
  a.connectorId === 'whatsapp' && a.tool === 'whatsapp_send' && !a.highRisk && !(a.args['first_contact'] === true && a.args['template'] !== undefined)

// What the phones are told: never for high risk, whose "always" takes a hold their button doesn't have.
export const canAlways = (a: Asked): boolean => !a.highRisk && (alwaysRules(a).length > 0 || whatsappAlways(a))

// Whether a connector's tool waits for an ok when whoever looks after the agent asks for it, with nothing from
// outside read yet: what the agent's page counts, by the same verdict its calls get (src/core/runs.ts).
export function toolAsks(t: Pick<ConnectorTool, 'name' | 'cls' | 'highRisk'>, connectorId: string, agent: Pick<Agent, 'autonomy' | 'actionRules' | 'outsideGuard' | 'autoApprove' | 'askFirst'>, settings: Pick<Settings, 'autonomy' | 'actionRules' | 'outsideGuard'>): boolean {
  if (t.cls === 'read') return false
  const alwaysAllowed = !t.highRisk && !neverAllowedForGood(t.name) && !!agent.autoApprove?.includes(`${connectorId}:${t.name}`)
  const v = verdict({ cls: t.cls, kinds: toolActions(t.name), p: policyOf(agent, settings), highRisk: t.highRisk, alwaysAllowed })
  return v.run ? !alwaysAllowed && !!agent.askFirst?.includes(connectorId) : !v.off
}
