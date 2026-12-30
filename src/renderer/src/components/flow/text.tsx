// Text written in place. What someone types is never lost and never replaced without them: a save that is refused gives
// the words back, a field that closes on them keeps them for when it opens again, and someone else's newer text waits
// for a choice between the two.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { toast } from '../../store'
import { asItCloses } from '../../store/flow'
import { Btn } from './ui'

// A text field as tall as what is written in it.
export function fit(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  if (el.scrollHeight) el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px` // 0: not on screen
}

const URLS = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}])/g
export function Linked({ text }: { text: string }): ReactNode {
  return text.split(URLS).map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : p))
}

// What a field closed on without being saved, by what it belongs to: the words, and the text they were written over.
interface Kept { words: string; over: string }
const kept = new Map<string, Kept>()
export const keepWords = (of: string, words: string, over: string): void => void kept.set(of, { words, over })
// Words the saved text already says are done with: left there, they would come back over a later one.
export function hasKept(of: string, value: string): boolean {
  const had = kept.get(of)
  if (had && alike(had.words, value)) kept.delete(of)
  return kept.has(of)
}
// The core tidies spaces: the same text come back tidier is not someone else's.
const alike = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()

interface Props {
  value: string
  label: string
  max: number
  keep?: string // what it belongs to ("card:<id>:title"), for the words to be found again
  placeholder?: string
  multi?: boolean
  readOnly?: boolean
  required?: boolean
  by?: string // who changed it last, when not the reader
  onSave: (v: string, base: string) => unknown // base: the text as it was when the typing began
  onDraft?: (v: string | null) => void
}
// Another card's or board's field is another field, even in the same place.
export const Text = (p: Props): ReactNode => <Field key={p.keep} {...p} />

// Saved on leaving it, on Enter (one line; ⌘Enter in several) and when its window closes. onSave gives back act()'s
// answer: undefined is refused.
function Field({ value, label, max, keep, placeholder, multi, readOnly, required, by, onSave, onDraft }: Props): ReactNode {
  const [was] = useState(() => (keep && hasKept(keep, value) ? kept.get(keep) : undefined))
  const [draft, setDraft] = useState<string | null>(was?.words ?? null)
  const [given, setGiven] = useState(!!was) // they came back unsaved, and it says so until they are written on again
  const now = useRef({ draft, value, onSave, over: was?.over ?? value, touched: false })
  now.current = { ...now.current, value, onSave }
  const here = useRef(true)
  const field = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  const write = (v: string | null): void => {
    if (now.current.draft === null) now.current.over = now.current.value
    now.current.draft = v
    if (here.current) (setDraft(v), v === null && setGiven(false), onDraft?.(v))
  }
  const type = (v: string): void => {
    now.current.touched = true
    if (given) setGiven(false)
    write(v)
  }
  const drop = (): void => {
    if (keep) kept.delete(keep)
    write(null)
  }
  const clashes = (d: string | null): boolean => d !== null && !alike(now.current.value, now.current.over) && !alike(now.current.value, d)
  const save = (): void => {
    const { draft: d, value: v, over, onSave } = now.current
    if (d === null) return
    const words = d.trim()
    if (words === v.trim() || (required && !words)) return drop()
    if (clashes(d)) return // the two buttons under it settle that, not leaving the field
    now.current.touched = true // refused from here on, they are kept nowhere else: closing sends them again
    drop()
    const back = (r: unknown): void => {
      if (r !== undefined) return
      if (!here.current) return void (keep && keepWords(keep, d, over))
      if (now.current.draft === null) (write(d), setGiven(true))
      now.current.over = over // written over the same text as before, not over what was shown while it was being saved
    }
    // The core compares letter by letter: the text as it has it, when all that changed since is how it is spaced.
    const send = (): unknown => onSave(words, alike(v, over) ? v : over)
    const job = here.current || !keep ? send() : asItCloses(send)
    if (job instanceof Promise) void job.then(back)
  }
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      const { draft: d, over, touched } = now.current
      if (!touched) return // given back and not written on again: it stays kept
      if (keep && clashes(d)) (keepWords(keep, d!, over), toast(L('ui.flow.common.textKept')))
      else save() // closing is not giving up what was typed
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Given back, and then the saved text turns out to say the same: there is nothing left to save. Not after trying again
  // from here: with no answer, what is shown as saved may still be taken back.
  useEffect(() => {
    if (given && !now.current.touched && draft !== null && alike(draft, value)) drop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [given, draft, value])
  useEffect(() => void (multi && fit(field.current)), [draft, value, multi])
  const clash = clashes(draft)
  const choice = useRef<HTMLDivElement>(null)
  // Under a long text the choice would be out of sight. Not while they write: then the page stays still.
  useEffect(() => {
    if (clash && now.current.touched && document.activeElement !== field.current) choice.current?.scrollIntoView({ block: 'nearest' })
  }, [clash])
  if (readOnly) return value ? <p className="fl-text-ro"><Linked text={value} /></p> : null
  const common = { value: draft ?? value, maxLength: max, placeholder, 'aria-label': label, onBlur: save, className: 'fl-text', ref: field }
  const theirs = (): void => {
    field.current?.focus()
    drop()
  }
  const ours = (): void => {
    field.current?.focus()
    now.current.over = now.current.value
    save()
  }
  const again = (): void => {
    field.current?.focus()
    save()
  }
  return (
    <>
      {multi ? (
        <textarea {...common} rows={1} onChange={(e) => type(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), e.currentTarget.blur())} />
      ) : (
        <input {...common} type="text" autoComplete="off" onChange={(e) => type(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), e.currentTarget.blur())} />
      )}
      {given && !clash && draft !== null && !alike(draft, value) && <div className="fl-unsaved"><span role="status">{L('ui.flow.common.notSaved')}</span><Btn small run={again}>{L('ui.flow.common.save')}</Btn></div>}
      {clash && (
        <div ref={choice} className="fl-changed" role="group" aria-label={L('ui.flow.common.changedMeanwhile')}>
          <p role="status">{by ? L('ui.flow.common.changedBy', { name: by }) : L('ui.flow.common.changedMeanwhile')}</p>
          {value ? <blockquote>{value}</blockquote> : <p>{L('ui.flow.common.nowEmpty')}</p>}
          <span className="fl-row"><Btn small run={theirs}>{L('ui.flow.common.useTheirs')}</Btn><Btn small run={ours}>{L('ui.flow.common.keepMine')}</Btn></span>
        </div>
      )}
    </>
  )
}
