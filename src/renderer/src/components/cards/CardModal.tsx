// One card, open: title, who is on it, what it asks of the person, its documents and subtasks, and what was said.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_BATCH, MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../../../shared/cards'
import { MAX_TASK_TITLE, type Task } from '../../../../shared/types'
import { Modal } from '../Modal'
import { claim, join, renameCard, saveDescription, setCardPriority, setProject, archive, type CardDocTarget } from './actions'
import { moveItems } from './BoardView'
import { AddDocDialog, DocSection, DocSheet, useAttach } from './CardDocs'
import { JoinDialog, ShareDialog } from './Dialogs'
import { crewOf, doneCount, dueOf, dueSoon, dueWords, openTasks, type Board, type CardView, projectColor } from './model'
import { Clamp } from './SubtaskMore'
import { Subtasks } from './Subtasks'
import { Bar, CqIcon, Face, fit, Menu, menuFrom, PriorityMenu, type MenuAt } from './ui'
import type { CardsData } from './useCards'
import { Handed, handedOn } from './Handed'
import { YouBox, waitingOnYou } from './YouBox'
import { GuideHostContext, isGuided } from './guide'
import { GuideStage } from './GuideStage'
import { CardTalk } from './CardTalk'
import { WorkList, WorkTalk } from './CardWork'

function Title({ v }: { v: CardView }): ReactNode {
  const [text, setText] = useState(v.title)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => setText(v.title), [v.title])
  useEffect(() => fit(ref.current), [text])
  if (v.foreign) return <h2 className="cq-title">{v.title}</h2>
  const save = (): void => {
    const next = text.trim().replace(/\s+/g, ' ')
    if (next) renameCard(v, next)
    else setText(v.title)
  }
  return (
    <textarea
      ref={ref}
      className="cq-title"
      rows={1}
      value={text}
      maxLength={v.card ? MAX_CARD_TITLE : MAX_TASK_TITLE}
      aria-label={L('ui.cards.cardTitle')}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())}
    />
  )
}

function Description({ v }: { v: CardView }): ReactNode {
  const text = v.card?.description ?? ''
  const [editing, setEditing] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => fit(area.current), [editing])
  if (editing !== null) {
    const save = (): void => {
      saveDescription(v, editing.trim())
      setEditing(null)
    }
    return (
      <section className="cq-desc" data-own-esc onKeyDown={(e) => {
        if (e.key === 'Escape') (e.stopPropagation(), setEditing(null))
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save()
      }}>
        <h3>{L('ui.cards.description')}</h3>
        <textarea ref={area} autoFocus onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)} value={editing} maxLength={MAX_CARD_TEXT} aria-label={L('ui.cards.description')} placeholder={L('ui.cards.descriptionHint')} onChange={(e) => setEditing(e.target.value)} />
        <div className="cq-acts">
          <button className="cq-btn is-ink is-sm" onClick={save}>{L('ui.cards.save')}</button>
          <button className="cq-btn is-sm" onClick={() => setEditing(null)}>{L('ui.cards.cancel')}</button>
        </div>
      </section>
    )
  }
  if (!text) return v.foreign ? null : <button className="cq-btn is-ghost is-sm cq-desc-add" onClick={() => setEditing('')}><CqIcon name="plus" />{L('ui.cards.addDescription')}</button>
  return (
    <section className="cq-desc">
      <div className="cq-desc-h">
        <h3>{L('ui.cards.description')}</h3>
        {v.card?.draft && <span className="cq-draft">{L('ui.cards.draftFromSubtasks')}</span>}
        <button className="cq-link" onClick={() => setEditing(text)}>{L('ui.cards.edit')}</button>
      </div>
      <Clamp key={text} text={text} />
    </section>
  )
}

