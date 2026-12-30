// The icon of a board or of a type: a symbol with a color, an emoji or a picture.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowIcon } from '../../../../../shared/flow/types'
import { Icon } from '../../ui'
import type { IconPickerProps } from '../props'
import { COLORS, Glyph, SYMBOLS, symbolName } from '../symbols'
import { Btn, Pop, Seg } from '../ui'
import { Swatches } from './parts'
import { iconFrom } from './picture'

type Kind = FlowIcon['k']
const EMOJI = ['🚀', '✨', '🎯', '🔥', '💡', '🛠️', '📦', '📣', '💬', '📚', '🎨', '🎬', '📷', '🎧', '🏠', '🌱', '☀️', '🌙', '❤️', '⭐', '🍀', '🧩', '🧪', '💰', '🛒', '📅', '✅', '🔒', '🌍', '🐦', '🎁', '🏆']
// The last sign written, whole: many emojis are several characters.
const lastSign = (s: string): string => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.trim())].at(-1)?.segment ?? ''
const isEmoji = (s: string): boolean => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s) && s.length <= 16

// The arrows walk a grid of small things, as many to a line as fit.
function gridKeys(e: KeyboardEvent<HTMLElement>): void {
  const line = getComputedStyle(e.currentTarget).gridTemplateColumns.split(' ').length
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -line, ArrowDown: line }[e.key]
  if (!by) return
  const all = [...e.currentTarget.querySelectorAll('button')]
  const to = all[all.indexOf(e.target as HTMLButtonElement) + by]
  if (to) (e.preventDefault(), to.focus())
}

// `must`: what wears it can't go without one.
export function IconPicker({ from, value, must, onPick, onClose }: IconPickerProps): ReactNode {
  const [kind, setKind] = useState<Kind>(value?.k ?? 'sym')
  const [color, setColor] = useState<string>(value?.k === 'sym' ? value.c : COLORS[4])
  const [bad, setBad] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const sym = value?.k === 'sym' ? value.v : undefined
  const pick = (i: FlowIcon | null): void => (onPick(i), onClose())
  const send = async (f: File | undefined): Promise<void> => {
    if (!f) return
    const v = await iconFrom(f)
    if (v) pick({ k: 'img', v })
    else setBad(L('ui.flow.rules.badPicture'))
  }
  return (
    <Pop from={from} label={L('ui.flow.board.icon')} onClose={onClose}>
      <div className="fl-icp">
        <Seg<Kind> label={L('ui.flow.board.icon')} value={kind} options={[['sym', L('ui.flow.rules.symbol')], ['emoji', L('ui.flow.rules.emoji')], ['img', L('ui.flow.rules.picture')]]} onChange={(k) => (setBad(undefined), setKind(k))} />
        {kind === 'sym' && (
          <>
            <div className="fl-icp-g" role="group" aria-label={L('ui.flow.rules.symbol')} onKeyDown={gridKeys}>
              {Object.keys(SYMBOLS).map((v) => <button key={v} type="button" aria-label={symbolName(v)} title={symbolName(v)} aria-pressed={sym === v} data-first={sym === v || undefined} onClick={() => pick({ k: 'sym', v, c: color })}><Glyph icon={{ k: 'sym', v, c: color }} size={28} /></button>)}
            </div>
            <Swatches value={color} onPick={(c) => (setColor(c), sym && onPick({ k: 'sym', v: sym, c }))} />
          </>
        )}
        {kind === 'emoji' && (
          <>
            <div className="fl-icp-g" role="group" aria-label={L('ui.flow.rules.emoji')} onKeyDown={gridKeys}>
              {EMOJI.map((v) => <button key={v} type="button" aria-label={v} aria-pressed={value?.k === 'emoji' && value.v === v} onClick={() => pick({ k: 'emoji', v })}><span className="fl-icp-e">{v}</span></button>)}
            </div>
            <label className="fl-field fl-icp-own"><span>{L('ui.flow.rules.otherEmoji')}</span><input className="fl-text" defaultValue="" autoComplete="off" aria-label={L('ui.flow.rules.otherEmoji')} onChange={(e) => {
              const v = lastSign(e.target.value)
              if (isEmoji(v)) pick({ k: 'emoji', v })
              else setBad(v ? L('ui.flow.rules.notEmoji') : undefined)
            }} /></label>
          </>
        )}
        {kind === 'img' && (
          <div className="fl-icp-img" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), void send(e.dataTransfer.files[0]))}>
            {value?.k === 'img' && <Glyph icon={value} size={64} />}
            <Btn icon={<Icon name="image" size={17} />} run={() => file.current?.click()}>{value?.k === 'img' ? L('ui.flow.rules.otherPicture') : L('ui.flow.rules.choosePicture')}</Btn>
            <p className="fl-hint">{L('ui.flow.rules.pictureNote')}</p>
            <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => (void send(e.target.files?.[0]), (e.target.value = ''))} />
          </div>
        )}
        {bad && <p className="fl-err" role="alert">{bad}</p>}
        {value && !must && <button type="button" className="fl-link fl-icp-off" onClick={() => pick(null)}>{L('ui.flow.rules.removeIcon')}</button>}
      </div>
    </Pop>
  )
}
