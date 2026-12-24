// The way to do a task an agent asked of a person (Task.guide): the place, which the card opens, and the steps.
// The agent has to give it (src/core/human-tasks.ts); the card shows it (components/cards/PersonGuide.tsx).

// agent_browser: a page of the asking agent's own browser, driven inside the card. site: an address the person opens
// themself. conversation: a card waiting in the conversation the request came from. tucano: a screen of the app.
// outside: another app or the phone, so there is nothing to open.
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
