// One project: who is on it, how far it is, its cards by column and its documents.
import { useRef, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { epicPriority, type Priority } from '../../../../shared/cards'
import { call } from '../../rpc'
import { loadGoals, useStore } from '../../store'
import { EpicMenu } from '../epics/EpicBrief'
import { notesOf } from '../epics/epics'
import { PRIORITY_DONE, place, run, setCardPriority, setProject } from './actions'
import { AddDocDialog, DocSheet } from './CardDocs'
import { COLUMNS, doneCount, dueOf, dueSoon, dueWords, lineOf, crewOf, matches, standing, type Board, type CardView } from './model'
import { projectDocs, type ProjectData, type ProjectDoc } from './projectData'
import { Clamp } from './SubtaskMore'
import { Bar, CqIcon, Face, Menu, menuFrom, PriorityMenu, type MenuAt } from './ui'
import { useDrag } from './useDrag'
import type { ViewProps } from './viewProps'

export const ProjectIcon = ({ color, big }: { color: string; big?: boolean }): ReactNode => (
  <span className={`cq-pj-ic ${big ? 'is-big' : ''}`} style={{ ['--l' as string]: color }} aria-hidden="true">
    <svg viewBox="0 0 24 24"><path d="M3.5 7a2 2 0 0 1 2-2h3.6l2 2.4h7.4a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /></svg>
  </span>
)

// Cards say the project's name in their title often enough; inside the project it is left out.
const shortTitle = (title: string, project: string): string => (title.toLowerCase().startsWith(`${project.toLowerCase()}:`) ? title.slice(project.length + 1).trim() || title : title)

// A project has too many tasks for a segment each: one per standing, as wide as its share.
function ProjectBar({ b, p }: { b: Board; p: ProjectData }): ReactNode {
  const by = new Map<string, number>()
  for (const t of p.tasks) {
    const s = standing(b, t)
    by.set(s, (by.get(s) ?? 0) + 1)
  }
  return (
    <span className="cq-bar" aria-hidden="true">
      {['done', 'check', 'doing', 'you', 'wait', 'later', 'todo'].map((s) => (by.has(s) ? <i key={s} className={`is-${s}`} style={{ flexGrow: by.get(s) }} /> : null))}
    </span>
  )
}

function CardGroups({ p, cards, b, data, onOpen }: { p: ProjectData; cards: CardView[] } & Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const drag = useDrag(box, (d) => {
    if (!d.same) return // a column comes from the work: only the order changes here
    const find = (key: string | undefined): CardView | undefined => b.views.find((x) => x.key === key)
    const v = find(d.key)
    if (v) place(b, v, find(d.above), find(d.below))
  })
  const open = (v: CardView): void => void (!drag.justDropped() && onOpen(v))
  return (
    <div ref={box}>
      {COLUMNS.map((col) => {
        const list = cards.filter((v) => v.column === col.id)
        if (!list.length) return null
        return (
          <section key={col.id} className="cq-grp" data-cq-col={col.id}>
            <h4>{col.name()}<span>{list.length}</span></h4>
            <ul className="cq-list">
              {list.map((v) => {
                const line = lineOf(b, v, data.first)
                const due = dueOf(v)
                const title = shortTitle(v.title, p.epic.title)
                return (
                  <li key={v.key} className="cq-pj-c" data-cq-card={v.key} onPointerDown={(e) => drag.down(e, v.key, true)}>
                    <PriorityMenu className="is-only" value={v.priority} title={L('ui.cards.cardPriority')} onPick={(x) => setCardPriority(v, x)} />
                    <div className="cq-pj-cb" role="button" tabIndex={0} aria-label={v.title} onClick={() => open(v)} onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), onOpen(v))
                    }}>
                      <span className="cq-sub-t"><b>{title}</b><small className={line.kind === 'you' ? 'is-warn' : ''}>{line.text}</small></span>
                      <span className={`cq-sub-d ${due !== undefined && dueSoon(due, b.now) ? 'is-warn' : ''}`}>{due !== undefined ? dueWords(due, b.now) : ''}</span>
                      <span className="cq-pj-crew">{crewOf(b, v).slice(0, 3).map((x) => <Face key={x.id} id={x.id} data={data} size={22} busy={x.busy} />)}</span>
                      <span className="cq-pj-prog">
                        {v.tasks.length > 0 && <><Bar b={b} v={v} /><b>{doneCount(v)}/{v.tasks.length}</b></>}
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function DocRow({ x, project, data, onOpen }: { x: ProjectDoc; project: string; data: ViewProps['data']; onOpen: () => void }): ReactNode {
  const { doc } = x
  const where = x.cards.length > 1 ? L('ui.cards.onNCards', { n: x.cards.length }) : x.cards[0] ? shortTitle(x.cards[0].title, project) : L('ui.cards.ofTheProject')
  return (
    <li>
      <button className="cq-pj-doc" onClick={onOpen}>
        <span className="cq-doc-i"><CqIcon name={doc.kind === 'link' ? 'link' : doc.kind === 'restricted' ? 'lock' : 'doc'} size={20} /></span>
        <span className="cq-sub-t"><b>{doc.kind === 'restricted' ? L('ui.cards.restrictedDocument') : doc.name}</b><small>{where}</small></span>
        <span className="cq-pj-dm">{doc.kind === 'link' ? L('ui.cards.link') : L('ui.cards.document')}</span>
        <span className="cq-pj-dm">{new Date(doc.at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</span>
        <Face id={doc.by} data={data} size={24} />
      </button>
    </li>
  )
}

export function ProjectDetail({ p, q, color, b, data, onOpen, onNew, onSeeBoard, onEdit, onBack }: { p: ProjectData; q: string; color: string; onNew: () => void; onSeeBoard: () => void; onEdit: () => void; onBack: () => void } & Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const { epic } = p
  const goals = useStore((s) => s.goals)
  const allDocs = useStore((s) => s.cards?.docs)
  const [tab, setTab] = useState<'cards' | 'docs'>('cards')
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [adding, setAdding] = useState(false)
  const [docId, setDocId] = useState<string | null>(null)
  const docs = projectDocs(p, allDocs ?? [])
  const picked = docs.find((x) => x.doc.id === docId)
  const value = epicPriority(epic)
  const setPriority = (next: Priority): void => {
    if (next === value) return
    const was = epic.priority ?? null
    const save = (priority: Priority | null): Promise<unknown> => call('setPriority', { kind: 'epic', id: epic.id, priority }).then(() => loadGoals())
    void run(() => save(next), { say: PRIORITY_DONE(next), undo: () => save(was) })
  }
  const hits = q ? p.cards.filter((v) => matches(b, v, q, '', '', data.name)) : p.cards
  // The project's own title matched, not a card's: all of them stay.
  const cards = hits.length ? hits : p.cards
  const takeOut = (el: Element): void => {
    const items = p.cards.map((v) => ({ key: v.key, label: v.title, run: () => setProject(v, '', '') }))
    setMenu(menuFrom(el, L('ui.cards.takeOutACard'), items))
  }
  const bring = (el: Element): void => {
    const others = b.views.filter((v) => !v.foreign && v.column !== 'done' && !p.cards.includes(v))
    const items = others.map((v) => ({ key: v.key, label: v.title, run: () => setProject(v, epic.id, epic.title) }))
    setMenu(menuFrom(el, others.length ? L('ui.cards.bringACard') : L('ui.cards.noCardToBring'), items))
  }
  return (
    <>
      <button className="cq-link cq-back" onClick={onBack}><CqIcon name="chev" />{L('ui.cards.tabProjects')}</button>
      <header className="cq-pj-h">
        <ProjectIcon color={color} big />
        <div className="cq-pj-name">
          <h2>{epic.title}</h2>
          <p>{[L('ui.cards.cardCount', { n: p.cards.length }), epic.state === 'done' ? L('ui.cards.projectDone') : '', epic.agentId && data.agents.has(epic.agentId) ? L('ui.epics.epicHeader.nameLooksAfterThisEpic', { name: data.name(epic.agentId) }) : ''].filter(Boolean).join(' · ')}</p>
        </div>
        <PriorityMenu className="is-full" value={value} title={L('ui.cards.projectPriority')} notes={[L('ui.cards.projectUrgentNote'), L('ui.cards.projectHighNote'), L('ui.cards.projectNormalNote'), L('ui.cards.projectLowNote')]} onPick={setPriority} />
        <button className="cq-btn cq-pj-board" onClick={onSeeBoard}>{L('ui.cards.seeOnBoard')}</button>
        <div className="bd cq-bd cq-pj-menu"><EpicMenu epic={epic} notes={goals ? notesOf(goals, epic.id) : []} tasks={b.all} agents={data.agents} onEdit={onEdit} /></div>
      </header>
      <div className="cq-pj-meta">
        <span className="cq-faces">
          {p.holders.slice(0, 6).map((id) => <Face key={id} id={id} data={data} size={26} />)}
          {p.holders.length > 6 && <small>+{p.holders.length - 6}</small>}
        </span>
        {p.due !== undefined && <span className={`cq-due ${dueSoon(p.due, b.now) ? 'is-soon' : ''}`}><CqIcon name="clock" size={14} />{dueWords(p.due, b.now)}</span>}
        {p.tasks.length > 0 && (
          <span className="cq-pj-count">
            <ProjectBar b={b} p={p} />
            {L('ui.cards.readyOf', { done: p.done, total: p.tasks.length })}
          </span>
        )}
      </div>
      <div className="cq-pj-about">
        {epic.why && <Clamp text={epic.why} />}
        <button className="cq-link" onClick={onEdit}>{epic.why ? L('ui.cards.editProject') : L('ui.cards.addDescription')}</button>
      </div>
      <div className="cq-seg" role="group" aria-label={L('ui.cards.projectSections')}>
        <button aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>{L('ui.cards.cardsTab')}<b>{p.cards.length}</b></button>
        <button aria-pressed={tab === 'docs'} onClick={() => setTab('docs')}>{L('ui.cards.documents')}<b>{docs.length}</b></button>
      </div>
      {tab === 'cards' ? (
        <>
          {!p.cards.length && <p className="cq-empty">{L('ui.cards.noCardsInProject')}</p>}
          <CardGroups p={p} cards={cards} b={b} data={data} onOpen={onOpen} />
          <button className="cq-fold" onClick={onNew}><CqIcon name="plus" />{L('ui.cards.newCardIn', { name: epic.title })}</button>
          <button className="cq-fold" aria-haspopup="menu" onClick={(e) => bring(e.currentTarget)}><CqIcon name="split" />{L('ui.cards.bringACard')}</button>
          {p.cards.length > 0 && <button className="cq-fold" aria-haspopup="menu" onClick={(e) => takeOut(e.currentTarget)}><CqIcon name="x" />{L('ui.cards.takeOutACard')}</button>}
        </>
      ) : (
        <div className="cq-pj-docs">
          {!docs.length && <p className="cq-empty">{L('ui.cards.noProjectDocuments')}</p>}
          {docs.length > 0 && <ul className="cq-list">{docs.map((x) => <DocRow key={x.doc.id} x={x} project={epic.title} data={data} onOpen={() => setDocId(x.doc.id)} />)}</ul>}
          <button className="cq-fold" onClick={() => setAdding(true)}><CqIcon name="plus" />{L('ui.cards.addDocumentIn', { name: epic.title })}</button>
        </div>
      )}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {adding && <AddDocDialog to={{ epicId: epic.id, docs: docs.flatMap((x) => ('epicId' in x.doc ? [x.doc] : [])) }} onClose={() => setAdding(false)} />}
      {picked && <DocSheet d={picked.doc} v={picked.cards[0] ?? { title: epic.title, tasks: [] }} onClose={() => setDocId(null)} />}
    </>
  )
}
