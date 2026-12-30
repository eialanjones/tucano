// The browser's address follows the screen (store.ts). It is written over, never a new entry in the browser's history,
// with one exception: a card or a project opened on the new board is a step, so the browser's Back closes it. Closing
// it in the app walks that step back, and leaves nothing behind to step through. A card opened from another screen (what
// needs me, a message, a notification) is one too: Back returns there, from Início as well when that is where it opens.
import type { View } from './store'

interface Bar {
  now: () => View | null
  hash: (v: View) => string | undefined
  steps: () => boolean // the new board is on
}

const opens = (was: View | null, v: View): boolean => {
  if (!was) return false
  if (v.kind === 'home') return !!v.card && was.kind !== 'home'
  if (v.kind !== 'board') return false
  // task: an old link, whose card the core still has to find. From what needs me the board itself is one: its "See the board".
  if (was.kind !== 'board') return !!v.card || !!v.task || was.kind === 'approvals'
  return !was.card && !was.task && !v.task && (!!v.card || (!!v.epic && !was.epic))
}

export function addressBar({ now, hash, steps }: Bar): () => void {
  let was: View | null = null
  let walking: ReturnType<typeof setTimeout> | undefined // back was asked, and the browser hasn't done it yet
  const under = (): string | undefined => (history.state as { under?: string } | null)?.under
  const write = (over = false): void => {
    if (walking) return
    const [view, before] = [now(), was]
    const to = view ? hash(view) : undefined
    if (!view || !to) return
    was = view
    if (location.hash === to) return
    const url = `${location.pathname}${location.search}${to}`
    if (!steps()) return history.replaceState(history.state, '', url)
    // Back may still come, late: asked twice it would leave the app. This step is written over, and is no card's any more.
    if (over) return history.replaceState(under() === to ? null : history.state, '', url)
    if (opens(before, view)) return history.pushState({ under: location.hash }, '', url)
    if (under() !== to) return history.replaceState(history.state, '', url)
    walking = setTimeout(() => arrived(true), 1_000)
    history.back()
  }
  const arrived = (late = false): void => {
    clearTimeout(walking)
    walking = undefined
    write(late) // something else may have been opened meanwhile
  }
  window.addEventListener('popstate', () => walking && arrived())
  return () => write()
}
