// The card's subtasks: what is left in order, what is done folded away once it is much, and a field that adds another.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../../shared/cards'
import { FlIcon } from '../symbols'
import { announce, Bar } from '../ui'
import { Part, useDraft } from './bits'
import type { Loaded } from './cx'
import { StepRow } from './StepRow'
import { isNew, step } from './stepActions'
import { useStepDrag } from './useStepDrag'

const MANY_DONE = 5

export function Steps({ x, stepId }: { x: Loaded; stepId?: string }): ReactNode {
  const { card, t } = x
  const all = card.steps
  const done = all.filter((s) => s.doneAt).length
  const asked = all.find((s) => s.id === stepId)
  // Much of it done, what is left comes first. Nothing left, or asked for one of them, there is nothing to put away for.
  const [hidden, setHidden] = useState(() => done >= MANY_DONE && done < all.length && !asked?.doneAt)
  const [open, setOpen] = useState<string | null>(asked ? asked.id : null)
  const [adding, setAdding] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  const shown = hidden ? all.filter((s) => !s.doneAt) : all
  const sorts = x.edits && shown.length > 1

  useEffect(() => {
    if (asked) list.current?.querySelector(`[data-step="${CSS.escape(asked.id)}"]`)?.scrollIntoView({ block: 'center' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // `to`: its place among the ones in sight. The hidden ones stay where they are.
  const place = (id: string, to: number): void => {
    if (all.some((s) => isNew(s.id))) return // one of them has no id yet to be put in order by
    const seen = shown.filter((s) => s.id !== id)
    const [before, after] = [seen[to - 1]?.id, seen[to]?.id]
    const ids = all.map((s) => s.id).filter((y) => y !== id)
    ids.splice(before ? ids.indexOf(before) + 1 : after ? ids.indexOf(after) : ids.length, 0, id)
    void step.order(t, ids)
    announce(L('ui.flow.step.placed', { title: all.find((s) => s.id === id)?.title ?? '', i: to + 1, n: shown.length }))
  }
  const { dragging, grab } = useStepDrag(list, place)
  const keys = (e: KeyboardEvent, id: string): void => {
    if (!sorts || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const to = shown.findIndex((s) => s.id === id) + (e.key === 'ArrowUp' ? -1 : 1)
    if (to >= 0 && to < shown.length) place(id, to)
  }

  const empty = !all.length && !adding
  if (empty && !x.edits) return null
  return (
    <Part title={L('ui.flow.step.steps')} empty={empty} count={all.length > 0 && <span className="fl-cx-count"><Bar done={done} total={all.length} />{L('ui.flow.step.count', { done, total: all.length })}</span>}
      side={done >= MANY_DONE && <button type="button" className="fl-link" aria-expanded={!hidden} onClick={() => setHidden(!hidden)}>{hidden ? L('ui.flow.step.showDone', { n: done }) : L('ui.flow.step.hideDone', { n: done })}</button>}>
      {shown.length > 0 && (
        <ul ref={list} className={`fl-cx-steps ${dragging ? 'is-sorting' : ''}`} data-own-esc={dragging ? true : undefined}>
          {shown.map((s) => (
            <li key={s.id} data-step={s.id} className={`fl-cx-step ${s.doneAt ? 'is-done' : ''} ${open === s.id ? 'is-open' : ''} ${dragging === s.id ? 'is-dragging' : ''}`} onKeyDown={(e) => keys(e, s.id)}>
              {sorts && !isNew(s.id) && <span className="fl-cx-grab" aria-hidden="true" onPointerDown={(e) => (flushSync(() => setOpen(null)), grab(e, s.id))}><svg viewBox="0 0 10 16" width="10" height="16"><path d="M2 3h.01M8 3h.01M2 8h.01M8 8h.01M2 13h.01M8 13h.01" /></svg></span>}
              <StepRow s={s} x={x} open={open === s.id} onOpen={(on) => setOpen(on ? s.id : null)} />
            </li>
          ))}
        </ul>
      )}
      {x.edits && (empty ? <button type="button" className="fl-cx-add" onClick={() => setAdding(true)}><FlIcon name="plus" size={16} />{L('ui.flow.step.add')}</button> : <Add x={x} focus={adding} onLeave={() => setAdding(false)} />)}
      {x.settled && !card.away && all.some((s) => s.doneAt) && x.edits && <p className="fl-hint fl-cx-foot">{L('ui.flow.step.settled')}</p>}
    </Part>
  )
}

// Enter adds and stays for the next one; several pasted lines are several subtasks.
function Add({ x, focus, onLeave }: { x: Loaded; focus: boolean; onLeave: () => void }): ReactNode {
  const [text, setText] = useDraft(`step:${x.t.id}`)
  const now = useRef(text)
  now.current = text
  const add = async (lines: string[]): Promise<void> => {
    const titles = lines.map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ x]?\])\s+/i, '').trim().slice(0, MAX_CARD_TITLE)).filter(Boolean)
    if (!titles.length) return
    setText('')
    if (!(await step.add(x.t, titles))) setText([titles.join(' '), now.current].filter(Boolean).join(' ')) // it didn't go: the words come back
  }
  return (
    <label className="fl-cx-new">
      <FlIcon name="plus" size={16} />
      <input autoFocus={focus} type="text" autoComplete="off" value={text} maxLength={MAX_CARD_TITLE} placeholder={focus ? L('ui.flow.step.first') : L('ui.flow.step.add')} aria-label={L('ui.flow.step.add')} onChange={(e) => setText(e.target.value)}
        onBlur={() => (text.trim() ? void add([text]) : onLeave())}
        onPaste={(e) => {
          const lines = e.clipboardData.getData('text').split(/\r?\n/).filter((l) => l.trim())
          if (lines.length > 1) (e.preventDefault(), void add([text + lines[0], ...lines.slice(1)]))
        }}
        onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), void add([text]))} />
    </label>
  )
}
