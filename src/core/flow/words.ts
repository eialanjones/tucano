// Everything an agent reads about the board. The parts: what may be said, references and refusals (words-sight.ts), the
// board's rules and list (words-board.ts), one card and its start message (words-card.ts).
export { blockWords, cardLabel, cardRef, findCard, moveBlockWords, sightOf, stepRef, type Sight } from './words-sight'
export { boardList, boardRules, rulesUpdate, stageRules, type ListFilter } from './words-board'
export { cardBrief, startText, type BriefOptions } from './words-card'
