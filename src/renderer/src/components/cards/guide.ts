// What the guide of a person's task (Task.guide, shared/person-guide.ts) shares between its box, its stage and the board.
import { createContext } from 'react'
import { L } from '../../../../shared/lang'
import type { GuideFinished } from '../../../../shared/person-guide'
import type { Task } from '../../../../shared/types'
import { call } from '../../rpc'
import { useStore } from '../../store'
import { isGuided } from './is-guided'

export { isGuided }

// Whether an agent's work waits on it: the assignee's view says so; on my own board the list of tasks does.
export function useAgentWaits(t: Task): boolean {
  return useStore((s) => !!t.agentWaits || (t.owner === s.you && !!s.tasks?.some((x) => x.blockedBy === t.id && x.state !== 'done')))
}

export function finishedWords(told: GuideFinished['told'], name: string): string {
  if (told === 'now') return L('ui.personGuide.told', { name })
  if (told === 'later') return L('ui.personGuide.toldLater', { name })
  return L('ui.personGuide.finished')
}

// What was just given back here, for the card to say who has it now (Handed.tsx): `workId`, the agent's task that waited on it.
export const handedTasks = new Map<string, { told: GuideFinished['told']; workId?: string }>()

// The tasks whose place was already opened: going there may leave the card, and finishing is the next step on return.
export const openedGuides = new Set<string>()

// Opening and leaving one task's browser go one after the other, so a late leave never takes it from a new open.
const turns = new Map<string, Promise<unknown>>()
export function inTurn<T>(taskId: string, job: () => Promise<T>): Promise<T> {
  const next = (turns.get(taskId) ?? Promise.resolve()).then(job)
  turns.set(taskId, next.catch(() => {}))
  return next
}

// A reload takes the stage away without leaving it: what this tab held is given back when the page is up again.
const HELD = 'tucano.guide'
export const rememberHeld = (taskId: string): void => sessionStorage.setItem(HELD, taskId)
export const forgetHeld = (): void => sessionStorage.removeItem(HELD)
export function returnHeld(): void {
  const taskId = sessionStorage.getItem(HELD)
  if (!taskId) return
  forgetHeld()
  void inTurn(taskId, () => call('leaveGuide', { taskId })).catch(() => {})
}

// Given by whoever can hold the stage: the open card, or Leve. `close` leaves the card for another screen;
// `showWork` opens a subtask's conversation in the card.
export const GuideHostContext = createContext<{ openStage: (taskId: string) => void; show?: (taskId: string) => void; showWork?: (taskId: string) => void; close?: () => void } | null>(null)
