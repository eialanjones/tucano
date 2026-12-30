// The subtasks of a card being made: a line each. Enter opens the next, several lines pasted become several.
import { useEffect, useRef, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../../shared/cards'
import { FlIcon } from '../symbols'

// A list copied from somewhere else brings its marks along.
const plain = (s: string): string => s.replace(/^\s*(?:[-*•–]\s*(?:\[[ xX]?\]\s*)?|\d+[.)]\s+)/, '').trim()

export function NewSteps({ steps, onSteps }: { steps: string[]; onSteps: (s: string[]) => void }): ReactNode {
  const box = useRef<HTMLUListElement>(null)
  const to = useRef<number | null>(0) // the line that gets the focus once it is there
  const rows = steps.length ? steps : ['']
  useEffect(() => {
    if (to.current === null) return
    const el = box.current?.querySelectorAll('input')[to.current]
    to.current = null
    el?.focus()
  })
  const put = (i: number, words: string[], focus: number): void => {
    to.current = focus
    onSteps([...rows.slice(0, i), ...words, ...rows.slice(i + 1)])
  }
  return (
    <ul className="fl-new-steps" ref={box}>
      {rows.map((s, i) => (
        <li key={i}>
          <i aria-hidden="true" />
          <input value={s} maxLength={MAX_CARD_TITLE} placeholder={i ? L('ui.flow.new.nextStep') : L('ui.flow.new.firstStep')} aria-label={L('ui.flow.new.stepN', { n: i + 1 })} onChange={(e) => onSteps(rows.map((x, k) => (k === i ? e.target.value : x)))}
            onKeyDown={(e) => {
              if (e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
              if (e.key === 'Enter') (e.preventDefault(), s.trim() && put(i, [s, ''], i + 1))
              else if (e.key === 'Backspace' && !s && rows.length > 1) (e.preventDefault(), put(i, [], Math.max(0, i - 1)))
              else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (e.preventDefault(), box.current?.querySelectorAll('input')[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus())
            }}
            onPaste={(e) => {
              const lines = e.clipboardData.getData('text').split(/\r?\n/).map(plain).filter(Boolean)
              if (lines.length < 2) return
              e.preventDefault()
              const [head = '', ...rest] = lines
              put(i, [(s + head).slice(0, MAX_CARD_TITLE), ...rest.map((x) => x.slice(0, MAX_CARD_TITLE))], i + rest.length)
            }} />
          {(rows.length > 1 || s) && <button type="button" aria-label={L('ui.flow.new.removeStep', { n: i + 1 })} onClick={() => put(i, [], Math.max(0, i - 1))}><FlIcon name="x" size={14} /></button>}
        </li>
      ))}
    </ul>
  )
}
