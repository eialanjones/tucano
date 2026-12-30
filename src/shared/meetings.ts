// Agents in Google Meet: what the settings screen (Settings › Connections › Meet) and the core share.

export interface MeetingSettings {
  enabled: boolean // off until an admin turns it on
  speak: 'called' | 'never' // 'called': answers when someone says its name; 'never': only listens and writes it down
  hoursPerMeeting: number // it leaves after this
  voiceMinutes: number // of voice in one meeting: past them it goes on listening and answers in the chat
}

export const MEETING_LIMITS = { hours: [1, 2, 3], voiceMinutes: [10, 30, 60] } as const

export const defaultMeetingSettings = (): MeetingSettings => ({ enabled: false, speak: 'called', hoursPerMeeting: 2, voiceMinutes: 30 })

const oneOf = <T>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback)

// What the screen (or an old file) asks for, brought inside what's allowed: never an error.
export function clampMeetingSettings(s: Partial<MeetingSettings> | undefined): MeetingSettings {
  const d = defaultMeetingSettings()
  return {
    enabled: s?.enabled === true,
    speak: oneOf(s?.speak, ['called', 'never'] as const, d.speak),
    hoursPerMeeting: oneOf<number>(s?.hoursPerMeeting, MEETING_LIMITS.hours, d.hoursPerMeeting),
    voiceMinutes: oneOf<number>(s?.voiceMinutes, MEETING_LIMITS.voiceMinutes, d.voiceMinutes)
  }
}

export interface MeetingsState {
  available: boolean // this Tucano has what meetings need: the robot's service, the sound's process and the voice's key
  why?: string // why not, in plain words
  settings: MeetingSettings
  problem?: string // on, but something it needs isn't answering now
  now?: { id: string; agentId: string; since: number } // the meeting an agent is in
  month: { meetings: number; voiceMinutes: number } // this calendar month
}
