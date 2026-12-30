// The meeting bridge: its own process, so that sound doesn't stutter while the core is busy.
// What it says to the core is in src/shared/meet-bridge.ts.

import { MEET_BRIDGE_PORT } from '../shared/meet-bridge'
import { Hub } from './hub'
import { log } from './log'
import { createBridgeServer } from './server'

const SECRET_MIN = 32
const STOP_WAIT_MS = 1000

// Node's own report of a crash would print the error, which may quote what was said.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, () => {
    log('unexpected error, stopping')
    process.exit(1)
  })
}

const secret = process.env['MEET_BRIDGE_SECRET'] ?? ''
const hookSecret = process.env['MEET_HOOK_SECRET'] ?? ''
const port = Number(process.env['MEET_BRIDGE_PORT'] || MEET_BRIDGE_PORT)

if (secret.length < SECRET_MIN || hookSecret.length < SECRET_MIN) {
  log(`MEET_BRIDGE_SECRET and MEET_HOOK_SECRET are both needed, ${SECRET_MIN} characters or more`)
  process.exit(1)
}

const { server, stop } = createBridgeServer(new Hub(secret), hookSecret)
server.on('error', () => {
  log('could not listen')
  process.exit(1)
})
server.listen(port, '127.0.0.1', () => log(`listening on port ${port}`))

let stopping = false
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    log('stopping')
    stop()
    // Time for the last events and goodbyes to leave, not for a peer that never answers.
    setTimeout(() => process.exit(0), STOP_WAIT_MS)
  })
}
