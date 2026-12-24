// The foot of a new card being checked: who can't open a file that comes with it, and the buttons that create it.
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { DraftUnread } from '../../../../shared/cards'
import { call } from '../../rpc'
import { useStore } from '../../store'
import { Face } from './ui'
import type { NewCardDraft } from './useNewCard'
import type { CardsData } from './useCards'

export interface Unread {
  list: DraftUnread[]
  failed: boolean
  retry: () => void
  chosen: Record<string, 'share' | 'leave'>
  choose: (fileId: string, c: 'share' | 'leave' | null) => void
  share: string[] // for cardDraftMake
}

// Asked again when who is on the card or what comes with it changes, not on each key.
export function useUnread(d: NewCardDraft, people: string[], fileIds: string[]): Unread {
  const [list, setList] = useState<DraftUnread[]>([])
  const [failed, setFailed] = useState(false)
  const [chosen, setChosen] = useState<Unread['chosen']>({})
  const [round, setRound] = useState(0)
  const key = people.length && fileIds.length ? `${[...new Set(people)].sort().join()}|${fileIds.join()}` : ''
  useEffect(() => {
    setFailed(false)
    if (!key) return setList([])
    let alive = true
    void d
      .flush()
      .then(() => call('cardDraftCheck'))
      .then(
        (r) => alive && setList(r),
        () => alive && (setList([]), setFailed(true))
      )
    return () => {
      alive = false
    }
  }, [key, round])
  const here = list.filter((u) => fileIds.includes(u.fileId))
  return {
    list: here,
    failed,
    retry: () => setRound((n) => n + 1),
    chosen,
    choose: (fileId, c) =>
      setChosen((was) => {
        const { [fileId]: _was, ...rest } = was
        return c ? { ...rest, [fileId]: c } : rest
      }),
    share: here.filter((u) => u.canShare && chosen[u.fileId] === 'share').map((u) => u.fileId)
  }
}

export function Foot({ data, d, unread, agents, start, mineFirst, anyone, helper, working, busy, ready, error, onCreate }: { data: CardsData; d: NewCardDraft; unread: Unread; agents: string[]; start: boolean; mineFirst: boolean; anyone: boolean; helper: string; working: boolean; busy: boolean; ready: boolean; error: string; onCreate: (start: boolean) => void }): ReactNode {
  const paused = useStore((s) => !!s.settings.paused)
  const you = useStore((s) => s.you)
  const nameOf = (fileId: string): string => d.draft?.files.find((f) => f.id === fileId)?.name ?? ''
  const off = busy || working || !ready
  const line = working ? L('ui.newCard.waitForName', { name: helper }) : paused ? L('ui.newCard.paused') : mineFirst ? L('ui.newCard.agentsLater') : start ? L('ui.newCard.onlyWhenYouSay') : anyone ? '' : L('ui.newCard.noAgentYet')
  return (
    <footer className="cq-nc-foot">
      <div className="cq-nc-notes">
        {unread.list.map((u) => {
          const c = unread.chosen[u.fileId]
          const name = nameOf(u.fileId)
          if (c === 'leave') return null
          return (
            <div key={u.fileId} className={`cq-nc-note ${c ? 'is-ok' : ''}`} role="status">
              <span>
                {c ? L('ui.newCard.teamWillRead', { file: name }) : L('ui.newCard.cantOpen', { n: u.who.length, names: u.who.map((id) => (id === you ? L('ui.cards.you') : data.first(id))).join(', '), file: name })}
              </span>
              {c ? <button type="button" className="cq-link" onClick={() => unread.choose(u.fileId, null)}>{L('ui.cards.undo')}</button> : (
                <>
                  {u.canShare && <button type="button" className="cq-btn is-sm" onClick={() => unread.choose(u.fileId, 'share')}>{L('ui.newCard.giveAccess')}</button>}
                  <button type="button" className="cq-link" onClick={() => unread.choose(u.fileId, 'leave')}>{L('ui.newCard.leaveIt')}</button>
                </>
              )}
            </div>
          )
        })}
        {unread.failed && (
          <div className="cq-nc-note" role="status">
            <span>{L('ui.newCard.couldntCheck')}</span>
            <button type="button" className="cq-link" onClick={unread.retry}>{L('ui.cards.tryAgain')}</button>
          </div>
        )}
      </div>
      {error && <p className="cq-err" role="alert">{error}</p>}
      <div className="cq-nc-bar">
        <span className="cq-nc-sum" role="status">
          {agents.length > 0 && <span className="cq-faces">{agents.slice(0, 5).map((id) => <Face key={id} id={id} data={data} />)}</span>}
          {line}
        </span>
        <span className="cq-gap" />
        {start && <button type="button" className="cq-btn is-ghost" disabled={off} onClick={() => onCreate(false)}>{L('ui.newCard.onlyCreate')}</button>}
        <button type="button" className="cq-btn is-ink is-big" disabled={off} onClick={() => onCreate(start)}>{busy ? L('ui.cards.creating') : start ? L('ui.newCard.createAndStart') : L('ui.cards.createCard')}</button>
      </div>
    </footer>
  )
}
