// One project: how it is going and why, what it is for, its cards, what was said and kept, and its facts at the side.
import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TEXT, MAX_CARD_TITLE } from '../../../../../shared/cards'
import { canEdit } from '../../../../../shared/flow/rules'
import type { FlowEvent } from '../../../../../shared/flow/types'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { boardAt, viewToHash } from '../../../address'
import { windowless } from '../../../store'
import { useNow, useProject } from '../../../store/flow'
import { Icon } from '../../ui'
import { copyLink } from '../cardActions'
import { Docs } from '../Docs'
import { Face, useWho, type Who } from '../Face'
import type { ProjectPageProps } from '../props'
import { FlIcon } from '../symbols'
import { Talk } from '../Talk'
import { Btn, Failed, Menu, menuFrom, Skeleton, Text, type MenuAt } from '../ui'
import { agoWords } from '../when'
import { eventWords } from '../words'
import { DatesPop } from './DatesPop'
import { edit, finish, remove, setDates } from './projectActions'
import { ProjectCards } from './ProjectCards'
import { ProjectFacts } from './ProjectFacts'
import { colorOf, dayText, standing, StatePill, type Standing } from './state'

export function ProjectPage({ projectId, view, onBack, onOpenCard, onNewCard, onSeeBoard }: ProjectPageProps): ReactNode {
  const { project: seen, failed, retry } = useProject(projectId)
  const now = useNow()
  const who = useWho({ ...view.names, ...seen?.names })
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [more, setMore] = useState(false)
  // The board already knows most of it: that shows at once, and the rest comes in its place.
  const p = view.projects.find((x) => x.id === projectId) ?? (seen ? { ...seen.project, sum: seen.sum } : undefined)
  const edits = canEdit(view.role)
  const back = <button type="button" className="fl-pj-back" onClick={onBack}><Icon name="chevronBack" size={15} />{L('ui.flow.board.roadmap')}</button>
  if (!p) return <div className="fl-pj">{back}{failed ? <Failed what={L('ui.flow.project.couldntOpen')} retry={retry} /> : <Skeleton lines={6} />}</div>
  const s = standing(p, view.projects, now)
  const long = seen?.project
  const lastEdit = seen?.events.find((e) => e.what === 'project_edited')
  const by = lastEdit && !who(lastEdit.by).me ? who(lastEdit.by).name : undefined
  const words = (key: 'why' | 'doneWhen' | 'outOfScope', label: string, placeholder: string): ReactNode =>
    (long ? edits || long[key] : edits && !failed) && (
      <section className="fl-pj-word">
        <h2>{label}</h2>
        {long ? <Text multi keep={`project:${p.id}:${key}`} value={long[key] ?? ''} label={label} placeholder={placeholder} max={MAX_CARD_TEXT} readOnly={!edits} by={by} onSave={(v, base) => edit(view, p, { [key]: v || null }, { [key]: base })} /> : <Skeleton lines={1} />}
      </section>
    )
  const oneLine = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    ;(e.target as HTMLElement).blur()
  }
  const items = (): MenuAt['items'] => [
    { key: 'board', label: L('ui.flow.project.seeBoard'), run: () => onSeeBoard(p.id) },
    ...(windowless() ? [{ key: 'link', label: L('ui.flow.common.copyLink'), run: () => copyLink(viewToHash(boardAt({ board: view.board.id, epic: p.id }), true)) }] : []),
    ...(edits ? ['line' as const, { key: 'finish', label: p.doneAt ? L('ui.flow.project.reopen') : L('ui.flow.project.finish'), run: () => void finish(view, p, !p.doneAt) }] : []),
    ...(view.role === 'admin' ? [{ key: 'delete', label: L('ui.flow.project.delete'), danger: true, run: () => void remove(view, p) }] : [])
  ]
  return (
    <div className="fl-pj" style={{ ['--c' as string]: colorOf(view, p) }}>
      <div className="fl-pj-in">
        <header className="fl-pj-head">
          {back}
          <div onKeyDownCapture={oneLine}>
            {edits ? <h1><span className="sr-only">{p.name}</span><Text multi required keep={`project:${p.id}:name`} value={p.name} label={L('ui.flow.project.name')} max={MAX_CARD_TITLE} by={by} onSave={(name) => edit(view, p, { name: name.replace(/\s+/g, ' ') })} /></h1> : <h1>{p.name}</h1>}
            <StatePill s={s} />
            <Btn kind="quiet" menu open={!!menu} icon={<FlIcon name="dots" size={20} />} label={L('ui.flow.project.more', { name: p.name })} run={(el) => setMenu(menuFrom(el, p.name, items()))} />
          </div>
        </header>
        <Story view={view} p={p} s={s} now={now} edits={edits} />
        <div className="fl-pj-cols">
          <div className="fl-pj-main">
            <div className="fl-pj-words">
              {words('why', L('ui.flow.project.why'), L('ui.flow.project.whyHint'))}
              {words('doneWhen', L('ui.flow.project.doneWhen'), L('ui.flow.project.doneWhenHint'))}
              {(more || long?.outOfScope) && words('outOfScope', L('ui.flow.project.out'), L('ui.flow.project.outHint'))}
              {edits && long && !more && !long.outOfScope && <button type="button" className="fl-link" onClick={() => setMore(true)}>{L('ui.flow.project.addOut')}</button>}
            </div>
            {failed && !seen ? <Failed what={L('ui.flow.project.couldntOpen')} retry={retry} /> : <ProjectCards view={view} p={p} tiles={seen?.tiles} more={seen?.more} who={who} edits={edits} onOpen={onOpenCard} onNew={() => onNewCard(p.id)} />}
          </div>
          <ProjectFacts view={view} p={p} who={who} now={now} edits={edits} />
          {seen && (
            <div className="fl-pj-rest">
              <section aria-labelledby="fl-pj-news">
                <h2 id="fl-pj-news">{L('ui.flow.project.news')}</h2>
                <Talk at={{ projectId: p.id }} rows={seen.talk} names={seen.names} readOnly={!edits} label={L('ui.flow.project.news')} placeholder={L('ui.flow.project.newsHint')} />
              </section>
              {(edits || seen.docs.length > 0) && (
                <section aria-labelledby="fl-pj-docs">
                  <h2 id="fl-pj-docs">{L('ui.flow.new.documents')}</h2>
                  <Docs at={{ projectId: p.id }} docs={seen.docs} names={seen.names} readOnly={!edits} />
                </section>
              )}
              <Past events={seen.events} view={view} who={who} now={now} />
            </div>
          )}
        </div>
      </div>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

// What is done against the time that went by, and the reasons in words: the first one is the one that matters.
function Story({ view, p, s, now, edits }: { view: FlowBoardView; p: FlowProjectRow; s: Standing; now: number; edits: boolean }): ReactNode {
  const [dates, setDatesFrom] = useState<Element | null>(null)
  const { sum } = p
  const ready = !p.doneAt && sum.cards > 0 && !sum.open
  const has = !!p.start && !!p.end
  const [first, ...others] = ready ? [L('ui.flow.project.allDone')] : s.story.slice(s.told ? 1 : 0) // the pill beside the name said it
  const at = { ['--done' as string]: `${p.doneAt ? 100 : s.done}%`, ['--time' as string]: `${s.time}%` } as CSSProperties
  return (
    <section className={`fl-pj-story is-${ready ? 'ok' : s.tone}`} aria-label={L('ui.flow.project.how')}>
      {first && <div className="fl-pj-says">
        <p><b>{first}</b> {others.join(' ')}</p>
        {edits && ready && <Btn kind="main" icon={<FlIcon name="check" size={16} />} run={() => finish(view, p, true)}>{L('ui.flow.project.finish')}</Btn>}
        {edits && !ready && s.key === 'no_dates' && <Btn kind="main" icon={<Icon name="calendar" size={15} />} run={(el) => setDatesFrom(el)}>{L('ui.flow.project.pickDates')}</Btn>}
      </div>}
      {(has || sum.cards > 0) && (
        <div className="fl-pj-way" style={at}>
          {has && <span>{dayText(p.start!, now)}</span>}
          <div className={p.doneAt ? 'is-done' : undefined} role="img" aria-label={has && !p.doneAt ? L('ui.flow.road.behind', { done: s.done, time: s.time }) : L('ui.flow.board.percent', { n: s.done })}>
            {has && !p.doneAt && <i className="is-time" />}
            <i className="is-made" />
            {has && !p.doneAt && s.time > 0 && s.time < 100 && <u><small>{L('ui.flow.when.today')}</small></u>}
          </div>
          {has && <span>{dayText(p.end!, now)}</span>}
        </div>
      )}
      {sum.cards > 0 && (
        <p className="fl-pj-sums" aria-hidden="true">
          {!p.doneAt && <span><i className="is-made" />{L('ui.flow.board.percent', { n: s.done })}</span>}
          {has && !p.doneAt && s.time > 0 && <span><i className="is-time" />{L('ui.flow.project.ofTime', { n: s.time })}</span>}
          <span>{L('ui.flow.project.cardsDone', { done: sum.cards - sum.open, total: sum.cards })}</span>
        </p>
      )}
      {dates && <DatesPop from={dates} title={L('ui.flow.road.dates')} start={p.start} end={p.end} onPick={(d) => void setDates(view, p, d)} onClose={() => setDatesFrom(null)} />}
    </section>
  )
}

const SHOWN = 12
// What happened, newest first, folded until someone wants it. The same words by the same one, in a row, are said once.
function Past({ events, view, who, now }: { events: FlowEvent[]; view: FlowBoardView; who: (id: string) => Who; now: number }): ReactNode {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  if (!events.length) return null
  const rows = (open ? events : []).flatMap((e) => {
    const words = eventWords(e, { view, who })
    return words ? [{ e, words }] : []
  }).filter((x, i, list) => i === 0 || list[i - 1]!.words !== x.words || list[i - 1]!.e.by !== x.e.by)
  const list = all ? rows : rows.slice(0, SHOWN)
  return (
    <section className="fl-pj-past">
      <h2><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><span className={`fl-fold ${open ? 'is-open' : ''}`}><Icon name="chevron" size={15} /></span>{L('ui.flow.card.history')}</button></h2>
      {open && <ol>{list.map(({ e, words }) => <li key={e.id}><Face who={who(e.by)} size={20} /><p><b>{who(e.by).name}</b> {words}</p><small>{agoWords(e.at, now)}</small></li>)}</ol>}
      {rows.length > list.length && <button type="button" className="fl-link" onClick={() => setAll(true)}>{L('ui.flow.talk.earlier', { n: rows.length - list.length })}</button>}
    </section>
  )
}
