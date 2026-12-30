// On a phone one stage fills the screen: their names on top say where it is and lead to the others.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowStage } from '../../../../../shared/flow/types'
import type { FlowTile } from '../../../../../shared/flow/view'
import { StageMark } from '../symbols'
import { smooth } from './motion'

// A stage the filters leave without cards is dimmed: the others are where to look.
export function StageTabs({ box, stages, counts, shown }: { box: RefObject<HTMLElement | null>; stages: FlowStage[]; counts: Map<string, FlowTile[]>; shown: Map<string, FlowTile[]> }): ReactNode {
  const [here, setHere] = useState(stages[0]?.id)
  const row = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    let frame = 0
    const look = (): void => {
      frame = 0
      const mid = el.getBoundingClientRect().left + el.clientWidth / 2
      const all = [...el.querySelectorAll<HTMLElement>('[data-stage]')]
      const near = all.map((n) => ({ n, d: Math.abs(n.getBoundingClientRect().left + n.offsetWidth / 2 - mid) })).sort((a, b) => a.d - b.d)[0]
      if (near) setHere(near.n.dataset.stage)
    }
    const later = (): void => void (frame ||= requestAnimationFrame(look))
    look()
    el.addEventListener('scroll', later, { passive: true })
    return () => (cancelAnimationFrame(frame), el.removeEventListener('scroll', later))
  }, [box, stages.length])
  // Moved by hand: scrollIntoView here would stop the stages in the middle of their own scroll.
  useEffect(() => {
    const [r, b] = [row.current, row.current?.querySelector<HTMLElement>('[aria-current]')]
    if (r && b) r.scrollTo({ left: b.offsetLeft - (r.clientWidth - b.offsetWidth) / 2, behavior: smooth() })
  }, [here])
  const go = (id: string): void => box.current?.querySelector(`[data-stage="${CSS.escape(id)}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: smooth() })
  return (
    <nav className="fl-stabs" ref={row} aria-label={L('ui.flow.board.stages')}>
      {stages.map((s, i) => (
        <button key={s.id} type="button" className={counts.get(s.id)?.length && !shown.get(s.id)?.length ? 'is-out' : ''} aria-current={s.id === here ? 'true' : undefined} style={{ ['--c' as string]: s.color }} onClick={() => go(s.id)}>
          <StageMark index={i} of={stages.length} done={s.done} color={s.color} />
          {s.name}
          <small>{counts.get(s.id)?.length ?? 0}</small>
        </button>
      ))}
    </nav>
  )
}
