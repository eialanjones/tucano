// Personalizar: the board's rules beside the board itself, which goes on living. It opens on a short list (the stages,
// then the rest of the board, each saying what it is now) and one thing is worked on at a time.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { isPaused } from '../../../../../shared/flow/rules'
import { useNow } from '../../../store/flow'
import { Icon } from '../../ui'
import type { RulesPanelProps } from '../props'
import { FlIcon, StageMark } from '../symbols'
import { announce, Btn, Skeleton } from '../ui'
import { CategoriesTab } from './CategoriesTab'
import { FieldsTab } from './FieldsTab'
import { GuideTab } from './GuideTab'
import { AddNamed, Group } from './parts'
import { RulesCtx, SavedSign, useRules, useSaver } from './saver'
import { addStage, cardsIn, order, step, takeToName } from './stageOps'
import { StagePanel } from './StagePanel'
import { teamWords, TeamTab } from './TeamTab'
import { TypesTab } from './TypesTab'
import { useRowDrag } from './useRowDrag'

type Part = 'types' | 'fields' | 'categories' | 'team' | 'guide'
const ICONS = { types: 'spark', fields: 'lines', categories: 'layers', team: 'users', guide: 'book' } as const

export function RulesPanel({ view, stageId, onStage, onClose }: RulesPanelProps): ReactNode {
  const saver = useSaver(view)
  const [part, setPart] = useState<Part>()
  const [fresh, setFresh] = useState<string>()
  const box = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const from = useRef<string | undefined>(undefined) // the line that was pressed: the focus goes back to it
  const { stages } = view.board
  const stage = stages.find((s) => s.id === stageId)
  const names: Record<Part, string> = { types: L('ui.flow.rules.types'), fields: L('ui.flow.rules.fields'), categories: L('ui.flow.rules.categories'), team: L('ui.flow.rules.team'), guide: L('ui.flow.rules.guide') }

  // Made from a menu of the board: this opens on it, its name ready to be written. Looked at on every drawing, for the
  // board always comes again with the new stage.
  useEffect(() => {
    const id = takeToName()
    if (id) (setFresh(id), onStage(id))
  })
  // A stage just made may not be on the board yet. One that was here and is gone was taken away by someone.
  const had = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (stage) had.current = stage.id
    else if (stageId && had.current === stageId) onStage(undefined)
  }, [stage, stageId, onStage])
  useEffect(() => {
    if (!stageId) return
    from.current = `s:${stageId}`
    setPart(undefined)
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    document.querySelector(`.fl-stages [data-stage="${CSS.escape(stageId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: calm ? 'auto' : 'smooth' })
  }, [stageId])

  const where = stageId ?? part ?? ''
  useLayoutEffect(() => {
    if (box.current) box.current.querySelector('[data-scroll]')!.scrollTop = 0
    const line = !where && from.current ? box.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(from.current)}"]`) : undefined
    if (line) line.scrollIntoView({ block: 'nearest' })
    if (stageId && stageId === fresh) return
    ;(line ?? heading.current)?.focus({ preventScroll: true })
  }, [where]) // eslint-disable-line react-hooks/exhaustive-deps

  // No longer this person's to change, taken away meanwhile or given up here.
  const mine = !!view.board.access
  useEffect(() => {
    if (!mine) onClose()
  }, [mine]) // eslint-disable-line react-hooks/exhaustive-deps

  const back = (): void => (stageId ? onStage(undefined) : setPart(undefined))
  const open = (p: Part): void => {
    from.current = p
    setPart(p)
    onStage(undefined)
  }
  // Out of what is open first, then out of here (the page does that).
  const keys = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    const field = (e.target as Element).closest<HTMLElement>('input, textarea')
    if (field) (e.preventDefault(), e.stopPropagation(), field.blur(), heading.current?.focus({ preventScroll: true }))
    else if (part) (e.preventDefault(), e.stopPropagation(), back())
  }
  if (!mine) return null
  const title = stageId ? (stage?.name ?? L('ui.flow.board.newStage')) : part ? names[part] : L('ui.flow.board.customize')
  return (
    <RulesCtx value={saver}>
      <div className="fl-rules-shade" onClick={onClose} aria-hidden="true" />
      <aside className="fl-panel fl-rules" ref={box} aria-label={L('ui.flow.board.customize')} onKeyDown={keys}>
        <header>
          {where && <Btn kind="quiet" small icon={<Icon name="back" size={18} />} label={L('ui.flow.rules.back')} run={back} />}
          <h2 ref={heading} tabIndex={-1}>{title}</h2>
          <SavedSign sign={saver.sign} />
          <Btn kind="quiet" small icon={<FlIcon name="x" size={17} />} label={L('ui.flow.rules.close')} run={onClose} />
        </header>
        <div className="fl-rules-in" data-scroll key={where}>
          {stageId ? stage ? <StagePanel stage={stage} fresh={fresh === stage.id} onGone={() => onStage(undefined)} onFields={() => open('fields')} /> : <Skeleton lines={5} />
            : part === 'types' ? <TypesTab />
            : part === 'fields' ? <FieldsTab />
            : part === 'categories' ? <CategoriesTab />
            : part === 'team' ? <TeamTab />
            : part === 'guide' ? <GuideTab onStage={onStage} />
            : <Home names={names} onStage={onStage} onPart={open} />}
        </div>
      </aside>
    </RulesCtx>
  )
}

