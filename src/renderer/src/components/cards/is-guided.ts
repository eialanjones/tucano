// Kept apart from guide.ts so the pure lists (leve/leve-data.ts) can ask it without the store.
import type { Task } from '../../../../shared/types'

// A task that is mine to do, still open, and says how.
export const isGuided = (t: Task, you: string): boolean => !!t.guide && !!you && t.personId === you && !t.suggestedBy && t.state !== 'done' && t.state !== 'review'
