// The projects in time: names on the left, bars on the right, today in the middle of it all. This is the ground: the
// ruler, the zoom, the rows and what is drawn over them. What is dragged is in useBarDrag; how the projects would be
// with it comes from the same sums the core does, so what gets pushed is seen moving before anything is saved.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import { addDays } from '../../../../../shared/flow/progress'
import type { FlowBoardView, FlowProjectRow } from '../../../../../shared/flow/view'
import { calm } from '../board/motion'
import type { Who } from '../Face'
import { Icon } from '../../ui'
import { FlIcon } from '../symbols'
import { announce, Btn, Seg } from '../ui'
import { dayOf } from '../when'
import { Axis, Grid, Links, NAMES, ROW, type Line } from './Ruler'
import { DatesPop } from './DatesPop'
import { circles, datesPlan, link, linkPlan, saveMilestone, setDates, type Span } from './projectActions'
import { clampPx, dayNo, fitTo, lengthOf, nearest, ZOOM, type Zoom } from './scale'
import { colorOf, dayText, standing } from './state'
import { days, Row } from './TimeBar'
import { Tip, type TipWords } from './Tip'
import { useBarDrag, type Held } from './useBarDrag'

export interface Group { key: string; name: string; color?: string; items: FlowProjectRow[] }
export interface TimelineProps {
  view: FlowBoardView
  groups: Group[]
  named: boolean // the groups have headers
  now: number
  who: (id: string) => Who
  edits: boolean
  phone: boolean
  tight: boolean
  corner: ReactNode // over the names: how they are grouped
  empty?: ReactNode // instead of the rows
  onOpen: (id: string) => void
  onNew: (at?: Span) => void
}
const KEYS_MS = 700 // the arrows pressed one after the other are one change

