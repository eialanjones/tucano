// What each one on the team holds, in the board's one order. Pure.
import type { Task } from '../../../../shared/types'
import { holderOf, standing, type Board, type CardView } from './model'

export interface Lot {
  v: CardView
  tasks: Task[]
}
export interface Member {
  id: string
  now: Lot[] // being worked on; for me, what waits for my answer
  queue: Lot[]
  waiting: Lot[]
  done: Task[] // closed in the last seven days, newest first
  nNow: number
  nQueue: number
  nWaiting: number
}

const WEEK = 7 * 86_400_000
const doneAt = (t: Task): number => t.acceptedAt ?? t.doneAt ?? 0

export function memberData(b: Board, id: string): Member {
  const me = id === b.you
  const lots = (pick: (t: Task) => boolean): Lot[] =>
    b.views.flatMap((v) => {
      const tasks = v.tasks.filter((t) => t.state !== 'done' && pick(t))
      return tasks.length ? [{ v, tasks }] : []
    })
  const held = (t: Task): boolean => !t.suggestedBy && holderOf(b, t) === id
  // Whatever needs my answer is mine to answer, whoever holds the task; for everyone else it is a wait.
  const now = lots((t) => (me ? standing(b, t) === 'you' || (held(t) && standing(b, t) === 'doing') : held(t) && standing(b, t) === 'doing'))
  const queue = lots((t) => held(t) && (standing(b, t) === 'todo' || standing(b, t) === 'later'))
  const waiting = lots((t) => held(t) && (standing(b, t) === 'wait' || standing(b, t) === 'check' || (!me && standing(b, t) === 'you')))
  const count = (l: Lot[]): number => l.reduce((n, x) => n + x.tasks.length, 0)
  const done = b.all.filter((t) => t.state === 'done' && holderOf(b, t) === id && doneAt(t) >= b.now - WEEK).sort((x, y) => doneAt(y) - doneAt(x))
  return { id, now, queue, waiting, done, nNow: count(now), nQueue: count(queue), nWaiting: count(waiting) }
}
