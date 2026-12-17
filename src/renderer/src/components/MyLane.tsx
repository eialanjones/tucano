// "Comigo": what other people (or their agents) gave me to do. One thing in focus at a time, with the three ways out:
// done, can't now (with the reason) and pass it on. The rest waits below as short rows. Each is the same task as its card
// in the columns: opening a row opens that card.
import { useMemo, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Task } from '../../../shared/types'
import { loadTasks, teamMode, useStore } from '../store'
import { arrived, NoteLines, PersonActions, useAsker } from './PersonTask'
import { ago } from './ui'

function Focus({ t, onOpen }: { t: Task; onOpen: (id: string) => void }): ReactNode {
  const asker = useAsker(t)
  return (
    <div className="bd-my-focus" aria-label={L('ui.myLane.nowTitle', { title: t.title })}>
      <div className="bd-my-now">{t.state === 'doing' ? L('ui.board.doing') : L('ui.board.toDo')}</div>
      <div className="bd-my-who">{asker.face}<b>{asker.line}</b><span>· {ago(arrived(t))}</span></div>
      <button type="button" className="bd-my-title bd-pt-open" onClick={() => onOpen(t.id)}>{t.title}</button>
      <NoteLines notes={t.notes} />
      <PersonActions key={`${t.id}:${t.state ?? 'todo'}`} t={t}><button type="button" className="bd-my-link" onClick={() => onOpen(t.id)}>{L('ui.personTask.seeOnBoard')}</button></PersonActions>
    </div>
  )
}

function Row({ t, onPick }: { t: Task; onPick: () => void }): ReactNode {
  const asker = useAsker(t)
  return (
    <button className="bd-my-row" onClick={onPick} aria-label={L('ui.myLane.openTitle', { title: t.title })}>
      {asker.face}
      <span className="t">{t.title}</span>
      <small>{L('ui.myLane.fromNameAgo', { name: asker.name, ago: ago(arrived(t)) })}</small>
    </button>
  )
}

// The "Comigo" lane inside the board's right-hand panel (BoardSide), which brings its own heading and count.
export function MyLane({ onOpen }: { onOpen: (id: string) => void }): ReactNode {
  const forMe = useStore((s) => s.forMe)
  const failed = useStore((s) => s.forMeError)
  const people = useStore((s) => s.people)
  const open = useMemo(() => (forMe ?? []).filter((t) => t.state !== 'done').sort((a, b) => Number(b.state === 'doing') - Number(a.state === 'doing') || arrived(a) - arrived(b)), [forMe])
  // A read that failed says so calmly, with a retry; a list already on screen stays.
  const errorLine = failed ? (
    <div className="bd-my-err">
      <span>{L('ui.myLane.couldntLoadYourTasks')}</span>
      <button type="button" className="bd-my-link" onClick={() => void loadTasks()}>{L('ui.myLane.tryAgain')}</button>
    </div>
  ) : null
  if (forMe === null) return errorLine ? <section className="bd-my" aria-label={L('ui.myLane.withMe')}>{errorLine}</section> : null
  if (!open.length) {
    if (failed) return <section className="bd-my" aria-label={L('ui.myLane.withMe')}>{errorLine}</section>
    // Nothing for a single person's desktop: the lane is for a team. Empty but loaded, it says so calmly.
    if (!teamMode({ people })) return null
    return <div className="bd-my bd-my-empty"><b>{L('ui.myLane.nothingWithYouRightNow')}</b><span>{L('ui.myLane.whenSomeoneGivesYouATask')}</span></div>
  }
  const focus = open[0]!
  const rest = open.filter((t) => t.id !== focus.id)
  return (
    <section className="bd-my" aria-label={L('ui.myLane.withMe')}>
      {errorLine}
      <Focus key={focus.id} t={focus} onOpen={onOpen} />
      {rest.map((t) => <Row key={t.id} t={t} onPick={() => onOpen(t.id)} />)}
    </section>
  )
}
