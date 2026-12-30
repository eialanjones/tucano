// The symbols a board, a stage or a type of card may wear, the marks of the stages, and the few icons the board needs
// that the app's own set (../ui.tsx) doesn't have.
import type { CSSProperties, ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { FlowIcon, FlowStage } from '../../../../shared/flow/types'

// By the key the core keeps: the id of its name, and its drawing.
export const SYMBOLS: Record<string, [name: string, path: string]> = {
  bug: ['ui.flow.symbol.bug', 'M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM8 12H4M20 12h-4M8.5 7 6 4.5M15.5 7 18 4.5M8 16l-3 3M16 16l3 3M9 6.5a3 3 0 0 1 6 0'],
  spark: ['ui.flow.symbol.spark', 'M12 3l2.2 6.3L20.5 12l-6.3 2.7L12 21l-2.2-6.3L3.5 12l6.3-2.7z'],
  up: ['ui.flow.symbol.up', 'M12 20V5M5.5 11.5 12 5l6.5 6.5'],
  wrench: ['ui.flow.symbol.wrench', 'M14.5 6.5a4.5 4.5 0 0 1 5.6-1.9l-2.9 2.9 1.3 2 2.3.2.2-.2a4.5 4.5 0 0 1-6 4.2L8.5 20.2a2.1 2.1 0 0 1-3-3l6.7-6.3a4.5 4.5 0 0 1 2.3-4.4z'],
  search: ['ui.flow.symbol.search', 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8'],
  check: ['ui.flow.symbol.check', 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 12.3l2.8 2.7L16 9.5'],
  doc: ['ui.flow.symbol.doc', 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6'],
  chat: ['ui.flow.symbol.chat', 'M4 5h16v11H11l-5 4v-4H4z'],
  phone: ['ui.flow.symbol.phone', 'M6 3h3l2 5-2.5 2a12 12 0 0 0 5.5 5.5l2-2.5 5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z'],
  mail: ['ui.flow.symbol.mail', 'M3.5 6h17v12h-17zM4 7l8 6 8-6'],
  money: ['ui.flow.symbol.money', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15 8.5C14 7.5 9 7 9 9.7c0 2.8 6 1.7 6 4.6 0 2.7-5 2.2-6 1M12 6v12'],
  cart: ['ui.flow.symbol.cart', 'M3 4h2.5l2.2 11h10l2-8H6.5M9 20h.01M17 20h.01'],
  star: ['ui.flow.symbol.star', 'm12 3.5 2.6 5.5 6 .8-4.4 4.1 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.8l6-.8z'],
  heart: ['ui.flow.symbol.heart', 'M12 20S4 15 4 9.2A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 8 2.2C20 15 12 20 12 20z'],
  flag: ['ui.flow.symbol.flag', 'M6 21V4M6 5h12l-2.5 4L18 13H6'],
  bolt: ['ui.flow.symbol.bolt', 'M13 3 5 14h6l-1 7 8-11h-6z'],
  shield: ['ui.flow.symbol.shield', 'M12 3l7 3v5.5c0 4.5-3 7.5-7 9.5-4-2-7-5-7-9.5V6z'],
  lock: ['ui.flow.symbol.lock', 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  people: ['ui.flow.symbol.people', 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.5 2.5-6 6-6s6 2.5 6 6M16 4.5a3.5 3.5 0 0 1 0 6M17.5 14.5c2 .8 3.5 2.8 3.5 5.5'],
  bell: ['ui.flow.symbol.bell', 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4'],
  cal: ['ui.flow.symbol.cal', 'M4 6h16v14H4zM4 10.5h16M8 3v4M16 3v4'],
  clock: ['ui.flow.symbol.clock', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5.5l3.5 2'],
  image: ['ui.flow.symbol.image', 'M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15 9h.01'],
  video: ['ui.flow.symbol.video', 'M3.5 6.5h12v11h-12zM15.5 11l5-3v8l-5-3'],
  pen: ['ui.flow.symbol.pen', 'M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4'],
  code: ['ui.flow.symbol.code', 'm8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14'],
  globe: ['ui.flow.symbol.globe', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3.5 6 3.5 9S15 18 12 21c-3-3-3.5-6-3.5-9S9 6 12 3z'],
  box: ['ui.flow.symbol.box', 'M4 8l8-4.5L20 8v8.5L12 21l-8-4.5zM4 8l8 4.5L20 8M12 12.5V21'],
  chart: ['ui.flow.symbol.chart', 'M4 20h16M7 20v-7M12 20V5M17 20v-10'],
  bulb: ['ui.flow.symbol.bulb', 'M9 18h6M10 21h4M8.5 15A6.5 6.5 0 1 1 15.5 15c-.6.5-.8 1.5-.8 3H9.3c0-1.5-.2-2.5-.8-3z'],
  book: ['ui.flow.symbol.book', 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 21H20v-3'],
  rocket: ['ui.flow.symbol.rocket', 'M9 15l-3-3c1.5-5 5-8.5 12.5-8.5C18.5 11 15 14.5 10 16zM9 15l-4 4M7 9.5 4 10l-1 3 3-.8M12 17l-.5 4 3-1.5.5-4M14.5 9.5h.01']
}
export const symbolName = (key: string): string => (Object.hasOwn(SYMBOLS, key) ? L(SYMBOLS[key]![0]) : '')
// The colors offered for symbols, stages and categories. They are data: kept with what wears them.
export const COLORS = ['#d9581a', '#cf3f3f', '#c94a6a', '#7c4fe0', '#3f6fd8', '#0f8a8a', '#2f8f4e', '#b98207', '#8a6a4f', '#5d6470'] as const

const tint = (c: string): CSSProperties => ({ ['--c' as string]: c })

// `label`: said by screen readers, when the symbol stands alone. A key this page doesn't know is drawn as a plain card.
export function Glyph({ icon, size = 20, label }: { icon: FlowIcon | undefined; size?: number; label?: string }): ReactNode {
  const say = label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true }
  const box = { width: size, height: size }
  if (icon?.k === 'emoji') return <span className="fl-gl is-emoji" style={{ ...box, fontSize: size * 0.74 }} {...say}>{icon.v}</span>
  if (icon?.k === 'img') return <span className="fl-gl is-img" style={box} {...say}><img src={icon.v} alt="" /></span>
  const path = icon && Object.hasOwn(SYMBOLS, icon.v) ? SYMBOLS[icon.v]![1] : SYMBOLS['check']![1]
  return <span className="fl-gl" style={{ ...box, ...tint(icon?.c ?? 'var(--text-3)') }} {...say}><svg viewBox="0 0 24 24"><path d={path} /></svg></span>
}

// A board with no icon of its own wears its stages, as small bars.
const TALL = [16, 11, 13, 8, 14]
export function BoardMark({ icon, stages, size = 28 }: { icon: FlowIcon | undefined; stages?: Pick<FlowStage, 'color'>[]; size?: number }): ReactNode {
  if (icon) return <Glyph icon={icon} size={size} />
  const bars = (stages ?? []).slice(0, 5)
  const w = 18 / Math.max(3, bars.length)
  return (
    <svg className="fl-bmark" width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
      <rect width="26" height="26" rx="7.5" />
      {(bars.length ? bars.map((s) => s.color) : ['var(--text-3)', 'var(--text-3)', 'var(--text-3)']).map((c, i) => <rect key={i} x={4 + i * w} y={5} width={w - 1.2} height={TALL[i]} rx={1.4} style={{ fill: c }} />)}
    </svg>
  )
}

// How far along a stage is: a dotted ring for the first, a fuller one at each, a check at the end.
export function StageMark({ index, of, done, paused, color }: { index: number; of: number; done?: boolean; paused?: boolean; color: string }): ReactNode {
  const share = Math.min(0.94, Math.max(0, index) / Math.max(1, of - 1))
  const a = share * Math.PI * 2
  return (
    <svg className="fl-smark" style={tint(color)} width={18} height={18} viewBox="0 0 18 18" aria-hidden="true">
      {done ? (
        <>
          <circle cx="9" cy="9" r="8" className="is-full" />
          <path d="m5.4 9.3 2.5 2.4 4.7-5" className="is-check" />
        </>
      ) : paused ? (
        <>
          <circle cx="9" cy="9" r="7" />
          <path d="M7.2 6.4v5.2M10.8 6.4v5.2" />
        </>
      ) : (
        <>
          <circle cx="9" cy="9" r="7" strokeDasharray={index === 0 ? '2.2 2.2' : undefined} />
          {index > 0 && <path className="is-full" d={`M9 9V4.6A4.4 4.4 0 ${share > 0.5 ? 1 : 0} 1 ${(9 + 4.4 * Math.sin(a)).toFixed(2)} ${(9 - 4.4 * Math.cos(a)).toFixed(2)}Z`} />}
        </>
      )}
    </svg>
  )
}

const ICONS = {
  check: 'm5 12.5 4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  dots: 'M5 12h.01M12 12h.01M19 12h.01',
  filter: 'M4 6h16M7 12h10M10 18h4',
  brush: 'M4 20c3 0 5-1 5-4a3 3 0 0 0-5-2c0 3-1 4-2 5 1 1 2 1 2 1ZM9 14 19 4l1 1-9 11',
  flag: 'M6 21V4M6 5h12l-2.5 4 2.5 4H6',
  hourglass: 'M7 3h10M7 21h10M8 3v4l4 5-4 5v4M16 3v4l-4 5 4 5v4',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14',
  shut: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'
} as const
export type FlIconName = keyof typeof ICONS
export const FlIcon = ({ name, size = 18 }: { name: FlIconName; size?: number }): ReactNode => (
  <svg className={`fl-i ${name === 'dots' ? 'is-dots' : ''}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>
)
