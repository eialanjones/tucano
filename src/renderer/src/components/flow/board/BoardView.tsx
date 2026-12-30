// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import type { BoardViewProps } from '../props'

export function BoardView({ view, onOpen }: BoardViewProps): ReactNode {
  return (
    <div className="fl-soon">
      {view.board.stages.map((s) => (
        <section key={s.id}>
          <h2>{s.name}</h2>
          <ul>{view.tiles.filter((t) => t.stageId === s.id).map((t) => <li key={t.id}><button type="button" className="fl-link" onClick={() => onOpen(t.id)}>{t.title}</button></li>)}</ul>
        </section>
      ))}
    </div>
  )
}
