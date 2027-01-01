// Where in the board the page is: the board, the roadmap or a project of it, and the card open on top. It lives in the
// app's address, so Back closes a card and a reload brings it back. Old links name only a card, a task or a project:
// the core says on which board it is.
import { useCallback, useEffect, useRef, useState } from 'react'
import { L } from '../../../../shared/lang'
import { boardAt } from '../../address'
import { call, RpcRejection } from '../../rpc'
import { getState, goBack, navigate, replaceView, stepBack, toast, useStore } from '../../store'
import { useBoards, useFlow } from '../../store/flow'

const LAST = 'flow.board' // the last one opened on this device
const last = (): string | undefined => {
  try {
    return localStorage.getItem(LAST) ?? undefined
  } catch {
    return undefined
  }
}
export function rememberBoard(id: string): void {
  try {
    localStorage.setItem(LAST, id)
  } catch {
    /* it just opens on the first one next time */
  }
}

export interface Route {
  boardId: string | undefined // undefined: not known yet, or there is none
  none: boolean // no board for this person
  tab: 'board' | 'road' | 'plan'
  project?: string
  card?: string
  step?: string // the subtask an old link was about
  failed: boolean
  retry: () => void
  go: (to: { board?: string; tab?: 'epics' | 'plan'; epic?: string; card?: string }) => void // a step: Back comes here again
  close: () => void // the card on top
}

export function useRoute(): Route {
  // Settings, Connectors and an agent's page open over this one, which stays where it was under them (App.tsx).
  const view = useStore((s) => s.view)
  const held = useRef<Extract<typeof view, { kind: 'board' }>>(undefined)
  if (view?.kind === 'board') held.current = view
  else if (view && !['settings', 'connectors', 'agent'].includes(view.kind)) held.current = undefined
  const asked = held.current
  const { boards, failed, retry } = useBoards()
  const gone = useFlow((s) => s.gone)
  const [step, setStep] = useState<{ card: string; id: string } | null>(null)
  const [lost, setLost] = useState(false) // where it is couldn't be asked
  const [again, setAgain] = useState(0)

  const looking = asked && (asked.task ?? (asked.board ? undefined : (asked.card ?? asked.epic)))
  const isProject = !asked?.task && !asked?.card
  useEffect(() => {
    if (!looking) return
    let alive = true
    setLost(false)
    call('flowFind', { id: looking }).then(
      (at) => {
        if (!alive) return
        if (!at) {
          toast(isProject ? L('ui.flow.project.gone') : L('ui.flow.board.cardNotHere'))
          return replaceView(boardAt(isProject ? { tab: 'epics' } : {}))
        }
        if ('projectId' in at) return replaceView(boardAt({ board: at.boardId, epic: at.projectId }))
        if (at.stepId) setStep({ card: at.cardId, id: at.stepId })
        replaceView(boardAt({ board: at.boardId, card: at.cardId }))
      },
      (e: unknown) => {
        if (!alive) return
        if (e instanceof RpcRejection && e.message) toast(e.message)
        setLost(true)
      }
    )
    return () => void (alive = false)
  }, [looking, isProject, again])

  // Until the list comes, the one of last time opens at once; the list then says whether it is still there.
  const known = last()
  const guess = boards ? (boards.boards.find((b) => b.id === known) ?? boards.boards[0])?.id : known
  const boardId = looking ? undefined : (asked?.board ?? guess)
  useEffect(() => {
    if (asked && !looking && !asked.board && boards && guess) replaceView(boardAt({ ...asked, board: guess }))
  }, [asked, looking, boards, guess])
  // Out of a board, or it was archived, while it was open.
  useEffect(() => {
    if (!gone || gone !== asked?.board || !boards) return
    toast(L('ui.flow.board.lostAccess'))
    replaceView(boardAt({ board: boards.boards.find((b) => b.id !== gone)?.id }))
  }, [gone, asked?.board, boards])

  const go = useCallback((to: Parameters<Route['go']>[0]) => navigate(boardAt(to)), [])
  const close = useCallback(() => {
    const { view, navBack } = getState()
    if (view?.kind !== 'board' || !view.card) return
    // Opened from another screen (what needs me, a message, a notice), closing it returns there, past the cards in between.
    const from = navBack.findLastIndex((v) => v.kind !== 'board' || (!v.card && !v.task))
    if (from >= 0 && navBack[from]!.kind !== 'board') return stepBack(navBack.length - 1 - from)
    const under = boardAt({ board: view.board, tab: view.tab, epic: view.epic })
    // Opened from here, closing it is going back; from a link, there is nothing to go back to.
    if (JSON.stringify(navBack.at(-1)) === JSON.stringify(under)) goBack()
    else replaceView(under)
  }, [])

  const card = looking ? undefined : asked?.card
  return {
    boardId,
    none: !looking && !!boards && !boards.boards.length,
    tab: asked?.tab === 'epics' ? 'road' : asked?.tab === 'plan' ? 'plan' : 'board',
    ...(asked?.epic && !looking ? { project: asked.epic } : {}),
    ...(card ? { card } : {}),
    ...(card && step?.card === card ? { step: step.id } : {}),
    failed: (!!looking && lost) || (!!failed && !boards && !boardId),
    retry: () => (setAgain((n) => n + 1), retry()),
    go,
    close
  }
}
