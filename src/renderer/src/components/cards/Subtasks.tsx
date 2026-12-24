// The subtasks of an open card: the free ones, the ones being worked on (by who took them), the rest, and the
// finished ones folded. One row opens at a time, with everything that can be done with that task.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_BATCH } from '../../../../shared/cards'
import { toast } from '../../store'
import type { Task } from '../../../../shared/types'
import { addSubtasks, linesOf, toggleDone, type CardDocTarget } from './actions'
import { blockerIn, dueSoon, dueWords, free, holderOf, openTasks, standing, whyText, type Board, type CardView } from './model'
import { SubtaskMore } from './SubtaskMore'
import { CqIcon, Face } from './ui'
import type { CardsData } from './useCards'

export interface Picking {
  sel: string[] | null // null: not choosing
  set: (sel: string[] | null) => void
}

interface Props {
  b: Board
  v: CardView
  data: CardsData
  picking: Picking
  openRow: string | null
  setOpenRow: (id: string | null) => void
  onShare: () => void
  onAddDoc: (to: CardDocTarget) => void
  onOpenDoc: (id: string) => void
  onDecide: (t: Task) => void
}

function Row(p: Props & { t: Task }): ReactNode {
  const { b, v, data, t, picking, openRow, setOpenRow } = p
  const s = standing(b, t)
  const choosing = picking.sel !== null
  const isFree = free(b, t)
  const on = choosing && picking.sel!.includes(t.id)
  const open = !choosing && openRow === t.id
  const why = whyText(b, t, data.first)
  const lock = !!blockerIn(b, t)
  const who = holderOf(b, t)
  const live = t.state !== 'done'
  const due = live && t.dueAt ? dueWords(t.dueAt, b.now) : ''
  const pick = (): void => {
    if (!isFree) return
    if (!on && picking.sel!.length >= MAX_BATCH) return void toast(L('ui.cards.upToPerAgent', { n: MAX_BATCH }))
    picking.set(on ? picking.sel!.filter((x) => x !== t.id) : [...picking.sel!, t.id])
  }
  const tickWord = live ? L('ui.cards.markReady') : L('ui.cards.reopen')
  return (
    <li className={`cq-sub is-${s} ${on ? 'is-on' : ''} ${open ? 'is-open' : ''} ${choosing && !isFree ? 'is-off' : ''}`} data-cq-sub={t.id}>
      <div className="cq-sub-r">
        {choosing ? (
          <button className={`cq-tick is-box ${on ? 'is-on' : ''}`} role="checkbox" aria-checked={on} disabled={!isFree} aria-label={L('ui.cards.chooseTitle', { title: t.title })} onClick={pick}>
            {on && <CqIcon name="check" />}
          </button>
        ) : (
          <button className={`cq-tick is-${s} ${lock ? 'is-locked' : ''}`} title={tickWord} aria-label={`${tickWord}: ${t.title}`} disabled={!!v.foreign && !t.personId} onClick={() => void toggleDone(b, t)}>
            {s === 'done' ? <CqIcon name="check" /> : s === 'wait' || s === 'later' ? <CqIcon name="clock" /> : s === 'check' ? <CqIcon name="search" /> : lock ? <CqIcon name="lock" /> : null}
          </button>
        )}
        <button className="cq-sub-b" aria-expanded={choosing ? undefined : open} aria-disabled={choosing && !isFree} onClick={choosing ? pick : () => setOpenRow(open ? null : t.id)}>
          <span className="cq-sub-t">
            <b>{t.title}</b>
            {why && <small className={why.warn ? 'is-warn' : ''}>{why.text}</small>}
            {t.routineId && <small className="cq-badge"><CqIcon name="repeat" size={13} />{L('ui.cards.routine')}</small>}
          </span>
          <span className={`cq-sub-d ${t.dueAt && dueSoon(t.dueAt, b.now) ? 'is-warn' : ''}`}>
            {live && t.priority === 0 && <em>{L('ui.cards.urgent')}{due ? ' · ' : ''}</em>}
            {due}
          </span>
          <span className="cq-sub-w">
            <Face id={who} data={data} size={22} busy={s === 'doing'} />
            <span>{who === b.you ? L('ui.cards.you') : who ? data.first(who) : L('ui.cards.noOwner')}</span>
          </span>
        </button>
      </div>
      {open && <SubtaskMore b={b} v={v} t={t} data={data} onAddDoc={p.onAddDoc} onOpenDoc={p.onOpenDoc} onDecide={p.onDecide} />}
    </li>
  )
}

const Group = ({ title, n, children }: { title: string; n: number; children: ReactNode }): ReactNode =>
  n > 0 ? (
    <section className="cq-grp">
      <h4>{title}<span>{n}</span></h4>
      <ul className="cq-list">{children}</ul>
    </section>
  ) : null

