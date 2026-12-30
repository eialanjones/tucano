// What the page gives each of its screens. Kept together, so who writes one of them and who shows it agree.
import type { FlowIcon, FlowStage } from '../../../../shared/flow/types'
import type { FlowBoardView, FlowHits } from '../../../../shared/flow/view'
import type { Filters } from '../../store/flow'

export interface BoardViewProps {
  view: FlowBoardView
  filters: Filters
  hits: FlowHits | null // what the search found beyond what the cards show; null: not asked, or still asking
  onFilters: (f: Filters) => void
  filtersOpen: boolean // the filter row (a sheet on a phone), opened from the bar
  onFiltersOpen: (open: boolean) => void
  onOpen: (cardId: string, asking?: boolean) => void // asking: straight at what is missing, to send it back
  onNew: (stageId?: string) => void
  onArchive: (q?: string) => void // the archived cards, looking for these words
  onProject: (projectId: string) => void // its page
  editing: boolean // Personalizar is open: the gaps between stages show, and a header picks its stage
  stageId?: string // the stage picked there
  onStage: (stageId: string) => void
}
export interface CardWindowProps { cardId: string; view: FlowBoardView | null; stepId?: string; asking?: boolean; onClose: () => void; onOpen: (cardId: string) => void }
export interface NewCardProps { view: FlowBoardView; from: Filters; stageId?: string; projectId?: string; onClose: () => void; onDone: (cardId: string, open: boolean) => void }
export interface ArchiveProps { boardId: string; view: FlowBoardView; q?: string; onOpen: (cardId: string) => void; onClose: () => void }
export interface RulesPanelProps { view: FlowBoardView; stageId?: string; onStage: (stageId?: string) => void; onClose: () => void }
export interface StageMenuProps { view: FlowBoardView; stage: FlowStage; from: Element; onRename: () => void; onEdit: () => void; onClose: () => void }
export interface BoardDialogProps { board?: FlowBoardView; onClose: () => void; onDone: (boardId: string) => void }
export interface IconPickerProps { from: Element; value?: FlowIcon; must?: boolean; onPick: (i: FlowIcon | null) => void; onClose: () => void }
export interface PaceButtonProps { view: FlowBoardView }
export interface PaceDialogProps { view: FlowBoardView; onClose: () => void }
export interface RoadmapProps { view: FlowBoardView; q: string; onOpen: (projectId: string) => void; onNew: (at?: { start: string; end: string }) => void }
export interface ProjectPageProps { projectId: string; view: FlowBoardView; onBack: () => void; onOpenCard: (cardId: string) => void; onNewCard: (projectId: string) => void; onSeeBoard: (projectId: string) => void }
export interface NewProjectProps { view: FlowBoardView; dates?: { start: string; end: string }; onClose: () => void; onDone: (projectId: string) => void }
