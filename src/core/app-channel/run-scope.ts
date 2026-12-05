// What the runner does differently in an app channel conversation (docs/app-channel.md §1), kept here so
// runs.ts only asks `deps.app?.runFor(conversationId)` and calls these. A reply there:
// - runs on the channel's own API key (TUCANO_APP_ANTHROPIC_API_KEY), in a Claude config folder of its own, never
//   on the subscription's login, another account or a reserve model;
// - sees only the tools of the channel's connector, on the contact's own account (a connector each person connects);
// - reads nothing of the team: no memories, no peers, no wiki, docs, board, routines or builder sections;
// - asks no approvals (no one could give them over the API: the app's cards are how the person confirms).
import type { Agent, Person, Settings } from '../../shared/types'
import type { PromptOpts } from '../context'
import type { AppPool } from './pool'

export interface AppRun {
  apiKey?: string // unset: the run fails (APP_NO_KEY), it never falls back to the subscription
  connectorId: string
  connectorName: string // as the prompt names it, when it is disconnected
  configDir: string // CLAUDE_CONFIG_DIR for these runs: empty of any login
}

export interface AppRunHooks {
  runFor(conversationId: string): AppRun | undefined // undefined: not an app conversation
  stopRequested(conversationId: string): boolean // the backend asked to stop (or the run timed out)
  pool: AppPool
}

export const APP_NO_KEY = 'app channel has no API key'
export const APP_NOT_CLAUDE = 'app channel runs only on Claude Code models'
export const APP_NO_CONNECTOR = 'connector unavailable' // the channel's connector has no tools for this contact now

// The agent and settings as an app run reads them: no other login, no balancing, no reserve model.
export function appScoped(agent: Agent, settings: Settings): { agent: Agent; settings: Settings } {
  const { accountId: _a, fallbackModelId: _f, fallbackAccountId: _fa, moreReserves: _m, ...rest } = agent
  return { agent: rest as Agent, settings: { ...settings, accounts: [], accountUse: undefined, defaultFallbackModel: undefined, context: '' } }
}

// Why an app run can't start, before anything is spawned: a stop that came while it was queued, no key, another harness.
export function appRefusal(app: AppRun, engine: string, stopped: boolean): { status: 'stopped' } | { status: 'failed'; error: string } | undefined {
  if (stopped) return { status: 'stopped' }
  if (!app.apiKey) return { status: 'failed', error: APP_NO_KEY }
  if (engine !== 'claude') return { status: 'failed', error: APP_NOT_CLAUDE }
  return undefined
}

// The system prompt's inputs for an app run: the agent's own instructions, the conversation, its connector
// tools and the one person it talks to. Everything about the team stays out, the other connectors' names too,
// and nothing asks the app's agent to send the person to another screen for an account.
export function appPrompt(app: AppRun | undefined, requester: Person, full: PromptOpts): PromptOpts {
  if (!app) return full
  const offline = full.offline?.filter((name) => name === app.connectorName) ?? []
  return {
    agent: full.agent,
    settings: full.settings,
    conversation: full.conversation,
    peers: [],
    canRemember: false,
    hasComputer: false,
    web: false,
    connectors: full.connectors,
    people: [requester],
    ...(offline.length ? { offline } : {})
  }
}
