// What saves by itself in Personalizar: one small sign for all of it, and what the core refused said under its own field.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowBoardView, FlowDone } from '../../../../../shared/flow/view'
import { toast } from '../../../store'
import { NO_FILTERS, useFilters } from '../../../store/flow'
import { FlIcon } from '../symbols'
import { saveRule, type Done, type SaveOptions, type Seen, type Send } from './save'

const SAID_MS = 1_800
const TYPED = /^new|(^|\.)(name|guide|hint|exit|options)$/ // what was refused stays written in the field, and so does the reason

export interface Saver {
  view: FlowBoardView
  sign: 'saving' | 'saved' | null
  errors: Record<string, string>
  save: (key: string, send: Send, to: (b: Seen) => Seen, o?: SaveOptions) => Done
  shows: (key: string) => () => void // an <Err> of this field is on screen
  forget: (key: string) => void // what was refused is no longer written there
}

// What a change of who works where leaves behind: said once, with the way to see it.
export function useAftermath(boardId: string | undefined): (r: FlowDone | undefined) => void {
  const [, setFilters] = useFilters(boardId)
  return (r) => {
    if (r?.noLeads) toast(L('ui.flow.rules.noOwnerNow', { n: r.noLeads }), { label: L('ui.flow.rules.see'), run: () => setFilters({ ...NO_FILTERS, who: 'none' }) })
    else if (r?.running) toast(L('ui.flow.rules.stillEnding', { n: r.running }))
    else if (r?.unwaited) toast(L('ui.flow.rules.unwaited', { n: r.unwaited }))
  }
}

export function useSaver(view: FlowBoardView): Saver {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [sign, setSign] = useState<Saver['sign']>(null)
  const after = useAftermath(view.board.id)
  const now = useRef({ view, after })
  now.current = { view, after }
  const shown = useRef(new Map<string, number>())
  const open = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      clearTimeout(timer.current)
    }
  }, [])
  const forget = useCallback((key: string) => setErrors((e) => (key in e ? (({ [key]: _, ...rest }) => rest)(e) : e)), [])
  const shows = useCallback((key: string) => {
    shown.current.set(key, (shown.current.get(key) ?? 0) + 1)
    return () => {
      const left = (shown.current.get(key) ?? 1) - 1
      shown.current.set(key, left)
      if (!left) forget(key) // the field is gone, and its reason with it
    }
  }, [forget])
  const save = useCallback<Saver['save']>(async (key, send, to, o) => {
    clearTimeout(timer.current)
    open.current++
    if (here.current) (setSign('saving'), setErrors(({ [key]: _, ...rest }) => rest))
    const onFail = (why: string): void => {
      // The field may be gone by now (its panel was closed): then it is said where it can be seen.
      if (here.current && shown.current.get(key)) setErrors((e) => ({ ...e, [key]: why }))
      else toast(why)
    }
    const out = await saveRule(now.current.view, send, to, { ...o, quiet: true, onFail })
    open.current--
    // Any other refusal was taken back on screen: once something else is saved, its reason is old.
    if (out && here.current) setErrors((e) => (Object.keys(e).every((k) => TYPED.test(k)) ? e : Object.fromEntries(Object.entries(e).filter(([k]) => TYPED.test(k)))))
    now.current.after(out)
    if (here.current && !open.current) {
      setSign(out ? 'saved' : null)
      if (out) timer.current = setTimeout(() => setSign(null), SAID_MS)
    }
    return out
  }, [])
  return useMemo(() => ({ view, sign, errors, save, shows, forget }), [view, sign, errors, save, shows, forget])
}

const Ctx = createContext<Saver | null>(null)
export const RulesCtx = Ctx.Provider
export const useRules = (): Saver => useContext(Ctx)!

// Under the field it is about.
export function Err({ of }: { of: string }): ReactNode {
  const { errors, shows } = useRules()
  useEffect(() => shows(of), [of, shows])
  return errors[of] ? <p className="fl-err fl-r-err" role="alert">{errors[of]}</p> : null
}
export function SavedSign({ sign }: { sign: Saver['sign'] }): ReactNode {
  return <span className={`fl-saved ${sign ? 'is-on' : ''}`} role="status">{sign === 'saved' ? <><FlIcon name="check" size={14} />{L('ui.flow.rules.saved')}</> : sign === 'saving' ? <span className="fl-saved-w">{L('ui.flow.rules.saving')}</span> : null}</span>
}
