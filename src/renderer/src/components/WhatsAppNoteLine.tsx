// The WhatsApp lines in an agent's DM (Message.whatsapp, src/shared/whatsapp-ignore.ts): the line that says
// messages woke the agent (with "Ignorar parecidas"), the quiet note that an agent started ignoring a text,
// and the day's count of what was ignored.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import type { Message } from '../../../shared/types'
import { ALL_CHATS, type WhatsAppNumber } from '../../../shared/whatsapp'
import { call } from '../rpc'
import { amAdmin, navigate, setTab, toast, useStore } from '../store'
import { IgnoreForm, IgnoredList, type IgnoreDraft } from './WhatsAppIgnore'
import { errText } from './WhatsAppParts'
import { Icon } from './ui'

// `plain`: the line as a system message draws it today (icon, text, time): the wake line keeps that look.
export function WaNoteLine({ message, plain }: { message: Message; plain: ReactNode }): ReactNode {
  const note = message.whatsapp
  if (!note) return null
  if (note.kind === 'rule') return <RuleNote message={message} />
  if (note.kind === 'ignored_day') return <DayNote message={message} />
  return <WakeLine message={message} plain={plain} />
}

// The agent of the DM the line is in, and the number it talks about: read when something needs it.
function useAgentName(message: Message, agentId?: string): string {
  return useStore((s) => {
    const id = agentId ?? s.conversations.find((c) => c.id === message.conversationId)?.name
    return s.agents.find((a) => a.id === id)?.name ?? L('ui.whatsAppNoteLine.theAgent')
  })
}

function useNumber(numberId: string, on: boolean): { n?: WhatsAppNumber; error: string; retry: () => void } {
  const [n, setN] = useState<WhatsAppNumber>()
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!on) return
    let live = true
    setError('')
    call('whatsappState').then(
      (st) => {
        if (!live) return
        const found = st.numbers.find((x) => x.id === numberId)
        if (found) setN(found)
        else setError(L('ui.whatsAppNoteLine.thisNumberIsNoLongerHere'))
      },
      (e: unknown) => live && setError(errText(e))
    )
    return () => {
      live = false
    }
  }, [numberId, on, tries])
  return { n, error, retry: () => setTries((t) => t + 1) }
}

// ---------- the wake line + "Ignorar parecidas" ----------

function WakeLine({ message, plain }: { message: Message; plain: ReactNode }): ReactNode {
  const note = message.whatsapp!
  const admin = useStore(amAdmin)
  const agent = useAgentName(message)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const { n, error, retry } = useNumber(note.numberId, open)
  const gone = !!note.ruleId
  // The form starts on the line's chat when the number still has it; else on its first chat, or all of them.
  const chatFor = (num: WhatsAppNumber): string => (num.chats.some((c) => c.id === note.chat) ? note.chat : (num.chats[0]?.id ?? ALL_CHATS))

  // Closes the popover and gives focus back to the button that opened it.
  const closePop = (): void => {
    setOpen(false)
    trigger.current?.focus()
  }

  // Esc and a click outside close it.
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('.select__menu'))) return
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    const away = (e: PointerEvent): void => {
      if (e.target instanceof Element && (box.current?.contains(e.target) || e.target.closest('.select__menu'))) return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', away)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', away)
    }
  }, [open])

  const save = async (d: IgnoreDraft): Promise<void> => {
    const before = Date.now()
    const next = await call('whatsappIgnoreAdd', { id: note.numberId, ...d, noteId: message.id })
    closePop()
    const rule = next.ignore.find((r) => r.chat === d.chat && r.text === d.text && r.mode === d.mode)
    const said = L('ui.whatsAppNoteLine.doneMessagesWithNoLongerReach', { text: d.text, agent })
    // The server may hand back an older identical rule that was there before: only one made just now can be undone here.
    if (!rule || rule.createdAt < before - 5000) {
      toast(said)
      return
    }
    toast(said, {
      label: L('ui.whatsAppNoteLine.undo'),
      run: () => void call('whatsappIgnoreRemove', { id: note.numberId, ruleId: rule.id, noteId: message.id }).catch((e: unknown) => toast(errText(e)))
    })
  }

  return (
    <div ref={box} className={`system-line wa-ign-ev ${open ? 'is-open' : ''} ${gone ? 'is-gone' : ''}`} data-id={message.id}>
      <div className="wa-ign-ev__text">{plain}</div>
      {admin && !gone && (
        <button ref={trigger} className="wa-ign-ev__act" aria-haspopup="dialog" aria-expanded={open} title={L('ui.whatsAppNoteLine.ignoreSimilar')} onClick={() => setOpen((o) => !o)}>
          <Icon name="hide" size={14} />
          <span>{L('ui.whatsAppNoteLine.ignoreSimilar')}</span>
        </button>
      )}
      {open && (
        <div className="wa-ign-pop" role="dialog" aria-label={L('ui.whatsAppNoteLine.ignoreMessagesLikeThis')}>
          <h3>{L('ui.whatsAppNoteLine.agentDoesntNeedToSeeThese', { agent })}</h3>
          {n ? (
            <IgnoreForm n={n} initial={{ text: note.prefill ?? '', chat: chatFor(n) }} sample={note.prefill ? { chat: note.chat, text: note.prefill } : undefined} onSubmit={save} onCancel={closePop} />
          ) : error ? (
            <div className="wa-ign-empty">
              <p className="note note--error" role="alert">{error}</p>
              <button className="btn btn--sm" onClick={retry}>{L('ui.whatsAppNoteLine.tryAgain')}</button>
            </div>
          ) : (
            <div className="wa-ign-skel" />
          )}
        </div>
      )}
    </div>
  )
}