export function Timeline({ view, groups, named, now, who, edits, phone, tight, corner, empty, onOpen, onNew }: TimelineProps): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const names = phone ? NAMES.phone : tight ? NAMES.tight : NAMES.wide
  const day = dayOf(now)
  const today = dayNo(day)
  const all = view.projects
  const listed = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const [shut, setShut] = useState<Set<string>>(new Set())

  // ---------- the ruler: how wide a day is, and which one is on the left ----------
  const [room, setRoom] = useState(0)
  const [zoom, setZoom] = useState<{ px: number; fit: boolean; still: boolean }>({ px: phone ? ZOOM.months : ZOOM.weeks, fit: !phone, still: true }) // still: it is the ground that moves, not the bars
  const left = useRef(today - (phone ? 8 : 0))
  const put = useRef(-1) // where the zoom left the scroll
  const marked = all.flatMap((p) => [p.start, p.end]).filter((d): d is string => !!d).map(dayNo)
  const [first, last] = [Math.min(today, ...marked), Math.max(today, ...marked)]
  const [from, setFrom] = useState(first - 120)
  if (first - from < 30) setFrom(first - 120)
  const { px } = zoom
  const total = Math.max(last - from + 400, Math.ceil(room / px) + 160)
  const [seen, setSeen] = useState<[number, number]>([today - 60, today + 120]) // the days drawn on the ruler
  const look = useCallback(() => {
    const el = box.current
    if (!el) return
    const wide = room / px
    const a = left.current
    setSeen((s) => (a - wide * 0.4 < s[0] || a + wide * 1.4 > s[1] || s[1] - s[0] > wide * 5 ? [Math.floor(a - wide), Math.ceil(a + wide * 2)] : s))
  }, [room, px])
  useLayoutEffect(() => {
    const el = box.current!
    const saw = (): void => setRoom(Math.max(80, el.clientWidth - names))
    saw()
    const watch = new ResizeObserver(saw)
    watch.observe(el)
    return () => watch.disconnect()
  }, [names])
  useLayoutEffect(() => {
    if (box.current && room) {
      box.current.scrollLeft = (left.current - from) * px
      put.current = box.current.scrollLeft
      if (Math.abs(put.current - (left.current - from) * px) > 1) left.current = from + put.current / px // the ground ends here
    }
    look()
  }, [px, from, room, look])
  const scrolled = (): void => {
    const el = box.current!
    if (el.scrollLeft !== put.current) left.current = from + el.scrollLeft / px // not what the zoom has just put there
    setTip((t) => (t && !held ? null : t))
    look()
  }

  const [zoomNow, fromNow, raf] = [useRef(px), useRef(from), useRef(0)]
  zoomNow.current = px
  fromNow.current = from
  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  const glide = useCallback((to: number, day0: number, fit: boolean, quick = false): void => {
    cancelAnimationFrame(raf.current)
    const [px0, left0, t0, lasts] = [zoomNow.current, left.current, performance.now(), quick || calm() ? 0 : 300]
    const step = (t: number): void => {
      const part = lasts ? Math.min(1, Math.max(0, (t - t0) / lasts)) : 1
      const e = 1 - (1 - part) ** 3
      const v = px0 * (to / px0) ** e
      // The left edge goes along with the zoom, or what is looked at would swing out of sight and back.
      const way = Math.abs(to - px0) < 0.01 ? e : (1 / px0 - 1 / v) / (1 / px0 - 1 / to)
      left.current = part < 1 ? left0 + (day0 - left0) * way : day0
      setZoom({ px: v, fit, still: true })
      if (Math.abs(to - px0) < 0.01 && box.current) box.current.scrollLeft = (left.current - fromNow.current) * v
      if (part < 1) raf.current = requestAnimationFrame(step)
      else raf.current = requestAnimationFrame(() => setZoom((z) => ({ ...z, still: false })))
    }
    step(lasts ? t0 : 0)
  }, [])
  const fitAll = (quick = false): void => {
    const f = fitTo(listed.flatMap((p) => [p.start, p.end]), day, room - (phone ? 90 : 150))
    glide(f.px, f.left, true, quick)
  }
  // Everything in sight at first, and again when the list or the room changes, until someone picks where to look.
  const shownIds = listed.map((p) => `${p.id}${p.start && p.end ? '+' : ''}`).join(' ')
  const wasShown = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!room || !zoom.fit || held) return
    fitAll(wasShown.current === null || wasShown.current === shownIds)
    wasShown.current = shownIds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, shownIds])
  const zoomTo = (z: Zoom | 'fit'): void => {
    if (z === 'fit') return fitAll()
    const middle = left.current + room / 2 / px
    // Today stays in sight when it is: it is what one looks for.
    const near = today >= left.current && today <= left.current + room / px
    glide(ZOOM[z], near ? today - (room * 0.3) / ZOOM[z] : middle - room / 2 / ZOOM[z], false)
  }
  const goToday = (): void => glide(px, today - (room * 0.3) / px, false)
  // A pinch, or ⌘ and the wheel: the day under the pointer stays under it.
  const pinch = useRef<(e: WheelEvent) => void>(() => {})
  pinch.current = (e) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    cancelAnimationFrame(raf.current)
    const x = Math.max(0, e.clientX - box.current!.getBoundingClientRect().left - names)
    const now0 = zoomNow.current // several can come before the next drawing
    const next = clampPx(now0 * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.012))
    left.current += x / now0 - x / next
    zoomNow.current = next
    setZoom({ px: next, fit: false, still: true })
    raf.current = requestAnimationFrame(() => (raf.current = requestAnimationFrame(() => setZoom((z) => ({ ...z, still: false })))))
  }
  useEffect(() => {
    const el = box.current!
    const wheel = (e: WheelEvent): void => pinch.current(e)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  // ---------- what is held, and how everything would be with it ----------
  const [held, setHeld] = useState<Held | null>(null)
  const [tip, setTip] = useState<TipWords | null>(null)
  const pointer = useRef({ x: 0, y: 0 })
  const tipAt = useRef<(x: number, y: number) => void>(() => {})
  const nameOf = (id: string | undefined): string => all.find((p) => p.id === id)?.name ?? ''
  const bad = held?.grip === 'link' && !!held.over && circles(all, held.over, held.id!)
  const plan = useMemo(() => {
    const none = { all, moved: [] as string[] }
    if (!held) return none
    if (held.grip === 'link') return held.over && !circles(all, held.over, held.id!) ? linkPlan(all, held.over, held.id!) : none
    if (held.grip === 'mile') return { all: all.map((p) => (p.id === held.id ? { ...p, milestones: p.milestones.map((m) => (m.id === held.mile ? { ...m, date: held.day! } : m)) } : p)), moved: [] }
    return held.id && held.span ? datesPlan(all, held.id, held.span) : none
  }, [all, held])
  const drawn = useMemo(() => new Map(plan.all.map((p) => [p.id, p])), [plan])

  const words = (h: Held): TipWords | null => {
    const pushes = plan.moved.filter((id) => id !== h.id)
    const more = pushes.length ? { text: L('ui.flow.road.pushes', { n: pushes.length }), tone: 'warn' as const } : undefined
    if (h.grip === 'link') {
      if (!h.over) return { title: L('ui.flow.road.linkTo'), lines: [] }
      if (bad) return { title: L('ui.flow.road.circle', { name: nameOf(h.over) }), lines: [] }
      if (all.find((p) => p.id === h.over)?.after.includes(h.id!)) return { title: L('ui.flow.road.already', { name: nameOf(h.over) }), lines: [] }
      return { title: L('ui.flow.road.comesNext', { name: nameOf(h.over) }), lines: more ? [more] : [] }
    }
    if (h.grip === 'mile') return { title: dayText(h.day!, now), lines: [{ text: all.find((p) => p.id === h.id)?.milestones.find((m) => m.id === h.mile)?.name ?? '' }] }
    if (!h.span) return null
    const own = h.id ? drawn.get(h.id) : undefined
    const before = own && all.find((x) => own.after.includes(x.id) && !x.doneAt && x.end && x.end >= own.start!)
    return {
      title: L('ui.flow.board.fromTo', { start: dayText(h.span.start, now), end: dayText(h.span.end, now) }),
      lines: [{ text: L('ui.flow.when.days', { n: lengthOf(h.span) }) }, ...(before ? [{ text: L('ui.flow.road.beforeEnds', { name: before.name }), tone: 'warn' as const }] : []), ...(more ? [more] : [])]
    }
  }

  const draft = useRef<SVGPathElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  useBarDrag(box, { edits: edits && !phone, pans: true }, {
    ground: () => ({ px, from, names }),
    span: (id) => {
      const p = all.find((x) => x.id === id)
      return p?.start && p.end ? { start: p.start, end: p.end } : undefined
    },
    onPan: () => zoom.fit && setZoom((z) => ({ ...z, fit: false })),
    onHeld: (h, x, y) => {
      pointer.current = { x, y }
      tipAt.current(x, y)
      if (h?.grip === 'link' && draft.current && rows.current) {
        const p = all.find((q) => q.id === h.id)
        const at = lines.at.get(h.id!)
        if (p?.end && at !== undefined) {
          const r = rows.current.getBoundingClientRect()
          const [x1, x2, y2] = [(dayNo(p.end) + 1 - from) * px, x - r.left - names, y - r.top]
          draft.current.setAttribute('d', `M${x1} ${at}C${(x1 + x2) / 2} ${at} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`)
        }
      }
      if (!h) setTip(null)
      setHeld((was) => (JSON.stringify(was) === JSON.stringify(h) ? was : h))
    },
    onDrop: (h) => {
      const p = all.find((x) => x.id === h.id)
      if (h.grip === 'draw' && !h.id && h.span) return onNew(h.span)
      if (!p) return
      if (h.grip === 'link') {
        const next = all.find((x) => x.id === h.over)
        if (next && !circles(all, next.id, p.id) && !next.after.includes(p.id)) void link(view, next, p)
      } else if (h.grip === 'mile') {
        const m = p.milestones.find((x) => x.id === h.mile)
        if (m && h.day && h.day !== m.date) void saveMilestone(view, p, m, { date: h.day }, L('ui.flow.road.milestoneMoved', { name: m.name, day: dayText(h.day, now) }))
      } else if (h.span) void setDates(view, p, h.span)
    }
  })

  // The same by the arrows: seen at once, saved when they stop.
  const typing = useRef<{ id: string; span: Span; timer: ReturnType<typeof setTimeout> } | null>(null)
  const save = useRef<() => void>(() => {})
  save.current = () => {
    const t = typing.current
    if (!t) return
    clearTimeout(t.timer)
    typing.current = null
    const p = all.find((x) => x.id === t.id)
    setHeld(null)
    if (p) void setDates(view, p, t.span)
  }
  const saveNow = useCallback(() => save.current(), [])
  useEffect(() => () => save.current(), [])
  const keyed = useRef<(id: string, e: KeyboardEvent) => void>(() => {})
  keyed.current = (id, e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    const p = all.find((x) => x.id === id)
    if (e.key === 'Escape' && typing.current) {
      e.preventDefault()
      e.stopPropagation()
      clearTimeout(typing.current.timer)
      typing.current = null
      return setHeld(null)
    }
    if (!step || !p?.start || !p.end || e.metaKey || e.ctrlKey) return
    e.preventDefault()
    e.stopPropagation()
    if (typing.current && typing.current.id !== id) saveNow()
    clearTimeout(typing.current?.timer)
    const was = typing.current?.span ?? { start: p.start, end: p.end }
    const n = step * (e.shiftKey ? 7 : 1)
    const end = addDays(was.end, n)
    const span = e.altKey ? { start: was.start, end: end < was.start ? was.start : end } : { start: addDays(was.start, n), end }
    typing.current = { id, span, timer: setTimeout(saveNow, KEYS_MS) }
    setHeld({ grip: 'move', id, span })
    announce(L('ui.flow.board.fromTo', { start: dayText(span.start, now), end: dayText(span.end, now) }))
  }
  const onKey = useCallback((id: string, e: KeyboardEvent) => keyed.current(id, e), [])
  const opened = useRef(onOpen)
  opened.current = onOpen
  const open = useCallback((id: string) => opened.current(id), [])
  const [dating, setDating] = useState<{ id: string; from: Element } | null>(null) // a project with no dates, being given them
  const date = useCallback((id: string, from: Element) => setDating({ id, from }), [])
  const undated = dating && all.find((p) => p.id === dating.id)

  // ---------- the rows ----------
  const dues = useMemo(() => {
    const end = view.board.stages.find((s) => s.done)?.id
    const by = new Map<string, Map<number, number>>()
    for (const t of view.tiles) {
      if (!t.projectId || t.dueAt === undefined || t.stageId === end || t.suggestedBy) continue
      const m = by.get(t.projectId) ?? by.set(t.projectId, new Map()).get(t.projectId)!
      const d = dayNo(dayOf(t.dueAt))
      m.set(d, (m.get(d) ?? 0) + 1)
    }
    return new Map([...by].map(([id, m]) => [id, [...m].map(([d, n]) => `${d}:${n}`).join(' ')]))
  }, [view.tiles, view.board.stages])
  const lines = useMemo(() => {
    const at = new Map<string, number>()
    let y = 0
    for (const g of groups) {
      if (named) y += ROW.group
      if (named && shut.has(g.key)) continue
      for (const p of g.items) (at.set(p.id, y + ROW.project / 2), (y += ROW.project))
    }
    return { at, height: y }
  }, [groups, named, shut])
  const links = useMemo((): Line[] => plan.all.flatMap((p) => p.after.flatMap((id): Line[] => {
    const a = drawn.get(id)
    const [y1, y2] = [lines.at.get(id), lines.at.get(p.id)]
    if (!a?.end || !p.start || !p.end || y1 === undefined || y2 === undefined) return []
    return [{ key: `${id} ${p.id}`, end: dayNo(a.end) + 1 - from, start: dayNo(p.start) - from, y1: y1 + 7, y2, bad: p.start <= a.end && !a.doneAt && !p.doneAt }]
  })), [plan, drawn, lines, from])
  const ghost = held?.grip === 'draw' && !held.id ? held.span : undefined
  const row = (p0: FlowProjectRow): ReactNode => {
    const p = drawn.get(p0.id) ?? p0
    return (
      <Row key={p.id} p={p} s={standing(p, plan.all, now)} {...(p.lead ? { lead: who(p.lead) } : {})} color={colorOf(view, p)} from={from} today={today} now={startOfDay(now)} dues={dues.get(p.id) ?? ''} edits={edits && !phone}
        held={held?.id === p.id && held.grip !== 'link' && held.grip !== 'mile'} moved={plan.moved.includes(p.id)} {...(held?.grip === 'link' && held.over === p.id ? { aim: bad ? ('no' as const) : ('yes' as const) } : {})} shut={phone} {...(edits ? { onDate: date } : {})} onOpen={open} onKey={onKey} onLeave={saveNow} />
    )
  }
  const over = (e: { target: EventTarget; clientX: number; clientY: number; pointerType: string }): void => {
    if (held || e.pointerType !== 'mouse') return
    const t = e.target as Element
    const note = t.closest<HTMLElement>('[data-tip]')?.dataset.tip
    const p = note ? undefined : drawn.get(t.closest<HTMLElement>('[data-bar]')?.dataset.bar ?? '')
    pointer.current = { x: e.clientX, y: e.clientY }
    if (note) return setTip({ title: note, lines: [] })
    if (!p?.start || !p.end) return setTip(null)
    const s = standing(p, all, now)
    setTip({ title: L('ui.flow.board.fromTo', { start: dayText(p.start, now), end: dayText(p.end, now) }), lines: [{ text: L('ui.flow.when.days', { n: lengthOf({ start: p.start, end: p.end }) }) }, ...s.story.slice(0, 3).map((text) => ({ text }))] })
  }
  const zoomValue: Zoom | 'fit' = zoom.fit ? 'fit' : nearest(px)
  return (
    <section className={`fl-tl ${zoom.still ? 'is-still' : ''}`} aria-label={L('ui.flow.road.timeline')} style={{ ['--names' as string]: `${names}px` }}>
      {/* Up here, where the notice of what just happened, with its Undo, never covers it. */}
      <div className="fl-tl-bar">
        <Btn kind="quiet" small run={goToday}>{L('ui.flow.road.today')}</Btn>
        <Seg label={L('ui.flow.road.zoom')} value={zoomValue} options={[['fit', L('ui.flow.road.fit')], ['days', L('ui.flow.road.days')], ['weeks', L('ui.flow.road.weeks')], ['months', L('ui.flow.road.months')], ['year', L('ui.flow.road.year')]]} onChange={zoomTo} />
        {!phone && <p className="fl-tl-key" aria-hidden="true"><span><i className="is-mile" />{L('ui.flow.road.keyMilestone')}</span><span><i className="is-due" />{L('ui.flow.road.keyDue')}</span><span><i className="is-late" />{L('ui.flow.road.keyLate')}</span></p>}
      </div>
      <div className="fl-tl-box" ref={box} tabIndex={-1} onScroll={scrolled} onPointerOver={over} onPointerMove={(e) => !held && tip && ((pointer.current = { x: e.clientX, y: e.clientY }), tipAt.current(e.clientX, e.clientY))} onPointerLeave={() => !held && setTip(null)}>
        <div className="fl-tl-all" style={{ ...days({ px }), width: names + total * px, ['--view' as string]: `${names + room}px` }}>
          <header className="fl-tl-top">
            <div className="fl-tl-corner">{corner}</div>
            <Axis from={from} seen={seen} px={px} today={today} />
          </header>
          <div className="fl-tl-body">
            <Grid from={from} seen={seen} px={px} />
            <div className="fl-tl-rows" ref={rows}>
              <Links all={links} px={px} height={lines.height} draft={held?.grip === 'link' ? draft : undefined} />
              {empty ?? groups.map((g) => (
                <div key={g.key} className="fl-tl-group" role="group" aria-label={g.name || undefined}>
                  {named && (
                    <div className="fl-tl-row is-group" style={{ ['--c' as string]: g.color ?? 'var(--text-3)' }}>
                      <div className="fl-tl-name">
                        <button type="button" className="fl-tl-fold" aria-expanded={!shut.has(g.key)} onClick={() => setShut((s) => new Set(s.has(g.key) ? [...s].filter((k) => k !== g.key) : [...s, g.key]))}>
                          <span className={`fl-fold ${shut.has(g.key) ? '' : 'is-open'}`}><Icon name="chevron" size={14} /></span>
                          {g.color && <i className="fl-dot" />}<b>{g.name}</b><small>{g.items.length}</small>
                        </button>
                      </div>
                      <div className="fl-tl-lane" data-ground />
                    </div>
                  )}
                  {!(named && shut.has(g.key)) && g.items.map(row)}
                </div>
              ))}
              {edits && !phone && (
                <div className="fl-tl-row is-new">
                  <div className="fl-tl-name"><Btn kind="quiet" small icon={<FlIcon name="plus" size={16} />} run={() => onNew()}>{L('ui.flow.board.newProject')}</Btn></div>
                  <div className="fl-tl-lane" data-ground data-grip="draw"><p>{L('ui.flow.road.drawHere')}</p></div>
                </div>
              )}
              <div className="fl-tl-row is-rest" aria-hidden="true"><div className="fl-tl-name" /></div>
              {ghost && <div className="fl-tb-ghost" style={{ ...days({ at: dayNo(ghost.start) - from, len: lengthOf(ghost) }), top: lines.height + (ROW.last - 30) / 2 }} />}
            </div>
            <div className="fl-tl-now" style={days({ at: today - from })} />
          </div>
        </div>
      </div>
      <p id="fl-tl-keys" className="sr-only">{L('ui.flow.road.keys')}</p>
      {dating && undated && <DatesPop from={dating.from} title={L('ui.flow.road.datesOf', { name: undated.name })} start={undated.start} end={undated.end} onPick={(s) => void setDates(view, undated, s)} onClose={() => setDating(null)} />}
      <Tip words={held && typing.current === null ? words(held) : tip} from={pointer} at={tipAt} />
    </section>
  )
}
const startOfDay = (now: number): number => new Date(now).setHours(0, 0, 0, 0)
