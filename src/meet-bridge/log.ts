// Only counts and durations go through here: never words, addresses, tokens or an error's text.
export const log = (line: string): void => console.log(`[meet-bridge] ${line}`)

// An exception in one room's callback ends at that room. Its message may quote what was said, so it is not logged.
export function guard(what: string, run: () => void, fail?: () => void): void {
  try {
    run()
  } catch {
    log(`unexpected error while ${what}`)
    try {
      fail?.()
    } catch {
      log(`unexpected error while giving up on ${what}`)
    }
  }
}
