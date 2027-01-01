// What a card or a project spent, as the board says it: "406 mi de tokens", and from when it is counted.
import { L } from '../../../../shared/lang'
import { tokens } from '../ui'
import { dateWords } from './when'

export function spentWords(n: number, since: number | undefined, now: number): { total: string; note: string } {
  // Thousands in the language's own word; millions and up as everywhere else, where Portuguese says "de tokens".
  const total = n < 1_000_000
    ? L('ui.flow.spent.totalSmall', { tokens: n >= 1000 ? L('ui.flow.spent.thousands', { n: Math.floor(n / 1000) }) : String(n) })
    : L('ui.flow.spent.total', { tokens: tokens(n) })
  return { total, note: since ? L('ui.flow.spent.since', { day: dateWords(since, now) }) : L('ui.flow.spent.raw') }
}
