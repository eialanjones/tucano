// The board (Quadro) page: the new one (components/flow) while it is on in the settings, else the cards over the tasks
// (components/cards). The new one is a file of its own: while it is off, nothing of it is loaded.
import { lazy, type ReactNode } from 'react'
import { flowOn } from '../../../shared/types'
import { useStore } from '../store'
import { CardsPage } from './cards/CardsPage'

const FlowPage = lazy(() => import('./flow/FlowPage').then((m) => ({ default: m.FlowPage })))

export function BoardPage(): ReactNode {
  return useStore((s) => flowOn(s.settings)) ? <FlowPage /> : <CardsPage />
}