export function Subtasks(p: Props): ReactNode {
  const { b, v, data, picking } = p
  const [draft, setDraft] = useState('')
  const [showDone, setShowDone] = useState(() => v.tasks.length > 0 && v.tasks.every((t) => t.state === 'done')) // nothing else to see: open
  const choosing = picking.sel !== null
  const at = v.tasks.map((t) => ({ t, s: standing(b, t) }))
  const freeOnes = v.tasks.filter((t) => free(b, t))
  const doing = at.filter((x) => x.s === 'doing').map((x) => x.t)
  // The first of these also has its own box above; its row is where the details are.
  const you = at.filter((x) => x.s === 'you').map((x) => x.t)
  const stuck = at.filter((x) => x.s === 'wait' || x.s === 'later' || x.s === 'check' || (x.s === 'todo' && !free(b, x.t))).map((x) => x.t)
  const done = at.filter((x) => x.s === 'done').map((x) => x.t)
  const rows = (list: Task[]): ReactNode => list.map((t) => <Row key={t.id} {...p} t={t} />)

  // What one agent took together is one conversation.
  const lots = new Map<string, Task[]>()
  for (const t of doing) {
    const k = t.workMessageId ?? t.id
    lots.set(k, [...(lots.get(k) ?? []), t])
  }
  const many = [...lots.values()].filter((l) => l.length > 1)
  const single = [...lots.values()].filter((l) => l.length < 2).flat()

  const add = (): void => {
    const lines = linesOf(draft)
    if (!lines.length) return
    setDraft('')
    // Only the lines that couldn't be saved come back to the box, in front of anything typed meanwhile.
    void addSubtasks(v, lines, v.tasks.find((t) => t.agentId && data.agents.has(t.agentId))?.agentId ?? '').then((left) => left.length && setDraft((now) => [...left, now].filter(Boolean).join('\n')))
  }
  const n = picking.sel?.length ?? 0
  return (
    <>
      <div className="cq-subs-h">
        <h3>{choosing ? L('ui.cards.pickSubtasks') : L('ui.cards.subtasks')}</h3>
        {choosing ? (
          <>
            <button className="cq-btn is-ghost is-sm" onClick={() => picking.set(n >= Math.min(freeOnes.length, MAX_BATCH) ? [] : freeOnes.slice(0, MAX_BATCH).map((t) => t.id))}>
              {n >= Math.min(freeOnes.length, MAX_BATCH) ? L('ui.cards.unpickAll') : freeOnes.length > MAX_BATCH ? L('ui.cards.pickCount', { n: MAX_BATCH }) : L('ui.cards.pickAll')}
            </button>
            <button className="cq-btn is-sm" onClick={() => picking.set(null)}>{L('ui.cards.cancel')}</button>
          </>
        ) : (
          !v.foreign && freeOnes.length > 0 && (
            <>
              <button className="cq-btn is-ghost is-sm" onClick={() => (picking.set([]), p.setOpenRow(null))}>{freeOnes.length > 1 ? L('ui.cards.pickSeveral') : L('ui.cards.giveTo')}</button>
              {freeOnes.length > 1 && (
                <button className={`cq-btn is-sm ${you.length ? '' : 'is-ink'}`} onClick={p.onShare}>
                  <CqIcon name="split" />
                  {L('ui.cards.splitAmongAgents')}
                </button>
              )}
            </>
          )
        )}
      </div>
      {!choosing && doing.length > 0 && (
        <section className="cq-grp">
          <h4>{L('ui.cards.doing')}<span>{doing.length}</span></h4>
          {many.map((l) => {
            const who = holderOf(b, l[0]!)
            return (
              <div key={l[0]!.id} className="cq-list cq-lot">
                <div className="cq-lot-h">
                  <Face id={who} data={data} size={26} busy />
                  <span>{L('ui.cards.nameTookTogether', { name: who ? data.first(who) : L('ui.cards.noOwner'), n: l.length })}</span>
                </div>
                <ul>{rows(l)}</ul>
              </div>
            )
          })}
          {single.length > 0 && <ul className="cq-list">{rows(single)}</ul>}
        </section>
      )}
      <Group title={L('ui.cards.free')} n={freeOnes.length}>{rows(freeOnes)}</Group>
      {choosing ? (
        <Group title={L('ui.cards.cantTakeYet')} n={openTasks(v).length - freeOnes.length - doing.length}>{rows(openTasks(v).filter((t) => !free(b, t) && !doing.includes(t)))}</Group>
      ) : (
        <>
          <Group title={L('ui.cards.withYou')} n={you.length}>{rows(you)}</Group>
          <Group title={L('ui.cards.waitingColumn')} n={stuck.length}>{rows(stuck)}</Group>
          {!v.foreign && (
            <label className="cq-add-sub">
              <CqIcon name="plus" size={20} />
              <textarea
                rows={1}
                value={draft}
                placeholder={L('ui.cards.newSubtask')}
                title={L('ui.cards.pasteAList')}
                aria-label={L('ui.cards.newSubtaskHelp')}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), add())
                }}
              />
            </label>
          )}
          {done.length > 0 && (
            <section className="cq-grp is-fin">
              <button className="cq-fold" aria-expanded={showDone || done.some((t) => t.id === p.openRow)} onClick={() => setShowDone(!showDone)}>
                <CqIcon name="chev" size={18} />
                {L('ui.cards.readyCount', { n: done.length })}
              </button>
              {(showDone || done.some((t) => t.id === p.openRow)) && <ul className="cq-list">{rows(done)}</ul>}
            </section>
          )}
        </>
      )}
    </>
  )
}
