// The cards of a project, by stage: what is open first, what is finished folded under it.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowProjectRow, FlowTile } from '../../../../../shared/flow/view'
import { Icon } from '../../ui'
import { badgeOf, BadgeRow, DoneOn, Due } from '../board/TileBadges'
import { card, cardMenu } from '../cardActions'
import { Face, type Who } from '../Face'
import { openMenu } from '../Pop'
import { FlIcon, StageMark } from '../symbols'
import { Btn, menuFrom, Skeleton } from '../ui'
import { BringCards } from './BringCards'

const SHOWN = 6

export function ProjectCards({ view, p, tiles, more = 0, who, edits, onOpen, onNew }: { view: FlowBoardView; p: FlowProjectRow; tiles?: FlowTile[]; more?: number; who: (id: string) => Who; edits: boolean; onOpen: (id: string) => void; onNew: () => void }): ReactNode {
  const [all, setAll] = useState<Set<string>>(new Set())
  const [bring, setBring] = useState<Element | null>(null)
  const { stages } = view.board
  const end = stages.find((s) => s.done)?.id
  const own = (tiles ?? []).filter((t) => t.projectId === p.id)
  const done = own.filter((t) => t.stageId === end).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
  const away = own.filter((t) => t.archivedAt && t.stageId !== end)
  const open = own.filter((t) => !t.archivedAt && t.stageId !== end).sort((a, b) => a.position - b.position)

  const row = (t: FlowTile): ReactNode => {
    const lead = t.lead ? who(t.lead) : undefined
    const over = t.stageId === end || !!t.archivedAt
    const live = edits && !t.archivedAt && view.tiles.some((x) => x.id === t.id)
    return (
      <li key={t.id} className={over ? 'is-over' : undefined}>
        <button type="button" className="fl-pj-card" onClick={() => onOpen(t.id)}>
          <span className="fl-pj-card-t">{t.title}</span>
          {!over && <BadgeRow badge={badgeOf(t, who, view.tiles.find((x) => x.id === t.after?.[0])?.title)} urgent={!!t.urgent} id={`fl-pj-b-${t.id}`} />}
          <span className="fl-pj-card-f">
            {!over && t.steps && <span title={L('ui.flow.common.doneOf', { done: t.steps[0], total: t.steps[1] })}>{t.steps[0]}/{t.steps[1]}</span>}
            {over ? t.doneAt && <DoneOn at={t.doneAt} /> : t.dueAt && <Due at={t.dueAt} />}
            {lead ? <Face who={lead} size={24} /> : <i className="fl-face-none" />}
          </span>
        </button>
        {live && <Btn kind="quiet" small menu icon={<FlIcon name="dots" />} label={L('ui.flow.project.cardMore', { title: t.title })} run={(el) => openMenu(menuFrom(el, t.title, [...cardMenu(t, view, { open: onOpen }), 'line', { key: 'off', label: L('ui.flow.doc.takeOffProject'), run: () => void card.edit(view, t, { projectId: null }, { say: true }) }]))} />}
      </li>
    )
  }
  const some = (key: string, list: FlowTile[]): ReactNode => (
    <>
      <ul>{(all.has(key) ? list : list.slice(0, SHOWN)).map(row)}</ul>
      {!all.has(key) && list.length > SHOWN && <button type="button" className="fl-link" onClick={() => setAll((s) => new Set([...s, key]))}>{L('ui.flow.project.seeMore', { n: list.length - SHOWN })}</button>}
    </>
  )
  const folded = (key: string, list: FlowTile[], words: string): ReactNode => list.length > 0 && (
    <div className="fl-pj-stage is-folded">
      <button type="button" className="fl-pj-fold" aria-expanded={all.has(`open-${key}`)} onClick={() => setAll((s) => new Set(s.has(`open-${key}`) ? [...s].filter((k) => k !== `open-${key}`) : [...s, `open-${key}`]))}>
        <span className={`fl-fold ${all.has(`open-${key}`) ? 'is-open' : ''}`}><Icon name="chevron" size={15} /></span>{words}
      </button>
      {all.has(`open-${key}`) && some(key, list)}
      {/* The core sends only the latest ones. */}
      {more > 0 && key === (done.length ? 'done' : 'away') && all.has(`open-${key}`) && (all.has(key) || list.length <= SHOWN) && <p className="fl-hint">{L('ui.flow.project.moreDone', { n: more })}</p>}
    </div>
  )
  return (
    <section className="fl-pj-cards" aria-labelledby="fl-pj-cards">
      <header>
        <h2 id="fl-pj-cards">{L('ui.flow.project.cards')}</h2>
        {edits && <Btn small kind="quiet" run={(el) => setBring(el)}>{L('ui.flow.project.bring')}</Btn>}
        {edits && <Btn small icon={<FlIcon name="plus" size={15} />} run={onNew}>{L('ui.flow.board.newCard')}</Btn>}
      </header>
      {!tiles ? <Skeleton lines={4} /> : !own.length ? <p className="fl-pj-nocards">{L('ui.flow.project.noCards')}</p> : (
        <>
          {stages.map((s, i) => {
            const here = open.filter((t) => t.stageId === s.id)
            return here.length > 0 && (
              <div key={s.id} className="fl-pj-stage">
                <h3><StageMark index={i} of={stages.length} color={s.color} />{s.name}<small>{here.length}</small></h3>
                {some(s.id, here)}
              </div>
            )
          })}
          {folded('done', done, L('ui.flow.project.nDone', { n: done.length }))}
          {folded('away', away, L('ui.flow.project.nAway', { n: away.length }))}
        </>
      )}
      {bring && <BringCards from={bring} view={view} p={p} onClose={() => setBring(null)} />}
    </section>
  )
}
