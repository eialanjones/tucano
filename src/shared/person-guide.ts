// The way to do a task an agent asked of a person (Task.guide): the place, which the card opens, and the steps.
// The agent has to give it (src/core/human-tasks.ts); the card shows it (components/cards/PersonGuide.tsx).

// agent_browser: a page of the asking agent's own browser, driven inside the card. site: an address the person opens
// themself. conversation: a card waiting in the conversation the request came from. tucano: a screen of the app.
// outside: another app or the phone, so there is nothing to open.
import { L } from './lang'
import { looksSecret } from './questions'

export const GUIDE_PLACES = ['agent_browser', 'site', 'conversation', 'tucano', 'outside'] as const
export type GuidePlace = (typeof GUIDE_PLACES)[number]

export const GUIDE_SCREENS = ['vault', 'logins', 'connectors', 'routines', 'board', 'settings'] as const
export type GuideScreen = (typeof GUIDE_SCREENS)[number]

export const MAX_GUIDE_STEPS = 6
export const MAX_GUIDE_STEP = 160
export const MAX_GUIDE_LABEL = 40

export interface PersonGuide {
  place: GuidePlace
  label: string // the place's short name, as a button says it: "SendGrid", "CRM", "App do BTG"
  why?: string // one line
  url?: string // agent_browser and site: https, with no user or password in it
  screen?: GuideScreen // tucano
  steps: string[]
}

// Where the request came from. Kept on the task and never sent to whoever holds it.
export interface GuideSource {
  conversationId: string
  messageId?: string
  profile?: string // whose profile of the agent's browser the asking run used; unset: the team's, or the only one
}

// What `openGuide` did, or why it could not.
export type GuideOpened =
  | { state: 'browser'; agentId: string; whose: 'mine' | 'team'; lane: string } // open at the address, and the person drives it
  | { state: 'conversation'; conversationId: string; messageId?: string }
  | { state: 'busy' } // the agent is using that browser now
  | { state: 'failed'; reason: string } // plain words
  | { state: 'not_allowed' } // this person may not take over that browser, or read that conversation

// What `finishGuide` led to: no agent work waited on it, its agent goes on now, or once it ends what it is doing.
export type GuideFinished = { told: 'none' | 'now' | 'later' }

// ---------- what the agent gives ----------

// The places as the agent names them in its tools.
const PLACE_WORDS: Record<string, GuidePlace> = { navegador_agente: 'agent_browser', site: 'site', conversa: 'conversation', tucano: 'tucano', fora: 'outside' }
const MAX_WHY = 200

// The arguments of the two tools that ask a person (andamento_tarefa, criar_tarefa) that make the guide.
export const guideArgs = () => ({
  por_que: { type: 'string', description: L('core.personGuide.argWhy') },
  lugar: { type: 'string', enum: Object.keys(PLACE_WORDS), description: L('core.personGuide.argPlace') },
  lugar_nome: { type: 'string', maxLength: MAX_GUIDE_LABEL, description: L('core.personGuide.argLabel') },
  endereco: { type: 'string', description: L('core.personGuide.argUrl') },
  tela: { type: 'string', enum: [...GUIDE_SCREENS], description: L('core.personGuide.argScreen') },
  passos: { type: 'array', maxItems: MAX_GUIDE_STEPS, items: { type: 'string', maxLength: MAX_GUIDE_STEP }, description: L('core.personGuide.argSteps') }
})

const said = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

// An https address with no user or password in it.
function cleanUrl(text: string): string | undefined {
  try {
    const u = new URL(text)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined
  } catch {
    return undefined
  }
}

// The guide from the agent's arguments, or what is missing or wrong in them, all at once.
export function parseGuide(args: Record<string, unknown>): { guide: PersonGuide; error?: never } | { error: string; guide?: never } {
  const missing: string[] = []
  const word = said(args['lugar']).toLowerCase()
  const place = Object.hasOwn(PLACE_WORDS, word) ? PLACE_WORDS[word] : undefined
  if (!place) missing.push(L('core.personGuide.needPlace', { places: Object.keys(PLACE_WORDS).join(', ') }))
  const label = said(args['lugar_nome']).replace(/\s+/g, ' ')
  if (!label || label.length > MAX_GUIDE_LABEL) missing.push(L('core.personGuide.needLabel', { max: MAX_GUIDE_LABEL }))
  const why = said(args['por_que']).replace(/\s+/g, ' ')
  if (!why) missing.push(L('core.personGuide.needWhy'))
  const address = said(args['endereco'])
  const needsUrl = place === 'agent_browser' || place === 'site'
  const url = needsUrl && address ? cleanUrl(address) : undefined
  if (needsUrl && !url) missing.push(L('core.personGuide.needUrl'))
  const screen = GUIDE_SCREENS.find((x) => x === said(args['tela']).toLowerCase())
  if (place === 'tucano' && !screen) missing.push(L('core.personGuide.needScreen', { screens: GUIDE_SCREENS.join(', ') }))
  const raw = Array.isArray(args['passos']) ? (args['passos'] as unknown[]) : []
  const steps = raw.map(said)
  if (!steps.length || steps.length > MAX_GUIDE_STEPS || steps.some((x) => !x || x.length > MAX_GUIDE_STEP || /[\r\n]/.test(x))) missing.push(L('core.personGuide.needSteps', { maxSteps: MAX_GUIDE_STEPS, max: MAX_GUIDE_STEP }))
  if (missing.length) return { error: L('core.personGuide.fixBeforeAsking', { list: missing.map((x) => `- ${x}`).join('\n') }) }
  // What the person reads on the card and on their phone: no password or key in any of it.
  if (looksSecret([said(args['o_que']), said(args['titulo']), said(args['onde']), said(args['detalhes']), label, why, address, ...steps].join('\n'))) return { error: L('core.personGuide.noSecrets') }
  return {
    guide: {
      place: place!,
      label,
      why: why.length > MAX_WHY ? `${why.slice(0, MAX_WHY - 1)}…` : why,
      ...(url ? { url } : {}),
      ...(place === 'tucano' ? { screen: screen! } : {}),
      steps
    }
  }
}