// ---------- an agent started ignoring a text ----------

function RuleNote({ message }: { message: Message }): ReactNode {
  const note = message.whatsapp!
  const admin = useStore(amAdmin)
  const agent = useAgentName(message, note.agentId)
  const [busy, setBusy] = useState(false)
  const text = note.ruleText ?? ''

  const undo = async (): Promise<void> => {
    if (!note.ruleId || busy) return
    setBusy(true)
    try {
      await call('whatsappIgnoreRemove', { id: note.numberId, ruleId: note.ruleId, noteId: message.id })
    } catch (e) {
      toast(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wa-ign-note-wrap" data-id={message.id}>
      <div className="wa-ign-note">
        <Icon name={note.undone ? 'check' : 'hide'} size={14} />
        <span>
          {note.undone
            ? L('ui.whatsAppNoteLine.undoneNoticesWithComeBack', { text, agent })
            : L('ui.whatsAppNoteLine.agentStartedIgnoring', { agent, text, chat: note.chatName })}
        </span>
        <span className="grow" />
        {admin && !note.undone && (
          <>
            <button className="wa-ign-lnk" onClick={() => (setTab('settings', 'conexoes'), navigate({ kind: 'settings' }))}>{L('ui.whatsAppNoteLine.adjust')}</button>
            <button className="wa-ign-lnk" disabled={busy} onClick={() => void undo()}>{L('ui.whatsAppNoteLine.undo')}</button>
          </>
        )}
      </div>
    </div>
  )
}

// ---------- the day's count ----------

function DayNote({ message }: { message: Message }): ReactNode {
  const note = message.whatsapp!
  const admin = useStore(amAdmin)
  const [open, setOpen] = useState(false)
  const { n, error } = useNumber(note.numberId, open)
  const count = note.count ?? 0
  const loading = open && !n

  // The number didn't load: say why in a toast and close, so the next click tries again.
  useEffect(() => {
    if (!error) return
    toast(error)
    setOpen(false)
  }, [error])

  return (
    <div className="wa-ign-day" data-id={message.id}>
      <Icon name="hide" size={14} />
      <span>{L('ui.whatsAppNoteLine.nIgnoredTodayIn', { n: count, chat: note.chatName })} ·</span>
      {admin && (
        <button className="wa-ign-lnk wa-ign-lnk--plain" disabled={loading} aria-busy={loading} onClick={() => setOpen(true)}>
          {loading && <span className="spinner wa-inline-spinner" />}
          {L('ui.whatsAppNoteLine.see')}
        </button>
      )}
      {open && n && <IgnoredList n={n} chat={note.chat} onClose={() => setOpen(false)} />}
    </div>
  )
}