function Home({ names, onStage, onPart }: { names: Record<Part, string>; onStage: (id: string) => void; onPart: (p: Part) => void }): ReactNode {
  const { view, save } = useRules()
  const now = useNow()
  const { board } = view
  const list = useRef<HTMLUListElement>(null)
  const say = (id: string, to: number): void => announce(L('ui.flow.rules.stageMoved', { name: board.stages.find((s) => s.id === id)?.name ?? '', i: to + 1, n: board.stages.length }))
  const { dragging, grab } = useRowDrag(list, (id, to) => {
    const ids = board.stages.filter((s) => !s.done).map((s) => s.id)
    ids.splice(to, 0, ...ids.splice(ids.indexOf(id), 1))
    void order(save, [...ids, ...board.stages.filter((s) => s.done).map((s) => s.id)])
    say(id, to)
  })
  const some = (all: { name: string }[], none: string): string => (all.length ? all.map((x) => x.name).join(', ') : none)
  const says: Record<Part, string> = {
    types: some(board.types, L('ui.flow.rules.typesNone')),
    fields: some(board.fields, L('ui.flow.rules.fieldsNone')),
    categories: some(board.categories, L('ui.flow.rules.categoriesNone')),
    team: teamWords(board.access!),
    guide: board.guide.trim().split('\n')[0] || L('ui.flow.rules.guideNone')
  }
  return (
    <>
      <Group title={L('ui.flow.board.stages')}>
        <ul className={`fl-r-list ${dragging ? 'is-dragging' : ''}`} ref={list}>
          {board.stages.map((s, i) => (
            <li key={s.id} {...(s.done ? {} : { 'data-drag': s.id })} className={dragging === s.id ? 'is-held' : undefined}>
              {s.done ? <span className="fl-r-grip" title={L('ui.flow.rules.endIsLast')}><FlIcon name="shut" size={14} /></span> : <span className="fl-r-grip" aria-hidden="true" title={L('ui.flow.rules.dragHint')} onPointerDown={(e) => grab(e, s.id)}><svg width="10" height="16" viewBox="0 0 10 16"><path d="M2 3h.01M8 3h.01M2 8h.01M8 8h.01M2 13h.01M8 13h.01" /></svg></span>}
              <button type="button" className="fl-r-row" data-line={`s:${s.id}`} aria-describedby={s.done ? undefined : 'fl-r-order'} onClick={() => onStage(s.id)} onKeyDown={(e) => {
                if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || s.done) return
                e.preventDefault()
                const way = e.key === 'ArrowUp' ? -1 : 1
                const el = e.currentTarget
                if (step(view, save, s.id, way)) (say(s.id, i + way), requestAnimationFrame(() => el.isConnected && el.focus({ preventScroll: true })))
              }}>
                <StageMark index={i} of={board.stages.length} done={s.done} paused={isPaused(s, now)} color={s.color} />
                <b>{s.name}</b>
                {isPaused(s, now) ? <small className="is-warn">{L('ui.flow.common.stagePaused')}</small> : <small>{cardsIn(view, s.id)}</small>}
                <Icon name="chevron" size={15} />
              </button>
            </li>
          ))}
        </ul>
        <p className="sr-only" id="fl-r-order">{L('ui.flow.rules.orderKeys')}</p>
        <AddNamed k="newStage" label={L('ui.flow.board.newStage')} placeholder={L('ui.flow.board.stageName')} onAdd={async (name) => {
          const out = await addStage(view, save, name)
          if (out?.id) onStage(out.id)
          return out
        }} />
      </Group>
      <Group title={L('ui.flow.rules.wholeBoard')}>
        <ul className="fl-r-parts">
          {(Object.keys(names) as Part[]).map((p) => (
            <li key={p}>
              <button type="button" className="fl-r-row is-tall" data-line={p} onClick={() => onPart(p)}>
                <span className="fl-r-ic"><Icon name={ICONS[p]} size={17} /></span>
                <span><b>{names[p]}</b><small>{says[p]}</small></span>
                <Icon name="chevron" size={15} />
              </button>
            </li>
          ))}
        </ul>
      </Group>
    </>
  )
}
