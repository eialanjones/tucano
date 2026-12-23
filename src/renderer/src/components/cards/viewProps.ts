// What every view of the board gets (part B fills the placeholder views with it).
import type { Filters } from './BoardView'
import type { Board, CardView } from './model'
import type { CardsData } from './useCards'

export interface ViewProps {
  b: Board
  data: CardsData
  filters: Filters
  onOpen: (v: CardView, taskId?: string) => void
}
