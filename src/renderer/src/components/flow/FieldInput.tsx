// A board's own field, on a card: shown as text where it can only be read, and written in the way its kind asks for.
import { useState, type ReactNode } from 'react'
import { L, lang, locale } from '../../../../shared/lang'
import type { FieldValue, FlowField } from '../../../../shared/flow/types'
import type { FlowBoardView } from '../../../../shared/flow/view'
import { Face, useWho, type Who } from './Face'
import { DateMenu, WhoMenu } from './pickers'
import { Menu, menuFrom, type MenuAt } from './Pop'
import { FlIcon } from './symbols'
import { Chip, Text } from './ui'
import { dateWords, isDay, startOf } from './when'

// Money is a number with no currency kept. In Portuguese it is said in reais, as everywhere in the app's own texts;
// in another language as a plain amount, so it never claims a currency nobody chose.
const money = (n: number): string => n.toLocaleString(locale(), lang() === 'pt' ? { style: 'currency', currency: 'BRL' } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
export function fieldWords(f: FlowField, v: FieldValue, x: { who: (id: string) => Who; now: number }): string {
  switch (f.kind) {
    case 'yesno': return v ? L('ui.flow.common.yes') : L('ui.flow.common.no')
    case 'number': return Number(v).toLocaleString(locale())
    case 'money': return money(Number(v))
    case 'date': return isDay(v) ? dateWords(startOf(v), x.now) : String(v)
    case 'person': return x.who(String(v)).name
    case 'link': return hostOf(String(v))
    default: return String(v)
  }
}

// "1.234,5" and "1,234.5" alike: the last mark is the decimal one, unless it only groups thousands.
function numberOf(s: string): number | undefined {
  const t = s.replace(/[^\d.,-]/g, '')
  const mark = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'))
  const own = (1.5).toLocaleString(locale()).charAt(1)
  const groups = mark >= 0 && t.charAt(mark) !== own && t.length - mark === 4
  const n = Number(mark < 0 || groups ? t.replace(/[.,]/g, '') : `${t.slice(0, mark).replace(/[.,]/g, '')}.${t.slice(mark + 1)}`)
  return t && Number.isFinite(n) ? n : undefined
}

const MANY = 6 // more options than this go in a menu

export function FieldInput({ keep, field: f, value, view, readOnly, missing, onChange }: { keep?: string; field: FlowField; value: FieldValue | undefined; view: FlowBoardView; readOnly?: boolean; missing?: boolean; onChange: (v: FieldValue | null) => unknown }): ReactNode {
  const who = useWho(view.names)
  const [from, setFrom] = useState<Element | null>(null)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [bad, setBad] = useState(false)
  const said = value === undefined ? '' : fieldWords(f, value, { who, now: view.at })
  const link = f.kind === 'link' && typeof value === 'string' && /^https?:\/\//i.test(value) ? value : undefined
  const go = link && <a className="fl-btn is-quiet is-small" href={link} target="_blank" rel="noopener noreferrer">{L('ui.flow.common.open')}</a>

  if (readOnly) return value === undefined ? <span className="fl-none">{L('ui.flow.common.empty')}</span> : <span className="fl-val">{f.kind === 'person' && <Face who={who(String(value))} size={20} />}{link ? <a href={link} target="_blank" rel="noopener noreferrer">{said}</a> : said}</span>

  // One press picks, the same one again takes it off.
  const choice = (v: FieldValue, label: string): ReactNode => <Chip key={String(v)} on={value === v} onClick={() => onChange(value === v ? null : v)}>{label}</Chip>
  const button = (open: (el: Element) => void): ReactNode => (
    <button type="button" className="fl-pick" aria-label={`${f.name}: ${said || L('ui.flow.common.empty')}`} aria-haspopup="menu" aria-expanded={!!from || !!menu} onClick={(e) => open(e.currentTarget)}>
      {f.kind === 'person' && value !== undefined && <Face who={who(String(value))} size={20} />}
      <span className={said ? undefined : 'is-none'}>{said || L('ui.flow.common.choose')}</span>
      <FlIcon name="down" size={14} />
    </button>
  )
  const write = (v: string): unknown => {
    setBad(false)
    if (!v) return onChange(null)
    if (f.kind === 'link') return onChange(/^https?:\/\//i.test(v) ? v : `https://${v.replace(/^[a-z]+:\/*/i, '')}`)
    if (f.kind !== 'number' && f.kind !== 'money') return onChange(v)
    const n = numberOf(v)
    if (n !== undefined) return onChange(n)
    setBad(true)
    return Promise.resolve(undefined) // the words stay in the field
  }

  return (
    <div className={`fl-field ${missing ? 'is-missing' : ''}`} role="group" aria-label={f.name}>
      {f.kind === 'yesno' ? (
        <span className="fl-chips">{choice(true, L('ui.flow.common.yes'))}{choice(false, L('ui.flow.common.no'))}</span>
      ) : f.kind === 'choice' && f.options.length <= MANY ? (
        <span className="fl-chips">{f.options.map((o) => choice(o, o))}</span>
      ) : f.kind === 'choice' ? (
        button((el) => setMenu(menuFrom(el, f.name, [{ key: '', label: L('ui.flow.common.empty'), checked: value === undefined, run: () => onChange(null) }, ...f.options.map((o) => ({ key: o, label: o, checked: o === value, run: () => onChange(o) }))], true)))
      ) : f.kind === 'date' || f.kind === 'person' ? (
        button(setFrom)
      ) : (
        <span className="fl-field-t">
          <span className="fl-text-w"><Text keep={keep} value={value !== undefined && f.kind === 'link' ? String(value) : said} label={f.name} max={f.kind === 'link' ? 2_000 : 500} placeholder={f.kind === 'link' ? 'https://' : L('ui.flow.common.write')} onDraft={(v) => v === null && setBad(false)} onSave={write} /></span>
          {go}
        </span>
      )}
      {bad && <p className="fl-err" role="alert">{L('ui.flow.common.wantsNumber')}</p>}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {from && f.kind === 'date' && <DateMenu from={from} title={f.name} value={isDay(value) ? value : undefined} clear={L('ui.flow.common.clear')} onPick={onChange} onClose={() => setFrom(null)} />}
      {from && f.kind === 'person' && <WhoMenu from={from} title={f.name} view={view} only="people" value={value === undefined ? undefined : String(value)} none={L('ui.flow.common.nobody')} onPick={onChange} onClose={() => setFrom(null)} />}
    </div>
  )
}
