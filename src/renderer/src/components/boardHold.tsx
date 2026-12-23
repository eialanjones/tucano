// The person's own actions call releaseHolds(), to show their result at once. The columns that used to hold still
// left with the old board, so nothing listens to it today.

const GRACE_MS = 4000 // after an action of the person, the answer may take a moment: nothing is held meanwhile
let graceUntil = 0
const listeners = new Set<() => void>()

/** The person did something here: every column shows what is new now, and for a few seconds no column holds. */
export function releaseHolds(): void {
  graceUntil = Date.now() + GRACE_MS
  listeners.forEach((f) => f())
}
