// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import type { RoadmapProps } from '../props'

export function Roadmap({ view, onOpen }: RoadmapProps): ReactNode {
  return (
    <div className="fl-soon">
      <ul>{view.projects.map((p) => <li key={p.id}><button type="button" className="fl-link" onClick={() => onOpen(p.id)}>{p.name}</button></li>)}</ul>
    </div>
  )
}
