// The one board the migration makes: its stages, types, pace and who gets in.
import { DEFAULT_PLAN } from '../../shared/board-now'
import type { FlowBoard, FlowStage, FlowType } from '../../shared/flow/types'
import type { OldBoard } from './migrate-read'

export const BOARD_ID = 'flow-main'
export const STAGE = { queue: 'st-fila', doing: 'st-fazendo', check: 'st-conferencia', publish: 'st-publicar', done: 'st-feito' } as const
// Where a stage stands in the work: what is left for a later one is done after the earlier ones.
export const STAGE_RANK: Record<string, number> = { [STAGE.queue]: 0, [STAGE.doing]: 0, [STAGE.check]: 1, [STAGE.publish]: 2, [STAGE.done]: 3 }

const stage = (id: string, name: string, color: string, more: Partial<FlowStage> = {}): FlowStage => ({
  id, name, color, people: [], guide: '', exit: '', need: [], limit: 0, hold: false, each: 0, ...more
})
const type = (id: string, name: string, v: string, c: string, hint: string): FlowType => ({ id, name, icon: { k: 'sym', v, c }, hint })

export const TYPES: FlowType[] = [
  type('t-bug', 'Bug', 'bug', '#cf3f3f', 'Algo que funcionava e quebrou.'),
  type('t-feature', 'Feature', 'spark', '#7c4fe0', 'Algo novo, que ainda não existe.'),
  type('t-melhoria', 'Melhoria', 'up', '#2f8f4e', 'Algo que já existe e vai ficar melhor.'),
  type('t-manut', 'Manutenção', 'wrench', '#5d6470', 'Cuidado interno, que o cliente não vê.')
]

// The team's own words, kept out of the code: the board's name, its rules and what each stage says to agents.
export interface BoardSetup {
  name?: string
  guide?: string
  stages?: Partial<Record<keyof typeof STAGE, { guide?: string; exit?: string }>>
}

export function newBoard(old: OldBoard, who: { admin: string; editors: string[]; checkers: string[]; publisher?: string; admins: string[]; out: string[] }, setup: BoardSetup, now: number): FlowBoard {
  const words = (k: keyof typeof STAGE): Partial<FlowStage> => ({ guide: setup.stages?.[k]?.guide ?? '', exit: setup.stages?.[k]?.exit ?? '' })
  const s = old.settings
  return {
    id: BOARD_ID,
    name: setup.name ?? 'Quadro',
    guide: setup.guide ?? '',
    stages: [
      stage(STAGE.queue, 'Fila', '#5d6470', { start: true, ...words('queue') }),
      stage(STAGE.doing, 'Fazendo', '#3f6fd8', words('doing')),
      stage(STAGE.check, 'Conferência', '#d9581a', {
        people: who.checkers,
        other: true,
        ...words('check')
      }),
      stage(STAGE.publish, 'Publicar', '#0f8a8a', {
        people: who.publisher ? [who.publisher] : [],
        ...words('publish')
      }),
      stage(STAGE.done, 'Feito', '#2f8f4e', { done: true, ...words('done') })
    ],
    types: TYPES,
    categories: [],
    fields: [],
    access: { base: 'none', people: Object.fromEntries([...who.editors.map((id) => [id, 'edit' as const]), [who.admin, 'admin' as const]]), agentBase: 'edit', agents: Object.fromEntries([...who.admins.map((id) => [id, 'admin' as const]), ...who.out.map((id) => [id, 'none' as const])]) },
    pace: { rhythm: s.rhythm ?? 'stop', plan: s.boardPlan ?? DEFAULT_PLAN, hold: s.boardHold ?? null },
    position: 0,
    createdAt: now,
    createdBy: who.admin,
    version: 1
  }
}
