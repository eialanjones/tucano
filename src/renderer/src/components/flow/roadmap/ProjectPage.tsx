// Not written yet: a small stand-in with the final props, so the page around it works.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { useProject } from '../../../store/flow'
import type { ProjectPageProps } from '../props'

export function ProjectPage({ projectId, view, onBack, onOpenCard }: ProjectPageProps): ReactNode {
  const { project } = useProject(projectId)
  return (
    <div className="fl-soon">
      <button type="button" className="fl-link" onClick={onBack}>{L('ui.flow.board.roadmap')}</button>
      <h2>{project?.project.name ?? view.projects.find((p) => p.id === projectId)?.name}</h2>
      <ul>{project?.tiles.map((t) => <li key={t.id}><button type="button" className="fl-link" onClick={() => onOpenCard(t.id)}>{t.title}</button></li>)}</ul>
    </div>
  )
}