export function CardModal({ b, v, data, openRow, setOpenRow, onClose, onDecide, onOpen, talkFirst }: { talkFirst?: boolean; b: Board; v: CardView; data: CardsData; openRow: string | null; setOpenRow: (id: string | null) => void; onClose: () => void; onDecide: (t: Task) => void; onOpen: (v: CardView) => void }): ReactNode {
  const [pane, setPane] = useState<'subs' | 'talk'>(talkFirst ? 'talk' : 'subs')
  const [sel, setSel] = useState<string[] | null>(null)
  const [share, setShare] = useState(false)
  const [joining, setJoining] = useState(false)
  const [adding, setAdding] = useState<CardDocTarget | null>(null)
  const [docId, setDocId] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [drop, setDrop] = useState(false)
  const attach = useAttach()
  const [stage, setStage] = useState<string | null>(null)
  const [workId, setWorkId] = useState<string | null>(null)
  const work = v.tasks.find((t) => t.id === workId && t.workMessageId && t.agentId)
  // Which of the tasks waiting on the person the box shows: the one the card was opened on, at first.
  const [shown, setShown] = useState<string | null>(openRow)
  const show = (taskId: string): void => {
    setShown(taskId)
    requestAnimationFrame(() => document.querySelector('.cq-guide-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }
  const staged = v.tasks.find((t) => t.id === stage && isGuided(t, b.you))
  const waiting = waitingOnYou(b, v)
  // A guided task goes first on the card; the rest waits where it always did.
  const guided = waiting.some((t) => isGuided(t, b.you))
  const handed = waiting.length ? undefined : handedOn(b, v)
  const youBox = handed ? <Handed b={b} t={handed} data={data} onOpen={onOpen} onClose={onClose} /> : waiting.length > 0 && <YouBox b={b} v={v} data={data} onDecide={onDecide} shown={shown} onShow={setShown} />
  const doc = v.docs.find((d) => d.id === docId)
  const due = dueOf(v)
  const crew = crewOf(b, v)
  // Only the free ones stay chosen: an agent may have started one meanwhile.
  const chosen = sel?.filter((id) => openTasks(v).some((t) => t.id === id && !t.state)) ?? null
  const give = (agentId: string): void => {
    const list = openTasks(v).filter((t) => chosen!.includes(t.id))
    setSel(null)
    void claim(v, [[agentId, list]], data.first)
  }
  const others = b.views.filter((x) => x.key !== v.key && !x.foreign && x.column !== 'done')
  const more = (el: Element): void => {
    const joinInto = (): void => setJoining(true)
    const items = [
      ...moveItems(b, v, data, onOpen).filter((i) => i.key !== 'open' && i.key !== 'up' && i.key !== 'down' && !/^p\d$/.test(i.key) && i.key !== 'archive'),
      ...(!v.foreign && others.length ? [{ key: 'join', label: L('ui.cards.joinWithAnother'), run: () => queueMicrotask(joinInto) }] : []),
      ...(v.card ? [{ key: 'archive', label: L('ui.cards.archive'), run: () => (openTasks(v).length ? archive(v) : (archive(v), onClose())) }] : [])
    ]
    setMenu(menuFrom(el, v.title, items))
  }
  const project = data.epics.find((e) => e.id === v.epicId)
  return (
    <Modal usage="board_card" title={v.title} onClose={onClose} variant="form" className="cq-modal">
      <div
        className={`cq cq-cd ${staged ? 'is-guiding' : ''}`}
        onDragOver={(e) => {
          if (v.foreign || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDrop(true)
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDrop(false)}
        onDrop={(e) => {
          if (v.foreign || !e.dataTransfer.files.length) return
          e.preventDefault()
          e.stopPropagation()
          setDrop(false)
          void attach.send({ view: v }, [...e.dataTransfer.files])
        }}
      >
        {drop && <div className="cq-drop">{L('ui.cards.dropToAdd')}</div>}
        <header className="cq-cd-h">
          <div className="cq-cd-top">
            {!v.foreign && (
              <label className="cq-prop">
                <span className="cq-label" style={{ ['--l' as string]: projectColor(project?.id) }}>{project?.title ?? L('ui.cards.noProject')}</span>
                <CqIcon name="chev" size={13} />
                <select value={v.epicId ?? ''} aria-label={L('ui.cards.project')} onChange={(e) => setProject(v, e.target.value, data.epics.find((x) => x.id === e.target.value)?.title ?? '')}>
                  <option value="">{L('ui.cards.noProject')}</option>
                  {data.epics.filter((e) => e.state !== 'done' || e.id === v.epicId).map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
                </select>
              </label>
            )}
            {v.foreign && v.tasks[0]?.cardTitle && <span className="cq-given">{L('ui.cards.onCard', { title: v.tasks[0].cardTitle })}</span>}
            <span className="cq-gap" />
            {!v.foreign && <button className="cq-icon" aria-label={L('ui.cards.moreCardActions')} aria-haspopup="menu" onClick={(e) => more(e.currentTarget)}><CqIcon name="dots" size={20} /></button>}
            <button className="cq-icon" aria-label={L('ui.cards.close')} onClick={onClose}><CqIcon name="x" size={20} /></button>
          </div>
          <Title v={v} />
          <div className="cq-cd-meta">
            <span className="cq-faces">{crew.slice(0, 6).map((x) => <Face key={x.id} id={x.id} data={data} busy={x.busy} />)}</span>
            {!v.foreign && <PriorityMenu className="is-full" value={v.priority} title={L('ui.cards.cardPriority')} onPick={(p) => setCardPriority(v, p)} />}
            {due !== undefined && <span className={`cq-due ${dueSoon(due, b.now) ? 'is-soon' : ''}`}><CqIcon name="clock" size={14} />{dueWords(due, b.now)}</span>}
            {v.tasks.length > 0 && (
              <span className="cq-cd-prog">
                <Bar b={b} v={v} />
                <small>{L('ui.cards.readyOf', { done: doneCount(v), total: v.tasks.length })}</small>
              </span>
            )}
          </div>
        </header>
        {!staged && (
        <div className="cq-panes" role="tablist">
          <button role="tab" aria-selected={pane === 'subs'} onClick={() => setPane('subs')}>{L('ui.cards.subtasks')}</button>
          <button role="tab" aria-selected={pane === 'talk'} onClick={() => setPane('talk')}>{L('ui.cards.conversation')}{v.notes.length > 0 && ` (${v.notes.length})`}</button>
        </div>
        )}
        {staged ? (
          <GuideStage
            key={staged.id}
            t={staged}
            onBack={() => setStage(null)}
            onDone={() => setStage(null)}
          />
        ) : (
        <GuideHostContext.Provider value={{ openStage: setStage, show, showWork: (id) => (setWorkId(id), setPane('talk')), close: onClose }}>
        <div className="cq-cd-body" data-pane={pane}>
          <div className="cq-cd-main">
            {(guided || handed) && youBox}
            <Description v={v} />
            {!guided && !handed && youBox}
            <DocSection v={v} onAdd={() => setAdding({ view: v })} onOpen={setDocId} />
            {attach.sending.length > 0 && <p className="cq-hint" role="status">{L('ui.cards.sendingName', { name: attach.sending[0]! })}</p>}
            <Subtasks b={b} v={v} data={data} picking={{ sel: chosen, set: setSel }} openRow={openRow} setOpenRow={setOpenRow} onShare={() => setShare(true)} onAddDoc={setAdding} onOpenDoc={setDocId} onDecide={onDecide} />
            {chosen !== null && (
              <div className="cq-lotbar">
                <b>{chosen.length ? L('ui.cards.chosenWhoTakes', { n: chosen.length }) : L('ui.cards.pickUpTo', { n: MAX_BATCH })}</b>
                {chosen.length > 0 && (
                  <div>
                    {data.team.map((a) => (
                      <button key={a.id} className="cq-chip" onClick={() => give(a.id)}>
                        <Face id={a.id} data={data} size={20} />
                        <span>{data.first(a.id)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          {work && <WorkTalk key={work.id} b={b} v={v} t={work} data={data} onBack={() => setWorkId(null)} />}
          <CardTalk b={b} v={v} data={data} hidden={!!work} top={<WorkList b={b} v={v} data={data} onOpen={setWorkId} />} />
        </div>
        </GuideHostContext.Provider>
        )}
      </div>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {share && <ShareDialog b={b} v={v} data={data} onClose={() => setShare(false)} />}
      {joining && <JoinDialog others={others} onPick={(x) => (setJoining(false), onClose(), void join(v, x))} onClose={() => setJoining(false)} />}
      {adding && <AddDocDialog to={{ view: v, ...(adding.taskId ? { taskId: adding.taskId } : {}) }} onClose={() => setAdding(null)} />}
      {doc && <DocSheet d={doc} v={v} onClose={() => setDocId(null)} />}
    </Modal>
  )
}
