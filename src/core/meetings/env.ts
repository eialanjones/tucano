// What the meetings read from the server's environment, once, at start. The keys then leave process.env, so that
// no program an agent runs inherits them.
export interface AttendeeConfig {
  url: string
  key: string
}

const SECRET_MIN = 32

let attendee: AttendeeConfig | undefined
let secret: string | undefined

export function takeMeetEnv(env: NodeJS.ProcessEnv): void {
  const url = env['ATTENDEE_URL']?.trim().replace(/\/+$/, '')
  const key = env['ATTENDEE_KEY']?.trim()
  attendee = url && key ? { url, key } : undefined
  const bridge = env['MEET_BRIDGE_SECRET']?.trim()
  secret = bridge && bridge.length >= SECRET_MIN ? bridge : undefined
  delete env['ATTENDEE_KEY']
  delete env['MEET_BRIDGE_SECRET']
  delete env['MEET_HOOK_SECRET'] // the sound's process's alone
}

export const attendeeConfig = (): AttendeeConfig | undefined => attendee
export const bridgeSecret = (): string | undefined => secret
