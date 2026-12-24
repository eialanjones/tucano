// The new card's subtasks: who does each, when it starts (right away, or after one above) and their order, changed by
// dragging the number, by the arrows on it or from the "when" menu.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TASKS } from '../../../../shared/cards'
import { MAX_TASK_TITLE } from '../../../../shared/types'
import { useStore } from '../../store'
import { filled, moveRow, newRow, removeRow, type Row } from './newCardModel'
import { CqIcon, Face, fit, Menu, menuFrom, type MenuAt, type MenuItem } from './ui'
import type { CardsData } from './useCards'

export function Steps({ data, rows, flashed, onRows }: { data: CardsData; rows: Row[]; flashed: number[]; onRows: (rows: Row[]) => void }): ReactNode {
  const people = useStore((s) => s.people)
  const you = useStore((s) => s.you)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [drag, setDrag] = useState<{ key: number; to: number } | null>(null)
  const [moved, setMoved] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const focus = useRef<{ key: number; on: 'textarea' | '.cq-nc-grip' } | null>(null)
  // With nothing yet, one blank row to write on; it exists only here until something is written.
  const [blank] = useState(() => newRow())
  const shown = rows.length ? rows : [blank]

  useEffect(() => {
    list.current?.querySelectorAll('textarea').forEach((t) => fit(t))
    if (!focus.current) return
    list.current?.querySelector<HTMLElement>(`[data-row='${focus.current.key}'] ${focus.current.on}`)?.focus()
    focus.current = null
  })
  const change = (key: number, c: Partial<Row>): void => onRows(shown.map((r) => (r.key === key ? { ...r, ...c } : r)))
  const addAfter = (i: number): void => {
    if (shown.length >= MAX_CARD_TASKS) return
    const above = shown[i]
    const r = newRow({ title: '', ...(above?.agentId ? { agentId: above.agentId } : {}), ...(above ? { after: above.key } : {}) })
    focus.current = { key: r.key, on: 'textarea' }
    onRows([...shown.slice(0, i + 1), r, ...shown.slice(i + 1)])
  }
  const remove = (i: number): void => {
    if (shown.length === 1) return change(shown[0]!.key, { title: '' })
    focus.current = { key: shown[i ? i - 1 : 1]!.key, on: 'textarea' }
    onRows(removeRow(shown, shown[i]!.key))
  }
  const move = (key: number, to: number): void => {
    const next = moveRow(shown, key, to)
    if (next === shown) return
    focus.current = { key, on: '.cq-nc-grip' }
    setMoved(L('ui.newCard.movedTo', { n: to + 1 }))
    onRows(next)
  }
  const who = (el: Element, r: Row): void => {
    const set = (c: { agentId?: string; personId?: string }): void => {
      const { agentId: _a, personId: _p, ...rest } = r
      onRows(shown.map((x) => (x.key === r.key ? { ...rest, ...c } : x)))
    }
    setMenu(
      menuFrom(el, L('ui.cards.whoDoesIt'), [
        ...data.team.map((a) => ({ key: a.id, label: a.name, ...(a.role ? { note: a.role } : {}), icon: <Face id={a.id} data={data} />, checked: r.agentId === a.id, run: () => set({ agentId: a.id }) })),
        ...people.map((p) => ({ key: p.id, label: p.id === you ? L('ui.cards.you') : data.name(p.id), icon: <Face id={p.id} data={data} />, checked: r.personId === p.id, run: () => set({ personId: p.id }) })),
        { key: 'none', label: L('ui.cards.chooseLater'), checked: !r.agentId && !r.personId, run: () => set({}) }
      ])
    )
  }
  const when = (el: Element, r: Row, i: number): void => {
    const set = (after: number | undefined): void => {
      const { after: _was, ...rest } = r
      onRows(shown.map((x) => (x.key === r.key ? (after === undefined ? rest : { ...rest, after }) : x)))
    }
    const items: MenuItem[] = [
      { key: 'now', label: L('ui.newCard.startsNow'), checked: r.after === undefined, run: () => set(undefined) },
      ...shown.slice(0, i).map((x, j) => ({ key: String(x.key), label: L('ui.newCard.afterN', { n: j + 1 }), ...(x.title.trim() ? { note: x.title.trim() } : {}), checked: r.after === x.key, run: () => set(x.key) })),
      ...(i > 0 ? [{ key: 'up', label: L('ui.newCard.moveUp'), icon: <CqIcon name="up" />, run: () => move(r.key, i - 1) }] : []),
      ...(i < shown.length - 1 ? [{ key: 'down', label: L('ui.newCard.moveDown'), icon: <CqIcon name="down" />, run: () => move(r.key, i + 1) }] : [])
    ]
    setMenu(menuFrom(el, L('ui.newCard.whenN', { n: i + 1 }), items))
  }
  // The place the pointer is over, counted without the row being carried.
  const dragTo = (e: ReactPointerEvent, key: number): void => {
    const others = [...(list.current?.children ?? [])].filter((li) => (li as HTMLElement).dataset.row !== String(key))
    const at = others.findIndex((li) => e.clientY < li.getBoundingClientRect().top + (li as HTMLElement).offsetHeight / 2)
    setDrag({ key, to: at < 0 ? others.length : at })
  }
  const grip = (e: KeyboardEvent, r: Row, i: number): void => {
    if (e.key === 'Escape' && drag) return void (e.preventDefault(), setDrag(null))
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    move(r.key, i + (e.key === 'ArrowUp' ? -1 : 1))
  }
  const others = drag ? shown.filter((r) => r.key !== drag.key) : []
  const before = drag ? others[drag.to]?.key : undefined
  const atEnd = drag && before === undefined ? others.at(-1)?.key : undefined

  return (
    <>
      <h3>{L('ui.cards.subtasks')}<small>{filled(rows).length || ''}</small></h3>
      <ol className="cq-list" ref={list}>
        {shown.map((r, i) => {
          const at = shown.findIndex((x) => x.key === r.after)
          const starts = at >= 0 && at < i ? L('ui.newCard.afterN', { n: at + 1 }) : L('ui.newCard.startsNow')
          return (
            <li key={r.key} data-row={r.key} className={`${flashed.includes(r.key) ? 'is-new' : ''} ${drag?.key === r.key ? 'is-carried' : ''} ${before === r.key ? 'is-drop-before' : ''} ${atEnd === r.key ? 'is-drop-after' : ''}`}>
              <button
                type="button"
                className="cq-nc-grip"
                aria-label={L('ui.newCard.moveN', { n: i + 1 })}
                title={L('ui.newCard.dragToOrder')}
                disabled={shown.length < 2}
                onPointerDown={(e) => e.button === 0 && (e.preventDefault(), e.currentTarget.setPointerCapture(e.pointerId), e.currentTarget.focus(), setDrag({ key: r.key, to: i }))}
                onPointerMove={(e) => drag?.key === r.key && dragTo(e, r.key)}
                onPointerUp={() => (drag && move(drag.key, drag.to), setDrag(null))}
                onPointerCancel={() => setDrag(null)}
                onKeyDown={(e) => grip(e, r, i)}
                {...(drag ? { 'data-own-esc': true } : {})}
              >
                {i + 1}
              </button>
              <textarea rows={1} value={r.title} maxLength={MAX_TASK_TITLE} data-field={`row:${r.key}`} aria-label={L('ui.newCard.subtaskN', { n: i + 1 })} placeholder={L('ui.newCard.subtaskHint')} onChange={(e) => change(r.key, { title: e.target.value.replace(/\n/g, ' ') })} onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return
                if (e.key === 'Enter') (e.preventDefault(), addAfter(i))
                else if (e.key === 'Backspace' && !r.title && shown.length > 1) (e.preventDefault(), remove(i))
              }} />
              <button type="button" className="cq-nc-when" aria-haspopup="menu" aria-label={L('ui.newCard.whenIsN', { n: i + 1, when: starts })} onClick={(e) => when(e.currentTarget, r, i)}>{starts}</button>
              <button type="button" className={`cq-chip ${r.agentId || r.personId ? '' : 'is-none'}`} aria-haspopup="menu" onClick={(e) => who(e.currentTarget, r)}>
                <Face id={r.agentId ?? r.personId} data={data} size={20} />
                <span>{r.personId === you ? L('ui.cards.you') : r.agentId || r.personId ? data.first((r.agentId ?? r.personId)!) : L('ui.newCard.who')}</span>
              </button>
              <button type="button" className="cq-icon" aria-label={L('ui.newCard.removeN', { n: i + 1 })} onClick={() => remove(i)}><CqIcon name="x" size={15} /></button>
            </li>
          )
        })}
      </ol>
      <button type="button" className="cq-fold cq-nc-add" disabled={shown.length >= MAX_CARD_TASKS} onClick={() => addAfter(shown.length - 1)}><CqIcon name="plus" />{L('ui.newCard.addSubtask')}</button>
      <p className="sr-only" role="status">{moved}</p>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </>
  )
}
