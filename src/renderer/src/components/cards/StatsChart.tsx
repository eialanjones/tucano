// One indicator day by day: bars for counts, a line for the rest, the goal dashed across. Drawn at the real width
// so the text never shrinks; every day can be reached by pointer, finger and keyboard.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { niceTop, type Kpi } from './stats'

export interface Point {
  label: string // the day, as written under it
  value: number | null
}

const H = 250
const [LEFT, RIGHT, TOP, BOTTOM] = [48, 14, 26, 28]

export function StatsChart({ k, name, points, goal, fmt, tick, tipDay }: { k: Kpi; name: string; points: Point[]; goal: number | undefined; fmt: (v: number) => string; tick: (v: number) => string; tipDay: (i: number) => string }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  const [at, setAt] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const fit = (): void => setWidth(Math.max(280, Math.round(el.clientWidth)))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]))
  const top = k.max ?? niceTop(Math.max(...values, goal ?? 0, 1))
  const inW = width - LEFT - RIGHT
  const inH = H - TOP - BOTTOM
  const step = inW / Math.max(1, points.length)
  const x = (i: number): number => LEFT + step * (i + 0.5)
  const y = (v: number): number => TOP + inH * (1 - Math.min(v, top) / top)
  const every = Math.max(1, Math.ceil(56 / step))
  const bar = Math.min(24, step - 2 > 24 ? step * 0.5 : Math.max(3, step - 3))
  // A line breaks where a day has no data.
  const runs = points.reduce<[number, number][][]>((all, p, i) => {
    if (p.value === null) all.push([])
    else all[all.length - 1]!.push([x(i), y(p.value)])
    return all
  }, [[]]).filter((r) => r.length)
  let lastI = -1
  points.forEach((p, i) => void (p.value !== null && (lastI = i)))
  const point = at === null ? undefined : points[at]
  useLayoutEffect(() => {
    const el = tip.current
    if (!el || at === null) return
    el.style.left = `${Math.min(width - el.offsetWidth, Math.max(0, x(at) - el.offsetWidth / 2))}px`
  })
  const goalLine = goal === undefined ? null : (
    <>
      <line className="cq-st-goal" x1={LEFT} x2={width - RIGHT} y1={y(goal)} y2={y(goal)} />
      <text className="cq-st-goalt" x={width - RIGHT} y={y(goal) - 7} textAnchor="end">{L('ui.cards.goalValue', { value: fmt(goal) })}</text>
    </>
  )
  return (
    <div className="cq-st-plot" ref={box}>
      {values.length === 0 ? (
        <p className="cq-empty">{L('ui.cards.noDataInPeriod')}</p>
      ) : (
        <svg viewBox={`0 0 ${width} ${H}`} role="group" aria-label={L('ui.cards.metricByDay', { name })} onPointerLeave={() => setAt(null)}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line className="cq-st-grid" x1={LEFT} x2={width - RIGHT} y1={y(top * f)} y2={y(top * f)} />
              <text x={LEFT - 9} y={y(top * f) + 4} textAnchor="end">{tick(top * f)}</text>
            </g>
          ))}
          {points.map((p, i) => ((points.length - 1 - i) % every ? null : <text key={i} x={x(i)} y={H - 7} textAnchor="middle">{p.label}</text>))}
          {k.bars ? (
            <>
              {points.map((p, i) => {
                if (!p.value) return null
                const yy = y(p.value)
                const tall = TOP + inH - yy
                const r = Math.min(4, tall, bar / 2)
                return <path key={i} className={`cq-st-bar ${at === i ? 'is-lit' : ''}`} d={`M${x(i) - bar / 2} ${TOP + inH}V${yy + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${TOP + inH}z`} />
              })}
              {goalLine}
            </>
          ) : (
            <>
              {goalLine}
              {runs.map((r, i) => {
                const d = r.map((q) => q.join(' ')).join('L')
                return (
                  <g key={i}>
                    <path className="cq-st-wash" d={`M${r[0]![0]} ${TOP + inH}L${d}V${TOP + inH}z`} />
                    <path className="cq-st-line" d={`M${d}`} />
                    {r.length === 1 && <circle className="cq-st-dot" cx={r[0]![0]} cy={r[0]![1]} r={4} />}
                  </g>
                )
              })}
              {lastI >= 0 && <circle className="cq-st-dot" cx={x(lastI)} cy={y(points[lastI]!.value!)} r={5} />}
              {at !== null && <line className="cq-st-cross" x1={x(at)} x2={x(at)} y1={TOP} y2={TOP + inH} />}
            </>
          )}
          {points.map((p, i) => (
            <rect key={i} className="cq-st-hit" tabIndex={0} role="img" x={LEFT + step * i} y={TOP} width={step} height={inH} aria-label={`${p.label}: ${p.value === null ? L('ui.cards.noData') : fmt(p.value)}`} onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} />
          ))}
        </svg>
      )}
      {point && at !== null && (
        <div className="cq-st-tip" ref={tip} aria-hidden="true">
          <b>{point.value === null ? L('ui.cards.noData') : fmt(point.value)}</b>
          <span>{tipDay(at)}{goal !== undefined ? ` · ${L('ui.cards.goalValue', { value: fmt(goal) })}` : ''}</span>
        </div>
      )}
    </div>
  )
}
