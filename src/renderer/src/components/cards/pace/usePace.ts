// The board's pace as the header shows it (shared/board-now.ts over the settings), and saving a change to it.
import { useEffect, useState } from 'react'
import { boardNow, type BoardNow } from '../../../../../shared/board-now'
import type { Rhythm, Settings } from '../../../../../shared/types'
import { call } from '../../../rpc'
import { useStore } from '../../../store'
import { useDispatch } from '../../epics/BoardRhythm'

export interface PaceNow extends BoardNow {
  base: Rhythm // the saved pace, under the hours and a change for a while
  wanted: BoardNow['doing'] // what `doing` would be without the quota brake
  quiet: boolean // the app-wide quiet hours hold the board
  at: number
}

// Not the store's updateSettings: the screen keeps showing what is saved, and hears of a failure.
export const saveBoard = (patch: Partial<Omit<Settings, 'engines'>>): Promise<unknown> => call('updateSettings', { patch })

export function usePace(): PaceNow {
  const settings = useStore((s) => s.settings)
  const [, tick] = useState(0)
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 20_000)
    return () => clearInterval(i)
  }, [])
  // Quiet hours run on the server's clock, so the server says whether they hold the board.
  const dispatch = useDispatch(!!settings.quietHours)
  const at = Date.now()
  const now = boardNow(settings, at)
  const wanted = now.braked ? boardNow({ ...settings, boardPlan: { ...now.plan, brake: null } }, at).doing : now.doing
  return { ...now, at, wanted, base: settings.rhythm ?? 'stop', quiet: !!settings.quietHours && dispatch.state?.held === 'quiet' }
}
