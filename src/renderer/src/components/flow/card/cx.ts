// What every part of the card's window is given: the card, the board it is on, and what this person may do with it.
import { useSyncExternalStore } from 'react'
import type { FlowEvent } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowCardView, FlowTile } from '../../../../../shared/flow/view'
import type { Who } from '../Face'

export interface Cx {
  view: FlowBoardView
  card: FlowCardView | null // null: still coming; what the board already knows is shown meanwhile
  t: FlowTile
  who: (id: string) => Who
  now: number
  edits: boolean // may change it: takes part in the board, and the card isn't put away
  settled: boolean // finished or put away
  onOpen: (cardId: string) => void
}
export type Loaded = Cx & { card: FlowCardView }

// Too narrow for two sides: the facts go in the middle of the card. Asked of the window, not left to the styles, because
// they change places in the page, for the eyes and for a screen reader alike.
const NARROW = '(max-width: 899.98px)'
const onNarrow = (l: () => void): (() => void) => {
  const q = matchMedia(NARROW)
  q.addEventListener('change', l)
  return () => q.removeEventListener('change', l)
}
export const useNarrow = (): boolean => useSyncExternalStore(onNarrow, () => matchMedia(NARROW).matches)

// The last thing someone did to the card: what the app saw of its changes edits nothing.
export const lastEdit = (x: Cx): FlowEvent | undefined => x.card?.events.find((e) => !e.what.startsWith('change_'))
// Who changed the card last, when it wasn't the reader: said beside a text that changed while they were writing.
export const lastBy = (x: Cx): string | undefined => {
  const by = lastEdit(x)?.by
  return by && !x.who(by).me ? x.who(by).name : undefined
}
