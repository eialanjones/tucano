// What the screens read, each in one go: many small questions about the same people and boards, answered once.
import type { Call, Has } from './rpc'
import { boardsView, boardView } from './view-board'
import { cardView, projectView } from './view-card'
import { awayView, findView, searchView } from './view-find'

const reading = <T>(x: Call, fn: () => T): T => x.deps.db.reading(fn)

export const readMethods: Has<'flowBoards' | 'flowBoard' | 'flowCard' | 'flowProject' | 'flowAway' | 'flowSearch' | 'flowFind'> = {
  flowBoards: (_p, x) => reading(x, () => boardsView(x, x.person)),
  flowBoard: ({ boardId }, x) => reading(x, () => boardView(x, x.person, boardId)),
  flowCard: ({ cardId }, x) => reading(x, () => cardView(x, x.person, cardId)),
  flowProject: ({ projectId }, x) => reading(x, () => projectView(x, x.person, projectId)),
  flowAway: (p, x) => reading(x, () => awayView(x, x.person, p)),
  flowSearch: (p, x) => reading(x, () => searchView(x, x.person, p)),
  flowFind: ({ id }, x) => reading(x, () => findView(x, x.person, id))
}
